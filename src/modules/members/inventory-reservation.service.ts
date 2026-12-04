import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { ClientSession, Connection, Types } from 'mongoose';
import { runWithOptionalTransaction } from '../../database/transactions';
import { InventoryWorkflowBaseService } from './inventory-workflow.base';
import { Actor } from './inventory-workflow.types';
import { STAGING_WAREHOUSE_ID } from './inventory-workflow.constants';

@Injectable()
export class InventoryReservationService extends InventoryWorkflowBaseService {
  constructor(@InjectConnection() connection: Connection) { super(connection); }

  async stageOrder(orderId: string, actor: Actor, correlationId: string, businessScope?: { businessId: string; coreMemberId: string; offerIds: string[] }) {
    await this.ensureIndexes();
    try {
      return await runWithOptionalTransaction(this.connection, async session => {
        const order = await this.db.collection<any>('orders').findOne({ _id: orderId }, { session });
        if (!order) throw new NotFoundException('سفارش پیدا نشد.');
        if (!['pending', 'confirmed', 'awaiting_inventory', 'processing', 'ready_for_pickup', 'driver_assigned', 'in_transit'].includes(String(order.status))) {
          throw new ConflictException('وضعیت سفارش اجازه رزرو موجودی را نمی‌دهد.');
        }
        const itemFilter: any = { orderId };
        if (businessScope) {
          if (!businessScope.offerIds.length) throw new NotFoundException('عرضه‌ای برای این کسب‌وکار پیدا نشد.');
          itemFilter.sellerId = businessScope.coreMemberId;
          itemFilter.$or = [{ businessId: businessScope.businessId }, { offerId: { $in: businessScope.offerIds } }];
        }
        const items = await this.db.collection<any>('orderItems').find(itemFilter, { session }).sort({ lineNumber: 1 }).toArray();
        if (!items.length) throw new ConflictException('این سفارش ردیفی برای کسب‌وکار انتخاب‌شده ندارد.');
        const reservations = this.db.collection<any>('inventoryReservations');
        const existingFilter: any = { orderId };
        if (businessScope) existingFilter.offerId = { $in: businessScope.offerIds };
        const existing = await reservations.find(existingFilter, { session }).toArray();
        const existingById = new Map(existing.map(row => [String(row._id), row]));
        if (existing.some(row => !['staged', 'posted'].includes(String(row.status)))) {
          throw new ConflictException('برای این سفارش رزرو یا انتقال نیمه‌تمام وجود دارد؛ ابتدا مغایرت‌یابی کنید.');
        }
        if (items.every(item => {
          const row = existingById.get(orderId + ':' + String(item.lineNumber));
          return row && ['staged', 'posted'].includes(String(row.status));
        })) {
          const allPosted = items.every(item => existingById.get(orderId + ':' + String(item.lineNumber))?.status === 'posted');
          return { orderId, status: allPosted ? 'posted' : 'staged', idempotent: true, itemCount: items.length };
        }

        await this.log(session, { orderId, stage: 'inventory.seller_stock_reservation.started', status: 'started', actor, correlationId, details: { itemCount: items.length } });
        for (const item of items) {
          const reservationId = orderId + ':' + String(item.lineNumber);
          const prior = existingById.get(reservationId);
          if (prior?.status === 'staged' || prior?.status === 'posted') continue;

          const quantity = Number(item.baseQuantity ?? item.quantity);
          if (!Number.isFinite(quantity) || quantity <= 0 || quantity > 1_000_000_000 ||
              Math.abs(quantity * 1_000_000 - Math.round(quantity * 1_000_000)) > 0.000001 ||
              !Types.ObjectId.isValid(String(item.offerId)) || !Types.ObjectId.isValid(String(item.sellerId))) {
            throw new BadRequestException('اطلاعات پیشنهاد فروشنده یا تعداد سفارش معتبر نیست.');
          }
          const offerId = new Types.ObjectId(String(item.offerId));
          const sellerId = new Types.ObjectId(String(item.sellerId));
          const productId = new Types.ObjectId(String(item.productId));
          const offerFilter = { _id: offerId, section: 'products', memberId: sellerId, 'offer.productId': productId,
            $expr: { $gte: [{ $subtract: ['$offer.stock', { $ifNull: ['$offer.reservedStock', 0] }] }, quantity] } };
          const reserved = await this.db.collection<any>('web_workspace_entries').updateOne(
            offerFilter, { $inc: { 'offer.reservedStock': quantity }, $set: { updatedAt: new Date() } }, { session },
          );
          if (!reserved.modifiedCount) throw new ConflictException('موجودی قابل سفارش این فروشنده برای محصول کافی نیست.');
          await reservations.insertOne({
            _id: reservationId, orderId, orderItemId: item._id, lineNumber: item.lineNumber,
            productId: String(item.productId), sellerId: String(item.sellerId), offerId: String(item.offerId),
            stagingWarehouseId: STAGING_WAREHOUSE_ID,
            quantity, status: 'staged', createdBy: actor.id, createdAt: new Date(), schemaVersion: 2,
          }, { session });
          await this.db.collection<any>('stagingWarehouseBalances').updateOne(
            { _id: STAGING_WAREHOUSE_ID + ':' + String(item.productId) },
            { $setOnInsert: { warehouseId: STAGING_WAREHOUSE_ID, productId: String(item.productId), createdAt: new Date() },
              $inc: { quantity, pendingAccounting: quantity }, $set: { updatedAt: new Date() } },
            { upsert: true, session },
          );
          await this.db.collection<any>('inventoryMovements').insertOne({
            _id: reservationId + ':stage', orderId, orderItemId: item._id,
            productId: String(item.productId), sellerId: String(item.sellerId), offerId: String(item.offerId),
            quantity, movementType: 'reserve_seller_stock_for_accounting',
            fromWarehouseId: 'SELLER:' + String(item.sellerId), toWarehouseId: STAGING_WAREHOUSE_ID,
            actor, correlationId, occurredAt: new Date(), schemaVersion: 2,
          }, { session });
        }
        await this.db.collection<any>('accountingOutbox').updateOne(
          { _id: 'order:' + orderId },
          { $setOnInsert: { orderId, eventType: 'order.inventory.staged', status: 'pending', attempts: 0, createdAt: new Date(), schemaVersion: 1 } },
          { upsert: true, session },
        );
        const [finalRows, allOrderItems] = await Promise.all([
          reservations.find({ orderId }, { session }).toArray(),
          this.db.collection<any>('orderItems').find({ orderId }, { session, projection: { _id: 1 } }).toArray(),
        ]);
        const allPosted = allOrderItems.length > 0 && finalRows.length === allOrderItems.length && finalRows.every(row => row.status === 'posted');
        const anyPosted = finalRows.some(row => row.status === 'posted');
        const inventoryStatus = allPosted ? 'posted_to_accounting'
          : anyPosted ? 'partially_posted'
            : finalRows.length < allOrderItems.length ? 'partially_staged' : 'staged';
        await this.db.collection<any>('orderMeta').updateOne({ _id: orderId },
          { $set: { 'inventory.status': inventoryStatus, 'inventory.source': 'seller_offers',
            'inventory.stagingWarehouseId': STAGING_WAREHOUSE_ID, updatedAt: new Date() } }, { session });
        await this.db.collection<any>('orders').updateOne({ _id: orderId }, { $set: { inventoryStatus, updatedAt: new Date() } }, { session });
        await this.log(session, { orderId, stage: 'inventory.seller_stock_reservation.completed', status: 'succeeded', actor, correlationId, details: { stagingWarehouseId: STAGING_WAREHOUSE_ID, itemCount: items.length, inventoryStatus } });
        return { orderId, status: inventoryStatus, stagingWarehouseId: STAGING_WAREHOUSE_ID, itemCount: items.length };
      });
    } catch (error: any) {
      await this.db.collection<any>('orderProcessingLogs').insertOne({
        orderId, stage: 'inventory.seller_stock_reservation.failed', status: 'failed', actor, correlationId,
        error: String(error?.message ?? error), occurredAt: new Date(), schemaVersion: 1,
      }).catch(() => undefined);
      throw error;
    }
  }

  async releaseStagedOrder(orderId: string, reason: string, actor: Actor, correlationId: string) {
    if (!reason?.trim()) throw new BadRequestException('علت آزادسازی رزرو الزامی است.');
    await this.ensureIndexes();
    try {
      return await runWithOptionalTransaction(this.connection, async session => {
      let result: any;
        const order = await this.db.collection<any>('orders').findOne({ _id: orderId }, { session });
        if (!order) throw new NotFoundException('سفارش پیدا نشد.');
        if (order.inventoryStatus === 'posted_to_accounting') {
          throw new ConflictException('سفارش ثبت‌شده در حسابداری قابل آزادسازی رزرو نیست؛ باید سند برگشت یا اصلاح صادر شود.');
        }
        const rows = await this.db.collection<any>('inventoryReservations').find({ orderId, status: 'staged' }, { session }).toArray();
        if (!rows.length) {
          if (order.inventoryStatus === 'released' || order.inventoryStatus === 'not_reserved') {
            result = { orderId, status: order.inventoryStatus, idempotent: true };
            return result;
          }
          throw new ConflictException('رزرو فعال برای این سفارش پیدا نشد.');
        }
        await this.log(session, { orderId, stage: 'inventory.reservation_release.started', status: 'started', actor, correlationId, details: { reason } });
        for (const row of rows) {
          const source = await this.db.collection<any>('web_workspace_entries').updateOne(
            { _id: new Types.ObjectId(row.offerId), memberId: new Types.ObjectId(row.sellerId),
              section: 'products', 'offer.productId': new Types.ObjectId(row.productId),
              'offer.reservedStock': { $gte: row.quantity } },
            { $inc: { 'offer.reservedStock': -row.quantity }, $set: { updatedAt: new Date() } }, { session },
          );
          if (!source.modifiedCount) throw new ConflictException('رزرو موجودی فروشنده با سوابق مغایرت دارد.');
          const staging = await this.db.collection<any>('stagingWarehouseBalances').updateOne(
            { _id: String(row.stagingWarehouseId || STAGING_WAREHOUSE_ID) + ':' + row.productId, quantity: { $gte: row.quantity }, pendingAccounting: { $gte: row.quantity } },
            { $inc: { quantity: -row.quantity, pendingAccounting: -row.quantity }, $set: { updatedAt: new Date() } }, { session },
          );
          if (!staging.modifiedCount) throw new ConflictException('موجودی انبار واسط با سوابق رزرو مغایرت دارد.');
          await this.db.collection<any>('inventoryReservations').updateOne({ _id: row._id, status: 'staged' },
            { $set: { status: 'released', releasedAt: new Date(), releaseReason: reason, updatedAt: new Date() } }, { session });
          await this.db.collection<any>('inventoryMovements').insertOne({
            _id: row._id + ':released', orderId, orderItemId: row.orderItemId,
            productId: row.productId, quantity: row.quantity, movementType: 'release_reservation',
            fromWarehouseId: String(row.stagingWarehouseId || STAGING_WAREHOUSE_ID), toWarehouseId: 'SELLER:' + row.sellerId,
            sellerId: row.sellerId, offerId: row.offerId,
            actor, correlationId, reason, occurredAt: new Date(), schemaVersion: 1,
          }, { session });
        }
        await this.db.collection<any>('accountingOutbox').updateOne({ _id: 'order:' + orderId },
          { $set: { status: 'cancelled', cancelledAt: new Date(), cancellationReason: reason, updatedAt: new Date() } }, { session });
        await this.db.collection<any>('orderMeta').updateOne({ _id: orderId },
          { $set: { 'inventory.status': 'released', 'inventory.releaseReason': reason, updatedAt: new Date() } }, { session });
        await this.db.collection<any>('orders').updateOne({ _id: orderId },
          { $set: { inventoryStatus: 'released', updatedAt: new Date() } }, { session });
        await this.log(session, { orderId, stage: 'inventory.reservation_release.completed', status: 'succeeded', actor, correlationId, details: { reason, lineCount: rows.length } });
        result = { orderId, status: 'released', lineCount: rows.length };
      return result;
      });
    } catch (error: any) {
      await this.db.collection<any>('orderProcessingLogs').insertOne({
        orderId, stage: 'inventory.reservation_release.failed', status: 'failed', actor, correlationId,
        error: String(error?.message ?? error), occurredAt: new Date(), schemaVersion: 1,
      }).catch(() => undefined);
      throw error;
    }
  }
}
