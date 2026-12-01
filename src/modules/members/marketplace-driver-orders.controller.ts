import { BadRequestException, Body, ConflictException, Controller, Get, Headers, Header, Logger, NotFoundException, Param, Patch } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { InjectConnection } from '@nestjs/mongoose';
import { IsIn, IsString, Matches } from 'class-validator';
import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import { Connection, Types } from 'mongoose';
import { MarketplaceAccounts } from './marketplace-account.service';
import { deliverySlots } from './web-delivery';
import { OrderSettlementService } from './order-settlement.service';
import { LogisticsEngineService } from '../logistics/logistics-engine.service';

class DriverScheduleDto {
  @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/) loadingDate!: string;
  @IsIn(deliverySlots.map(slot => slot.id)) loadingSlot!: string;
}

class DriverDeliveryCodeDto {
  @IsString() @Matches(/^\d{6}$/) confirmationCode!: string;
}

@ApiTags('driver-orders')
@ApiBearerAuth()
@Controller('web/workspace/driver/orders')
export class MarketplaceDriverOrdersController {
  private readonly logger = new Logger(MarketplaceDriverOrdersController.name);
  constructor(
    private readonly accounts: MarketplaceAccounts,
    private readonly settlement: OrderSettlementService,
    private readonly logistics: LogisticsEngineService,
    @InjectConnection() private readonly connection: Connection,
  ) {}

  private get db() { return this.connection.db!; }
  private get orders() { return this.db.collection<any>('orders'); }

  private async requireDriver(authorization?: string) {
    const member = await this.accounts.requireMember(authorization);
    if (!member.serviceTypes?.includes('driver') || member.driverReview?.status !== 'approved' || member.isActive === false) {
      throw new ConflictException('دسترسی راننده شما هنوز تأیید نشده است.');
    }
    return member;
  }

  private tehranDate() {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Tehran', year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(new Date());
  }

  @Get()
  @Header('Cache-Control', 'private, no-store')
  async list(@Headers('authorization') authorization?: string) {
    const driver = await this.requireDriver(authorization);
    const rows = await this.orders.find({
      status: { $in: ['ready_for_pickup', 'driver_assigned', 'in_transit'] },
      $or: [
        { status: 'ready_for_pickup', 'delivery.driverId': { $exists: false } },
        { 'delivery.driverId': driver._id },
      ],
    }).sort({ updatedAt: -1, createdAt: -1 }).limit(50).toArray();
    if (!rows.length) return { items: [], total: 0, page: 1, limit: 50 };
    const rowIds = rows.map(order => String(order._id));
    const paidMeta = await this.db.collection<any>('orderMeta').find({
      _id: { $in: rowIds }, 'payment.status': 'paid', 'payment.settlementStatus': { $in: ['held', 'settled'] },
      'payment.escrowAccountCode': { $type: 'string' },
    }, { projection: { _id: 1 } }).toArray();
    const eligibleIds = new Set(paidMeta.map(row => String(row._id)));
    const eligibleRows = rows.filter(order => eligibleIds.has(String(order._id)));
    const assignedRows = eligibleRows.filter(order => order.status !== 'ready_for_pickup');
    const readyRows = eligibleRows.filter(order => order.status === 'ready_for_pickup');
    const visibleRows = [...assignedRows, ...await this.logistics.filterSingleOrderOffers(driver._id, readyRows)];
    if (!visibleRows.length) return { items: [], total: 0, page: 1, limit: 50 };

    const orderIds = visibleRows.map(order => String(order._id));
    const lines = await this.db.collection<any>('orderItems').find({ orderId: { $in: orderIds } })
      .sort({ orderId: 1, lineNumber: 1 }).toArray();
    const customerIds = [...new Set(visibleRows.map(order => String(order.memberId)).filter(Types.ObjectId.isValid))]
      .map(id => new Types.ObjectId(id));
    const customers = customerIds.length ? await this.db.collection<any>('members').find(
      { _id: { $in: customerIds } }, { projection: { fullName: 1, organization: 1, phone: 1 } },
    ).toArray() : [];
    const customerById = new Map(customers.map(customer => [String(customer._id), customer]));
    const linesByOrder = new Map<string, any[]>();
    for (const line of lines) {
      const bucket = linesByOrder.get(String(line.orderId)) ?? [];
      bucket.push(line);
      linesByOrder.set(String(line.orderId), bucket);
    }

    const items = visibleRows.map(order => {
      const orderLines = linesByOrder.get(String(order._id)) ?? [];
      const pickupById = new Map<string, any>();
      for (const line of orderLines) {
        const pickup = line.pickupLocation;
        if (pickup?.id && Number.isFinite(pickup.latitude) && Number.isFinite(pickup.longitude)) {
          pickupById.set(String(pickup.id), pickup);
        }
      }
      const destination = order.delivery?.destination ?? {
        latitude: order.delivery?.addressSnapshot?.latitude,
        longitude: order.delivery?.addressSnapshot?.longitude,
      };
      const stops = [
        ...[...pickupById.values()].map((pickup: any) => ({
          kind: 'pickup', label: pickup.title || 'محل بارگیری تولیدکننده',
          province: pickup.province || '', city: pickup.city || '',
          address: pickup.details || pickup.title || 'محل بارگیری تولیدکننده',
          latitude: pickup.latitude, longitude: pickup.longitude,
        })),
        ...(Number.isFinite(destination?.latitude) && Number.isFinite(destination?.longitude) ? [{
          kind: 'dropoff', label: 'مقصد مشتری',
          province: order.delivery?.addressSnapshot?.province || '',
          city: order.delivery?.addressSnapshot?.city || '',
          address: order.delivery?.addressSnapshot?.address || order.delivery?.addressSnapshot?.title || 'نشانی مشتری',
          latitude: destination.latitude, longitude: destination.longitude,
        }] : []),
      ];
      const customer = customerById.get(String(order.memberId));
      return {
        _id: String(order._id), kind: 'marketplace_order', orderNumber: order.orderNumber,
        status: order.status, createdAt: order.createdAt, updatedAt: order.updatedAt,
        customer: { fullName: customer?.organization || customer?.fullName || 'مشتری ساری‌چین',
          phone: customer?.phone || order.customer?.phone || '' },
        items: orderLines.map(line => ({
          name: line.name, quantity: line.quantity, unitName: line.unitName,
          sellerName: line.sellerName, pickupLocation: line.pickupLocation,
        })),
        stops,
        delivery: {
          fee: Number(order.delivery?.fee ?? 0), method: order.delivery?.method,
          loadingDate: order.delivery?.loadingDate || order.delivery?.dispatchDate,
          loadingSlot: order.delivery?.loadingSlot || order.delivery?.slot,
          dispatchDate: order.delivery?.dispatchDate, slot: order.delivery?.slot,
          addressSnapshot: order.delivery?.addressSnapshot,
          routeLabel: order.delivery?.routeLabel, distanceKm: order.delivery?.distanceKm,
        },
      };
    });
    return { items, total: items.length, page: 1, limit: 50 };
  }

  @Patch(':orderId/accept')
  @Header('Cache-Control', 'private, no-store')
  async accept(
    @Headers('authorization') authorization: string | undefined,
    @Param('orderId') orderId: string,
    @Body() input: DriverScheduleDto,
  ) {
    this.logger.log(`Driver order acceptance request received: ${orderId}`);
    const driver = await this.requireDriver(authorization);
    if (!/^[a-f0-9]{64}$/i.test(orderId)) throw new NotFoundException('سفارش پیدا نشد.');
    const parsedLoadingDate = new Date(input.loadingDate + 'T00:00:00Z');
    if (Number.isNaN(parsedLoadingDate.getTime()) || parsedLoadingDate.toISOString().slice(0, 10) !== input.loadingDate) {
      throw new BadRequestException('تاریخ بارگیری معتبر نیست.');
    }
    if (input.loadingDate < this.tehranDate()) throw new BadRequestException('تاریخ بارگیری نمی‌تواند در گذشته باشد.');
    const match = await this.logistics.assertSingleOrderEligible(driver._id, orderId);
    const payment = await this.db.collection<any>('orderMeta').findOne({ _id: orderId,
      'payment.status': 'paid', 'payment.settlementStatus': 'held', 'payment.escrowAccountCode': { $type: 'string' } });
    if (!payment) throw new ConflictException('اعتبار امانی سفارش برای واگذاری حمل آماده نیست.');
    const now = new Date();
    const result = await this.orders.updateOne(
      { _id: orderId, status: 'ready_for_pickup', 'delivery.driverId': { $exists: false } },
      { $set: {
        status: 'driver_assigned', 'delivery.driverId': driver._id,
        'delivery.driverName': driver.organization || driver.fullName,
        'delivery.loadingDate': input.loadingDate, 'delivery.loadingSlot': input.loadingSlot,
        'delivery.driverAcceptedAt': now,
        'logistics.mode': 'single', 'logistics.vehicleType': match.vehicleType,
        'logistics.chargeableWeightKg': match.cargo.billableWeightKg,
        'logistics.policyVersion': (await this.logistics.getPolicy()).version,
        updatedAt: now,
      } },
    );
    let idempotent = false;
    if (!result.modifiedCount) {
      const current = await this.orders.findOne({ _id: orderId, 'delivery.driverId': driver._id });
      if (current?.status !== 'driver_assigned' || current.delivery?.loadingDate !== input.loadingDate ||
          current.delivery?.loadingSlot !== input.loadingSlot) {
        throw new ConflictException('این سفارش دیگر برای پذیرش در دسترس نیست.');
      }
      idempotent = true;
    }
    await this.db.collection<any>('orderMeta').updateOne({ _id: orderId },
      { $set: { 'shipping.status': 'driver_assigned', 'shipping.driverId': String(driver._id), updatedAt: now } });
    await this.db.collection<any>('orderEvents').updateOne(
      { _id: orderId + ':driver-assigned' },
      { $setOnInsert: { orderId, type: 'delivery.driver_assigned',
        fromStatus: 'ready_for_pickup', toStatus: 'driver_assigned', actorId: driver._id,
        actorType: 'driver', occurredAt: now, payload: { loadingDate: input.loadingDate, loadingSlot: input.loadingSlot }, schemaVersion: 1 } },
      { upsert: true },
    );
    this.logger.log(`Driver order accepted: ${orderId}; idempotent=${idempotent}`);
    return { orderId, status: 'driver_assigned', loadingDate: input.loadingDate, loadingSlot: input.loadingSlot, idempotent };
  }

  @Patch(':orderId/pickup')
  @Header('Cache-Control', 'private, no-store')
  async pickup(@Headers('authorization') authorization: string | undefined, @Param('orderId') orderId: string) {
    this.logger.log(`Driver pickup request received: ${orderId}`);
    const driver = await this.requireDriver(authorization);
    if (!/^[a-f0-9]{64}$/i.test(orderId)) throw new NotFoundException('سفارش پیدا نشد.');
    let order = await this.orders.findOne({ _id: orderId, 'delivery.driverId': driver._id });
    if (!order) throw new NotFoundException('سفارش به حساب راننده شما واگذار نشده است.');
    const payment = await this.db.collection<any>('orderMeta').findOne({ _id: orderId,
      'payment.status': 'paid', 'payment.settlementStatus': 'held', 'payment.escrowAccountCode': { $type: 'string' } });
    if (!payment) throw new ConflictException('اعتبار امانی سفارش برای بارگیری آماده نیست.');
    if (order.status === 'driver_assigned' && order.delivery?.loadingDate && order.delivery.loadingDate > this.tehranDate()) {
      this.logger.warn(`Driver pickup blocked until loading date: ${orderId}; loadingDate=${order.delivery.loadingDate}; tehranDate=${this.tehranDate()}`);
      throw new ConflictException('تاریخ تعیین‌شده بارگیری هنوز نرسیده است.');
    }
    if (order.status === 'driver_assigned') {
      const confirmationCode = String(randomInt(100000, 1_000_000));
      const confirmationCodeHash = createHash('sha256').update(confirmationCode).digest('hex');
      const now = new Date();
      const updated = await this.orders.updateOne(
        { _id: orderId, status: 'driver_assigned', 'delivery.driverId': driver._id },
        { $set: {
          status: 'in_transit', 'delivery.loadedAt': now,
          'delivery.confirmationCode': confirmationCode, 'delivery.confirmationCodeHash': confirmationCodeHash,
          'delivery.confirmationAttempts': 0, updatedAt: now,
        } },
      );
      if (!updated.modifiedCount) {
        order = await this.orders.findOne({ _id: orderId, 'delivery.driverId': driver._id });
        if (order?.status !== 'in_transit') throw new ConflictException('وضعیت بارگیری هم‌زمان تغییر کرده است.');
      }
      order = await this.orders.findOne({ _id: orderId, 'delivery.driverId': driver._id });
    }
    if (!order || order.status !== 'in_transit') throw new ConflictException('این سفارش در وضعیت قابل بارگیری نیست.');
    const now = new Date();
    await this.db.collection<any>('orderMeta').updateOne({ _id: orderId },
      { $set: { 'shipping.status': 'in_transit', 'shipping.loadedAt': order.delivery.loadedAt || now, updatedAt: now } });
    const sellerIds = [...new Set((await this.db.collection<any>('orderItems').distinct('sellerId', { orderId })).map(String))];
    for (const sellerId of sellerIds) {
      const changed = await this.db.collection<any>('sellerOrderFulfillments').updateOne(
        { _id: orderId + ':' + sellerId, status: 'ready' },
        { $set: { status: 'handed_over', updatedAt: now, updatedBy: driver._id, handedOverAt: now } },
      );
      if (changed.modifiedCount) await this.db.collection<any>('sellerOrderFulfillmentEvents').updateOne(
        { _id: orderId + ':' + sellerId + ':handed_over' },
        { $setOnInsert: { orderId, sellerId, fromStatus: 'ready', toStatus: 'handed_over',
          actorId: driver._id, occurredAt: now, schemaVersion: 1 } }, { upsert: true },
      );
    }
    await this.db.collection<any>('orderEvents').updateOne(
      { _id: orderId + ':driver-picked-up' },
      { $setOnInsert: { orderId, type: 'delivery.picked_up', fromStatus: 'driver_assigned', toStatus: 'in_transit',
        actorId: driver._id, actorType: 'driver', occurredAt: now, schemaVersion: 1 } }, { upsert: true },
    );
    this.logger.log(`Driver pickup completed: ${orderId}; status=in_transit`);
    return { orderId, status: 'in_transit', customerConfirmationCodeIssued: true };
  }

  @Patch(':orderId/deliver')
  @Header('Cache-Control', 'private, no-store')
  async deliver(
    @Headers('authorization') authorization: string | undefined,
    @Param('orderId') orderId: string,
    @Body() input: DriverDeliveryCodeDto,
  ) {
    const driver = await this.requireDriver(authorization);
    if (!/^[a-f0-9]{64}$/i.test(orderId)) throw new NotFoundException('سفارش پیدا نشد.');
    const order = await this.orders.findOne({ _id: orderId, 'delivery.driverId': driver._id });
    if (!order) throw new NotFoundException('سفارش به حساب راننده شما واگذار نشده است.');
    if (order.status === 'completed') {
      await this.logistics.completeShipmentForOrder(orderId);
      return { orderId, status: 'completed', idempotent: true };
    }
    if (order.status !== 'in_transit' || !order.delivery?.confirmationCodeHash) {
      throw new ConflictException('سفارش هنوز در مسیر تحویل نیست یا کد تحویل صادر نشده است.');
    }
    if (Number(order.delivery.confirmationAttempts || 0) >= 5) {
      throw new ConflictException('تعداد تلاش‌های ورود کد تحویل به پایان رسیده است.');
    }
    const supplied = createHash('sha256').update(input.confirmationCode).digest();
    const expected = Buffer.from(String(order.delivery.confirmationCodeHash), 'hex');
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      const now = new Date();
      await this.orders.updateOne({ _id: orderId, status: 'in_transit', 'delivery.driverId': driver._id },
        { $inc: { 'delivery.confirmationAttempts': 1 }, $set: { 'delivery.lastConfirmationAttemptAt': now, updatedAt: now } });
      throw new BadRequestException('کد دریافت مشتری صحیح نیست.');
    }

    await this.settlement.settle(orderId, driver._id);
    const now = new Date();
    const updated = await this.orders.updateOne(
      { _id: orderId, status: 'in_transit', 'delivery.driverId': driver._id },
      { $set: { status: 'completed', 'delivery.deliveredAt': now, 'delivery.confirmationVerifiedAt': now, updatedAt: now } },
    );
    if (!updated.modifiedCount) {
      const current = await this.orders.findOne({ _id: orderId });
      if (current?.status !== 'completed') throw new ConflictException('ثبت تحویل هم‌زمان تغییر کرده است.');
    }
    await this.db.collection<any>('orderMeta').updateOne({ _id: orderId },
      { $set: { 'shipping.status': 'delivered', 'shipping.deliveredAt': now, updatedAt: now } });
    await this.db.collection<any>('orderEvents').updateOne(
      { _id: orderId + ':delivered' },
      { $setOnInsert: { orderId, type: 'delivery.confirmed_by_customer', fromStatus: 'in_transit', toStatus: 'completed',
        actorId: driver._id, actorType: 'driver', occurredAt: now, payload: { confirmationVerified: true }, schemaVersion: 1 } },
      { upsert: true },
    );
    await this.logistics.completeShipmentForOrder(orderId);
    return { orderId, status: 'completed', settled: true };
  }
}
