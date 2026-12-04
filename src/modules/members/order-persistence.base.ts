import { ConflictException } from '@nestjs/common';
import { Connection, Types } from 'mongoose';
import { OrderCreateInput } from './order-persistence.types';

export abstract class OrderPersistenceBaseService {
  constructor(protected readonly connection: Connection) {}

  protected get db() { return this.connection.db!; }

  protected async ensureIndexes() {
    await Promise.all([
      this.db.collection<any>('orders').createIndex({ orderNumber: 1 }, { unique: true, name: 'uq_orders_order_number' }),
      this.db.collection<any>('orders').createIndex({ memberId: 1, createdAt: -1, _id: -1 }, { name: 'ix_orders_member_created' }),
      this.db.collection<any>('orders').createIndex({ status: 1, createdAt: -1 }, { name: 'ix_orders_status_created' }),
      this.db.collection<any>('orders').createIndex({ 'source.requestId': 1, memberId: 1 }, { unique: true, name: 'uq_orders_request_member', partialFilterExpression: { 'source.requestId': { $type: 'string' } } }),
      this.db.collection<any>('orderItems').createIndex({ orderId: 1, lineNumber: 1 }, { unique: true, name: 'uq_order_items_line' }),
      this.db.collection<any>('orderItems').createIndex({ productId: 1, createdAt: -1 }, { name: 'ix_order_items_product_created' }),
      this.db.collection<any>('orderItems').createIndex({ sellerId: 1, createdAt: -1 }, { name: 'ix_order_items_seller_created', sparse: true }),
      this.db.collection<any>('orderMeta').createIndex({ updatedAt: -1 }, { name: 'ix_order_meta_updated' }),
      this.db.collection<any>('orderEvents').createIndex({ orderId: 1, occurredAt: 1 }, { name: 'ix_order_events_timeline' }),
      this.db.collection<any>('orderProcessingLogs').createIndex({ 'actor.id': 1, occurredAt: -1 }, { name: 'ix_order_processing_actor_time' }),
      this.db.collection<any>('orderProcessingLogs').createIndex({ correlationId: 1, occurredAt: 1 }, { name: 'ix_order_processing_correlation' }),
      this.db.collection<any>('orderListDiagnostics').createIndex({ memberId: 1, queriedAt: -1 }, { name: 'ix_order_list_diagnostics_member_time' }),
      this.db.collection<any>('orderListDiagnostics').createIndex({ queriedAt: 1 }, { name: 'ttl_order_list_diagnostics_30d', expireAfterSeconds: 2592000 }),
    ]);
  }

  async recordWorkflowLog(input: { orderId: string; stage: string; status: 'started' | 'succeeded' | 'failed'; actorId: Types.ObjectId | string; correlationId: string; details?: Record<string, unknown>; error?: string }) {
    await this.db.collection<any>('orderProcessingLogs').insertOne({
      orderId: input.orderId, stage: input.stage, status: input.status,
      actor: { id: input.actorId, type: 'member' }, correlationId: input.correlationId,
      details: input.details ?? {}, ...(input.error && { error: input.error }),
      occurredAt: new Date(), schemaVersion: 1,
    });
  }

  async findExisting(id: string, signature: string, memberId: Types.ObjectId) {
    const existing = await this.db.collection<any>('orders').findOne({ _id: id });
    if (!existing) return null;
    if (existing.signature !== signature || String(existing.memberId) !== String(memberId)) {
      throw new ConflictException('این شناسه درخواست قبلاً برای سفارش دیگری استفاده شده است.');
    }
    if (existing.status === 'creating') return null;
    return this.summary(existing);
  }

  protected summary(order: any) {
    if (!order) throw new ConflictException('سفارش ذخیره نشد؛ دوباره تلاش کنید.');
    const asMoney = (range: any) => range ? { min: range.min / 1_000_000, max: range.max / 1_000_000 } : undefined;
    return { id: order._id, orderNumber: order.orderNumber, total: order.total / 1_000_000,
      currency: order.currency, price: asMoney(order.price), subtotal: asMoney(order.subtotal), status: order.status };
  }
}
