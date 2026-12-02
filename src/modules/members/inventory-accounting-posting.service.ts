import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { ClientSession, Connection, Types } from 'mongoose';
import { runWithOptionalTransaction } from '../../database/transactions';
import { InventoryWorkflowBaseService } from './inventory-workflow.base';
import { Actor } from './inventory-workflow.types';

@Injectable()
export class InventoryAccountingPostingService extends InventoryWorkflowBaseService {
  constructor(@InjectConnection() connection: Connection) { super(connection); }

  async confirmAccountingPosting(orderId: string, externalDocumentId: string, actor: Actor, correlationId: string) {
    if (!externalDocumentId?.trim()) throw new BadRequestException('شناسه سند حسابداری الزامی است.');
    await this.ensureIndexes();
    try {
      return await runWithOptionalTransaction(this.connection, async session => {
      let result: any;
        const orders = this.db.collection<any>('orders');
        const order = await orders.findOne({ _id: orderId }, { session });
        if (!order) throw new NotFoundException('سفارش پیدا نشد.');
        const meta = await this.db.collection<any>('orderMeta').findOne({ _id: orderId }, { session });
        if (meta?.accounting?.syncStatus === 'synced') {
          if (meta.accounting.externalDocumentId !== externalDocumentId) throw new ConflictException('این سفارش قبلاً با سند حسابداری دیگری ثبت شده است.');
          result = { orderId, status: 'posted', idempotent: true };
          return result;
        }
        const reservations = await this.db.collection<any>('inventoryReservations').find({ orderId, status: 'staged' }, { session }).toArray();
        if (!reservations.length) throw new ConflictException('سفارش در انبار واسط موجودی قابل ثبت ندارد.');
        await this.log(session, { orderId, stage: 'accounting.posting.started', status: 'started', actor, correlationId, details: { externalDocumentId } });
        for (const row of reservations) {
          const source = await this.db.collection<any>('web_workspace_entries').updateOne(
            { _id: new Types.ObjectId(row.offerId), memberId: new Types.ObjectId(row.sellerId),
              section: 'products', 'offer.productId': new Types.ObjectId(row.productId),
              'offer.stock': { $gte: row.quantity }, 'offer.reservedStock': { $gte: row.quantity } },
            { $inc: { 'offer.stock': -row.quantity, 'offer.reservedStock': -row.quantity }, $set: { updatedAt: new Date() } }, { session },
          );
          if (!source.modifiedCount) throw new ConflictException('موجودی پیشنهاد فروشنده با رزرو ثبت‌شده مغایرت دارد.');
          const stagingId = row.stagingWarehouseId + ':' + row.productId;
          const staged = await this.db.collection<any>('stagingWarehouseBalances').updateOne(
            { _id: stagingId, quantity: { $gte: row.quantity }, pendingAccounting: { $gte: row.quantity } },
            { $inc: { quantity: -row.quantity, pendingAccounting: -row.quantity }, $set: { updatedAt: new Date() } }, { session },
          );
          if (!staged.modifiedCount) throw new ConflictException('موجودی انبار واسط با سند سفارش مغایرت دارد.');
          await this.db.collection<any>('inventoryReservations').updateOne({ _id: row._id, status: 'staged' },
            { $set: { status: 'posted', postedAt: new Date(), accountingDocumentId: externalDocumentId, updatedAt: new Date() } }, { session });
          await this.db.collection<any>('inventoryMovements').insertOne({
            _id: row._id + ':accounted', orderId, orderItemId: row.orderItemId,
            productId: row.productId, quantity: row.quantity, movementType: 'accounting_issue',
            fromWarehouseId: 'SELLER:' + row.sellerId, toWarehouseId: null,
            sellerId: row.sellerId, offerId: row.offerId,
            accountingDocumentId: externalDocumentId, actor, correlationId,
            occurredAt: new Date(), schemaVersion: 1,
          }, { session });
        }
        await this.db.collection<any>('orderMeta').updateOne({ _id: orderId },
          { $set: { 'accounting.externalDocumentId': externalDocumentId, 'accounting.syncStatus': 'synced',
            'accounting.syncedAt': new Date(), updatedAt: new Date() } }, { session });
        await this.db.collection<any>('accountingOutbox').updateOne(
          { _id: 'order:' + orderId },
          { $set: { status: 'completed', externalDocumentId, completedAt: new Date(), updatedAt: new Date() } },
          { session },
        );
        await this.db.collection<any>('orderMeta').updateOne({ _id: orderId },
          { $set: { 'inventory.status': 'posted_to_accounting', 'inventory.postedAt': new Date(), updatedAt: new Date() } }, { session });
        await orders.updateOne({ _id: orderId }, { $set: { inventoryStatus: 'posted_to_accounting', updatedAt: new Date() } }, { session });
        await this.log(session, { orderId, stage: 'accounting.posting.completed', status: 'succeeded', actor, correlationId, details: { externalDocumentId, lineCount: reservations.length } });
        result = { orderId, status: 'posted', externalDocumentId };
      return result;
      });
    } catch (error: any) {
      await this.db.collection<any>('orderProcessingLogs').insertOne({
        orderId, stage: 'accounting.posting.failed', status: 'failed', actor, correlationId,
        error: String(error?.message ?? error), occurredAt: new Date(), schemaVersion: 1,
      }).catch(() => undefined);
      throw error;
    }
  }
}
