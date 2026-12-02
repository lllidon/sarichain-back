import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { createHash, timingSafeEqual } from 'node:crypto';
import { Connection } from 'mongoose';
import { MarketplaceAccounts } from './marketplace-account.service';
import { OrderSettlementService } from './order-settlement.service';
import { LogisticsEngineService } from '../logistics/logistics-engine.service';
import { DriverDeliveryCodeDto } from './dto/driver-order.dto';
import { DriverOrderBaseService } from './driver-order.base';

@Injectable()
export class DriverOrderDeliveryService extends DriverOrderBaseService {
  constructor(
    @InjectConnection() connection: Connection,
    accounts: MarketplaceAccounts,
    private readonly settlement: OrderSettlementService,
    private readonly logistics: LogisticsEngineService,
  ) { super(connection, accounts); }

  async deliver(authorization: string | undefined, orderId: string, input: DriverDeliveryCodeDto) {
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
