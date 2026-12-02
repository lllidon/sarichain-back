import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { randomUUID } from 'node:crypto';
import { Connection } from 'mongoose';
import { OrderPersistenceService } from './order-persistence.service';
import { OrderSettlementService } from './order-settlement.service';

@Injectable()
export class WebOrderPickupService {
  constructor(
    private readonly orderPersistence: OrderPersistenceService,
    private readonly settlement: OrderSettlementService,
    @InjectConnection() private readonly connection: Connection,
  ) {}

  async confirmFarmPickup(member: any, orderId: string) {
    if (!/^[a-f0-9]{64}$/.test(orderId)) throw new NotFoundException('سفارش پیدا نشد.');
    const orders = this.connection.db!.collection<any>('orders');
    const order = await orders.findOne({ _id: orderId, memberId: member._id });
    if (!order) throw new NotFoundException('سفارش پیدا نشد.');
    const alreadyCompleted = order.status === 'completed' && order.delivery?.method === 'pickup_at_farm';
    if (!alreadyCompleted && (order.status !== 'ready_for_pickup' || order.delivery?.method !== 'pickup_at_farm')) {
      throw new ConflictException('این سفارش برای دریافت مستقیم از محل تولیدکننده آماده نیست.');
    }
    const now = new Date();
    const correlationId = randomUUID();
    await this.orderPersistence.recordWorkflowLog({
      orderId, stage: 'customer.pickup.confirmation', status: 'started',
      actorId: member._id, correlationId, details: { method: 'pickup_at_farm' },
    });
    try {
      await this.settlement.settleCustomerPickup(orderId, member._id);
      const updated = await orders.updateOne(
        { _id: orderId, memberId: member._id, status: 'ready_for_pickup', 'delivery.method': 'pickup_at_farm' },
        { $set: { status: 'completed', 'delivery.customerPickedUpAt': now, 'delivery.pickupConfirmedBy': member._id, updatedAt: now } },
      );
      if (!updated.modifiedCount) {
        const current = await orders.findOne({ _id: orderId, memberId: member._id });
        if (current?.status !== 'completed') throw new ConflictException('وضعیت سفارش هم‌زمان تغییر کرده است. دوباره تلاش کنید.');
      }
      await this.connection.db!.collection<any>('orderMeta').updateOne({ _id: orderId },
        { $set: { 'shipping.status': 'delivered', 'shipping.deliveredAt': now, updatedAt: now } });
      const sellerIds = [...new Set((await this.connection.db!.collection<any>('orderItems').distinct('sellerId', { orderId })).map(String))];
      for (const sellerId of sellerIds) {
        const changed = await this.connection.db!.collection<any>('sellerOrderFulfillments').updateOne(
          { _id: orderId + ':' + sellerId, status: 'ready' },
          { $set: { status: 'handed_over', handedOverAt: now, updatedAt: now, updatedBy: member._id } },
        );
        if (changed.modifiedCount) await this.connection.db!.collection<any>('sellerOrderFulfillmentEvents').updateOne(
          { _id: orderId + ':' + sellerId + ':handed_over' },
          { $setOnInsert: { orderId, sellerId, fromStatus: 'ready', toStatus: 'handed_over',
            actorId: member._id, occurredAt: now, schemaVersion: 1 } }, { upsert: true },
        );
      }
      await this.connection.db!.collection<any>('orderEvents').updateOne(
        { _id: orderId + ':customer-pickup-confirmed' },
        { $setOnInsert: { orderId, type: 'delivery.customer_pickup_confirmed',
          fromStatus: 'ready_for_pickup', toStatus: 'completed', actorId: member._id,
          actorType: 'customer', occurredAt: now, payload: { method: 'pickup_at_farm' }, schemaVersion: 1 } },
        { upsert: true },
      );
      await this.orderPersistence.recordWorkflowLog({
        orderId, stage: 'customer.pickup.confirmation', status: 'succeeded',
        actorId: member._id, correlationId, details: { method: 'pickup_at_farm', idempotent: alreadyCompleted || !updated.modifiedCount },
      });
      return { orderId, status: 'completed', idempotent: alreadyCompleted || !updated.modifiedCount };
    } catch (error) {
      await this.orderPersistence.recordWorkflowLog({
        orderId, stage: 'customer.pickup.confirmation', status: 'failed',
        actorId: member._id, correlationId,
        details: { method: 'pickup_at_farm' },
        error: error instanceof Error ? error.message : String(error),
      }).catch(() => undefined);
      throw error;
    }
  }
}
