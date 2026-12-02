import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { createHash, randomInt } from 'node:crypto';
import { Connection } from 'mongoose';
import { MarketplaceAccounts } from './marketplace-account.service';
import { DriverOrderBaseService } from './driver-order.base';

@Injectable()
export class DriverOrderPickupService extends DriverOrderBaseService {
  constructor(@InjectConnection() connection: Connection, accounts: MarketplaceAccounts) { super(connection, accounts); }

  async pickup(authorization: string | undefined, orderId: string) {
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
}
