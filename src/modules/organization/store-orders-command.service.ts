import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection } from 'mongoose';
import { AccessRequest } from '../auth/access';
import { KarshaLedgerService } from '../members/karsha-ledger.service';
import { fromMinor, toMinor, BOARD_STATUSES } from './store-orders.constants';
import { StoreOrderUpdateDto, SaveStoreOrderBoardConfigDto } from './dto/store-order.dto';
import { StoreOrdersQueryService } from './store-orders-query.service';

@Injectable()
export class StoreOrdersCommandService {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    private readonly karsha: KarshaLedgerService,
    private readonly queries: StoreOrdersQueryService,
  ) {}
  private get db() { return this.connection.db!; }

  async saveBoardConfig(input: SaveStoreOrderBoardConfigDto) {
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

  async update(id: string, input: StoreOrderUpdateDto, request: AccessRequest) {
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
    return this.queries.detail(id);
  }
}
