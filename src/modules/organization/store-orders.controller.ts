import { BadRequestException, Body, ConflictException, Controller, Get, Header, NotFoundException, Param, Patch, Put, Query, Req, UseGuards } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsIn, IsNumber, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { Connection, Types } from 'mongoose';
import { AccessTokenGuard } from '../auth/access-token.guard';
import { AdminGuard } from '../auth/admin.guard';
import type { AccessRequest } from '../auth/access';
import { KarshaLedgerService } from '../members/karsha-ledger.service';

const STATUSES = ['pending', 'confirmed', 'processing', 'ready_for_pickup', 'driver_assigned', 'in_transit', 'shipped', 'completed', 'cancelled', 'returned'] as const;
class StoreOrderUpdateDto {
  @IsOptional() @IsIn(STATUSES) status?: typeof STATUSES[number];
  @IsOptional() @IsNumber({ maxDecimalPlaces: 4 }) @Min(0) @Max(100000000) total?: number;
  @IsOptional() @IsNumber({ maxDecimalPlaces: 4 }) @Min(0) @Max(100000000) shippingFee?: number;
  @IsOptional() @IsString() @MaxLength(80) trackingCode?: string;
  @IsOptional() @IsString() @MaxLength(2000) adminNote?: string;
}

const BOARD_STATUSES = ['pending', 'confirmed', 'processing', 'ready_for_pickup', 'driver_assigned', 'in_transit', 'shipped', 'completed', 'cancelled', 'returned'] as const;
const DEFAULT_BOARD_CONFIG = {
  columns: [
    { id: 'pending', title: 'سفارش جدید', statuses: ['pending'], color: 'slate', actions: [
      { id: 'reject', label: 'لغو سفارش', type: 'status', targetStatus: 'cancelled' },
      { id: 'print', label: 'چاپ سفارش', type: 'print' },
    ] },
    { id: 'confirmed', title: 'تأیید شده', statuses: ['confirmed'], color: 'blue', actions: [
      { id: 'print', label: 'چاپ سفارش', type: 'print' },
    ] },
    { id: 'processing', title: 'در حال آماده‌سازی', statuses: ['processing'], color: 'amber', actions: [
      { id: 'print', label: 'چاپ سفارش', type: 'print' },
    ] },
    { id: 'ready_for_pickup', title: 'آماده بارگیری راننده', statuses: ['ready_for_pickup'], color: 'violet', actions: [
      { id: 'print', label: 'چاپ سفارش', type: 'print' },
    ] },
    { id: 'driver_assigned', title: 'راننده و زمان بارگیری تعیین شد', statuses: ['driver_assigned'], color: 'blue', actions: [
      { id: 'print', label: 'چاپ سفارش', type: 'print' },
    ] },
    { id: 'in_transit', title: 'در مسیر تحویل', statuses: ['in_transit'], color: 'violet', actions: [
      { id: 'print', label: 'چاپ سفارش', type: 'print' },
    ] },
    { id: 'shipped', title: 'ارسال قدیمی', statuses: ['shipped'], color: 'violet', actions: [
      { id: 'print', label: 'چاپ سفارش', type: 'print' },
    ] },
    { id: 'completed', title: 'تحویل شده', statuses: ['completed'], color: 'green', actions: [
      { id: 'print', label: 'چاپ سفارش', type: 'print' },
    ] },
    { id: 'exceptions', title: 'لغو و مرجوعی', statuses: ['cancelled', 'returned'], color: 'rose', actions: [
      { id: 'print', label: 'چاپ سفارش', type: 'print' },
    ] },
  ],
};

const fromMinor = (value: any) => typeof value === 'number' ? value / 1_000_000 : 0;
const toMinor = (value: number) => {
  const result = Math.round(value * 1_000_000);
  if (!Number.isSafeInteger(result)) throw new BadRequestException('مبلغ سفارش معتبر نیست.');
  return result;
};

@ApiTags('organization')
@ApiBearerAuth()
@UseGuards(AccessTokenGuard, AdminGuard)
@Controller('organization/store-orders')
export class StoreOrdersController {
  constructor(@InjectConnection() private readonly connection: Connection, private readonly karsha: KarshaLedgerService) {}
  private get db() { return this.connection.db!; }


  @Get('board-config')
  async getBoardConfig() {
    const stored = await this.db.collection<any>('storeOrderBoardSettings').findOne({ _id: 'default' });
    const config = stored?.config ?? DEFAULT_BOARD_CONFIG;
    const configuredColumns = config.columns ?? DEFAULT_BOARD_CONFIG.columns;
    const coveredStatuses = new Set(configuredColumns.flatMap((column: any) => column.statuses ?? []));
    const configuredIds = new Set(configuredColumns.map((column: any) => column.id));
    const missingColumns = DEFAULT_BOARD_CONFIG.columns
      .filter(column => !configuredIds.has(column.id) && column.statuses.some(status => !coveredStatuses.has(status)));
    return {
      columns: [...configuredColumns, ...missingColumns].map((column: any) => ({
        ...column,
        actions: (column.actions ?? []).filter((action: any) => action.type === 'print' ||
          (action.type === 'status' && action.targetStatus === 'cancelled')),
      })),
    };
  }

  @Put('board-config')
  async saveBoardConfig(@Body() input: any) {
    if (!input || !Array.isArray(input.columns) || input.columns.length < 1 || input.columns.length > 12) {
      throw new BadRequestException('تعریف ستون‌های کانبان معتبر نیست.');
    }
    const seen = new Set<string>();
    const columns = input.columns.map((column: any) => {
      if (!column || typeof column.id !== 'string' || typeof column.title !== 'string' ||
          !column.id.trim() || !column.title.trim() || column.title.length > 60 ||
          !Array.isArray(column.statuses) || !column.statuses.length ||
          !Array.isArray(column.actions) || column.actions.length > 10) {
        throw new BadRequestException('مشخصات یکی از ستون‌ها معتبر نیست.');
      }
      const statuses = column.statuses.filter((status: any) => BOARD_STATUSES.includes(status));
      if (statuses.length !== column.statuses.length || statuses.some((status: string) => seen.has(status))) {
        throw new BadRequestException('هر وضعیت سفارش باید فقط در یک ستون قرار بگیرد.');
      }
      statuses.forEach((status: string) => seen.add(status));
      const actions = column.actions.map((action: any) => {
        if (!action || typeof action.id !== 'string' || typeof action.label !== 'string' ||
            !action.id.trim() || !action.label.trim() || action.label.length > 40 ||
            !['status', 'print'].includes(action.type) ||
            (action.type === 'status' && action.targetStatus !== 'cancelled')) {
          throw new BadRequestException('یکی از دکمه‌های عملیاتی ستون معتبر نیست.');
        }
        return { id: action.id.slice(0, 40), label: action.label.trim(), type: action.type,
          ...(action.type === 'status' ? { targetStatus: action.targetStatus } : {}) };
      });
      return { id: column.id.slice(0, 40), title: column.title.trim(),
        statuses, color: ['slate','blue','amber','violet','green','rose'].includes(column.color) ? column.color : 'slate', actions };
    });
    const config = { columns };
    await this.db.collection<any>('storeOrderBoardSettings').updateOne(
      { _id: 'default' }, { $set: { config, updatedAt: new Date() }, $setOnInsert: { createdAt: new Date() } }, { upsert: true });
    return config;
  }

  @Get()
  @Header('Cache-Control', 'private, no-store')
  async list(@Req() _request: AccessRequest, @Query() query: Record<string, unknown>) {
    // Read query values as raw strings. This keeps the list filter independent of
    // enum/primitive query pipes configured elsewhere in the application.
    const pageRaw = typeof query.page === 'string' ? query.page : '1';
    const limitRaw = typeof query.limit === 'string' ? query.limit : '20';
    const status = typeof query.status === 'string' ? query.status : 'all';
    const search = typeof query.search === 'string' ? query.search : '';
    const page = Math.max(1, Math.min(10000, Number(pageRaw) || 1));
    const limit = Math.max(1, Math.min(100, Number(limitRaw) || 20));
    const validStatus = ['all', 'current', ...STATUSES] as string[];
    if (!validStatus.includes(status)) throw new BadRequestException('فیلتر وضعیت معتبر نیست.');
    const escaped = [...search.trim()].map(char => '.^$*+?()[]{}|\\'.includes(char) ? '\\' + char : char).join('');
    const regex = escaped ? new RegExp(escaped, 'i') : undefined;
    const filter: Record<string, any> = { status: { $ne: 'creating' } };
    if (status === 'current') filter.status = { $in: ['pending', 'confirmed', 'processing', 'shipped'] };
    else if (status !== 'all') filter.status = status;
    if (regex) {
      const matchedMembers = await this.db.collection<any>('members').find(
        { $or: [{ fullName: regex }, { phone: regex }, { organization: regex }] },
        { projection: { _id: 1 } },
      ).toArray();
      filter.$or = [{ orderNumber: regex }, { memberId: { $in: matchedMembers.map(member => member._id) } },
        { 'customer.fullName': regex }, { 'customer.phone': regex }];
    }
    const orders = this.db.collection<any>('orders');
    const allFilter = { status: { $ne: 'creating' } };
    const [items, total, grouped] = await Promise.all([
      orders.find(filter, { projection: { signature: 0 } }).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).toArray(),
      orders.countDocuments(filter),
      orders.aggregate([{ $match: allFilter }, { $group: { _id: '$status', count: { $sum: 1 } } }]).toArray(),
    ]);
    const counts = grouped.reduce((out, row) => { out[row._id] = row.count; return out; }, {} as Record<string, number>);
    const ids = items.map(order => String(order._id));
    const [lines, members] = await Promise.all([
      ids.length ? this.db.collection<any>('orderItems').find({ orderId: { $in: ids } }).sort({ orderId: 1, lineNumber: 1 }).toArray() : [],
      items.length ? this.db.collection<any>('members').find({ _id: { $in: items.map(order => order.memberId).filter(Boolean) } }, { projection: { fullName: 1, phone: 1, organization: 1 } }).toArray() : [],
    ]);
    const productIds = [...new Set(lines.map(line => String(line.productId)).filter(id => Types.ObjectId.isValid(id)))];
    const products = productIds.length ? await this.db.collection<any>('products').find(
      { _id: { $in: productIds.map(id => new Types.ObjectId(id)) } },
      { projection: { imageUrl: 1, thumbnailUrl: 1, gallery: 1, sku: 1 } },
    ).toArray() : [];
    const productMap = new Map(products.map(product => [String(product._id), product]));
    const memberMap = new Map(members.map(member => [String(member._id), member]));
    const linesByOrder = new Map<string, any[]>();
    for (const line of lines) {
      const list = linesByOrder.get(String(line.orderId)) ?? [];
      const product = productMap.get(String(line.productId));
      list.push({ ...line, image: product?.thumbnailUrl || product?.imageUrl || product?.gallery?.[0] || null, sku: product?.sku || null, unitPrice: { min: fromMinor(line.unitPrice?.min), max: fromMinor(line.unitPrice?.max) },
        lineSubtotal: { min: fromMinor(line.lineSubtotal?.min), max: fromMinor(line.lineSubtotal?.max) } });
      linesByOrder.set(String(line.orderId), list);
    }
    return {
      items: items.map(order => ({ ...order, customer: memberMap.get(String(order.memberId)) ?? order.customer ?? null,
        total: fromMinor(order.total), subtotal: { min: fromMinor(order.subtotal?.min), max: fromMinor(order.subtotal?.max) },
        price: { min: fromMinor(order.price?.min), max: fromMinor(order.price?.max) },
        items: linesByOrder.get(String(order._id)) ?? [] })),
      counts: { current: ['pending','confirmed','processing','shipped'].reduce((sum, key) => sum + (counts[key] || 0), 0),
        completed: counts.completed || 0, returned: counts.returned || 0, cancelled: counts.cancelled || counts.canceled || 0, total: Object.values(counts).reduce((a: number,b: any) => a + b, 0) },
      total, page, limit,
    };
  }

  @Get(':id')
  @Header('Cache-Control', 'private, no-store')
  async detail(@Param('id') id: string) {
    const order = await this.db.collection<any>('orders').findOne({ _id: id, status: { $ne: 'creating' } }, { projection: { signature: 0 } });
    if (!order) throw new NotFoundException('سفارش پیدا نشد.');
    const [items, meta, events, member] = await Promise.all([
      this.db.collection<any>('orderItems').find({ orderId: id }).sort({ lineNumber: 1 }).toArray(),
      this.db.collection<any>('orderMeta').findOne({ _id: id }),
      this.db.collection<any>('orderEvents').find({ orderId: id }).sort({ occurredAt: 1 }).toArray(),
      order.memberId ? this.db.collection<any>('members').findOne({ _id: order.memberId }, { projection: { fullName: 1, phone: 1, organization: 1, deliveryAddresses: 1 } }) : null,
    ]);
    const productIds = [...new Set(items.map(item => String(item.productId)).filter(id => Types.ObjectId.isValid(id)))];
    const products = productIds.length ? await this.db.collection<any>('products').find(
      { _id: { $in: productIds.map(id => new Types.ObjectId(id)) } },
      { projection: { imageUrl: 1, thumbnailUrl: 1, gallery: 1, sku: 1 } },
    ).toArray() : [];
    const productMap = new Map(products.map(product => [String(product._id), product]));
    const normalizedMeta = meta ? { ...meta, shipping: meta.shipping ? { ...meta.shipping, fee: fromMinor(meta.shipping.fee) } : meta.shipping } : meta;
    return { ...order, customer: member ?? order.customer ?? null, total: fromMinor(order.total),
      subtotal: { min: fromMinor(order.subtotal?.min), max: fromMinor(order.subtotal?.max) },
      price: { min: fromMinor(order.price?.min), max: fromMinor(order.price?.max) },
      items: items.map(item => { const product = productMap.get(String(item.productId)); return { ...item, image: product?.thumbnailUrl || product?.imageUrl || product?.gallery?.[0] || null, sku: product?.sku || null, unitPrice: { min: fromMinor(item.unitPrice?.min), max: fromMinor(item.unitPrice?.max) },
        lineSubtotal: { min: fromMinor(item.lineSubtotal?.min), max: fromMinor(item.lineSubtotal?.max) } }; }),
      meta: normalizedMeta, events };
  }

  @Patch(':id')
  async update(@Param('id') id: string, @Body() input: StoreOrderUpdateDto, @Req() request: AccessRequest) {
    const orders = this.db.collection<any>('orders');
    const order = await orders.findOne({ _id: id, status: { $ne: 'creating' } });
    if (!order) throw new NotFoundException('سفارش پیدا نشد.');
    if (input.status !== undefined && input.status !== order.status && input.status !== 'cancelled') {
      throw new ConflictException('تغییر مراحل سفارش فقط توسط تولیدکننده و راننده واگذارشده انجام می‌شود؛ مدیریت فقط می‌تواند سفارش را پیش از واگذاری حمل لغو کند.');
    }
    if (input.status === 'completed' && order.status !== 'completed') {
      throw new ConflictException('تکمیل سفارش فقط پس از تأیید کد دریافت توسط راننده امکان‌پذیر است.');
    }
    if (input.status === 'cancelled' && order.status === 'cancelled') {
      const refundMeta = await this.db.collection<any>('orderMeta').findOne({ _id: id });
      if (refundMeta?.payment?.settlementStatus === 'refund_pending' && refundMeta.payment.escrowAccountCode) {
        await this.karsha.credit(String(order.memberId), fromMinor(order.total), {
          kind: 'purchase_refund', reason: 'تلاش مجدد برای بازگشت اعتبار سفارش ' + order.orderNumber,
          idempotencyKey: 'order-refund:creation-failed:' + id,
          counterAccountCode: String(refundMeta.payment.escrowAccountCode), actor: request.userId,
        });
        await this.db.collection<any>('orderMeta').updateOne({ _id: id },
          { $set: { 'payment.status': 'refunded', 'payment.settlementStatus': 'refunded', 'payment.refundedAt': new Date(), updatedAt: new Date() } });
      }
    }
    if (['ready_for_pickup', 'driver_assigned', 'in_transit', 'shipped'].includes(input.status || '') && order.status !== input.status) {
      throw new ConflictException('مراحل بارگیری و حمل باید توسط راننده واگذارشده ثبت شوند.');
    }
    const now = new Date();
    const set: Record<string, any> = { updatedAt: now };
    if (input.status !== undefined) set.status = input.status;
    if (input.total !== undefined) set.total = toMinor(input.total);
    if (input.trackingCode !== undefined) set['delivery.trackingCode'] = input.trackingCode.trim();
    if (input.adminNote !== undefined) set.adminNote = input.adminNote.trim();
    if (input.shippingFee !== undefined) {
      const fee = toMinor(input.shippingFee);
      const subtotal = Math.max(0, Number(order.subtotal?.max ?? 0));
      if (input.total === undefined) set.total = toMinor(subtotal / 1_000_000 + input.shippingFee);
      await this.db.collection<any>('orderMeta').updateOne({ _id: id }, {
        $set: { 'shipping.fee': fee, updatedAt: now }, $setOnInsert: { orderId: id, createdAt: now },
      }, { upsert: true });
    }
    if (input.status === 'cancelled' && order.status !== 'cancelled') {
      if (['driver_assigned', 'in_transit', 'completed'].includes(order.status)) {
        throw new ConflictException('پس از واگذاری حمل یا آغاز مسیر، لغو مستقیم سفارش مجاز نیست.');
      }
      const meta = await this.db.collection<any>('orderMeta').findOne({ _id: id });
      if (meta?.payment?.settlementStatus === 'settled') {
        throw new ConflictException('سفارش تسویه‌شده قابل لغو نیست؛ فرایند مرجوعی و سند اصلاحی لازم است.');
      }
      if (meta?.payment?.status === 'paid' && meta.payment.settlementStatus === 'held' && !meta.payment.escrowAccountCode) {
        throw new ConflictException('حساب واسط سفارش برای بازپرداخت مشخص نیست؛ لغو خودکار متوقف شد.');
      }
      if (meta?.payment?.status === 'paid' && meta.payment.settlementStatus === 'held' && meta.payment.escrowAccountCode) {
        await this.karsha.credit(String(order.memberId), fromMinor(order.total), {
          kind: 'purchase_refund', reason: 'بازگشت اعتبار سفارش لغوشده ' + order.orderNumber,
          idempotencyKey: 'order-refund:cancelled:' + id,
          counterAccountCode: String(meta.payment.escrowAccountCode),
          actor: request.userId,
        });
        await this.db.collection<any>('orderMeta').updateOne({ _id: id },
          { $set: { 'payment.status': 'refunded', 'payment.settlementStatus': 'refunded', 'payment.refundedAt': now, 'shipping.status': 'cancelled', updatedAt: now } });
      } else {
        await this.db.collection<any>('orderMeta').updateOne({ _id: id },
          { $set: { 'shipping.status': 'cancelled', updatedAt: now } });
      }
    }
    await orders.updateOne({ _id: id }, { $set: set });
    if (input.status !== undefined && input.status !== order.status) {
      await this.db.collection<any>('orderEvents').insertOne({ orderId: id, type: 'order.status_changed',
        fromStatus: order.status, toStatus: input.status, actorId: request.userId, actorType: 'management',
        occurredAt: now, payload: { source: 'admin-panel' }, schemaVersion: 1 });
    }
    return this.detail(id);
  }
}
