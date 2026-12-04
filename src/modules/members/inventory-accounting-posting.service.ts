import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { ClientSession, Connection, Types } from 'mongoose';
import { runWithOptionalTransaction } from '../../database/transactions';
import { InventoryWorkflowBaseService } from './inventory-workflow.base';
import { Actor } from './inventory-workflow.types';
import { STAGING_WAREHOUSE_ID } from './inventory-workflow.constants';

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
          if (meta.accounting.externalDocumentId && meta.accounting.externalDocumentId !== externalDocumentId &&
              !meta.accounting.businessDocuments) {
            throw new ConflictException('این سفارش قبلاً با سند حسابداری دیگری ثبت شده است.');
          }
          result = { orderId, status: 'posted', idempotent: true,
            ...(meta.accounting.businessDocuments && { businessDocuments: meta.accounting.businessDocuments }) };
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
          const stagingId = String(row.stagingWarehouseId || STAGING_WAREHOUSE_ID) + ':' + row.productId;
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
  async confirmBusinessAccountingPosting(
    orderId: string,
    businessId: string,
    coreMemberId: string,
    externalDocumentId: string,
    actor: Actor,
    correlationId: string,
  ) {
    if (!Types.ObjectId.isValid(businessId) || !Types.ObjectId.isValid(coreMemberId)) {
      throw new BadRequestException('شناسه کسب‌وکار یا حساب تولیدکننده معتبر نیست.');
    }
    if (!externalDocumentId?.trim() || externalDocumentId.length > 120) {
      throw new BadRequestException('شناسه سند حسابداری معتبر نیست.');
    }
    await this.ensureIndexes();
    const businessFilter: any = {
      section: 'products',
      memberId: new Types.ObjectId(coreMemberId),
      $or: [
        { 'offer.businessId': businessId },
        ...(businessId === coreMemberId ? [{ 'offer.businessId': { $exists: false } }] : []),
      ],
    };
    const businessOffers = await this.db.collection<any>('web_workspace_entries')
      .find(businessFilter, { projection: { _id: 1 } }).toArray();
    const offerIds = businessOffers.map(row => String(row._id));
    if (!offerIds.length) throw new NotFoundException('عرضه‌ای برای این کسب‌وکار پیدا نشد.');

    try {
      return await runWithOptionalTransaction(this.connection, async session => {
        const orders = this.db.collection<any>('orders');
        const order = await orders.findOne({ _id: orderId }, { session });
        if (!order) throw new NotFoundException('سفارش پیدا نشد.');
        const metaCollection = this.db.collection<any>('orderMeta');
        const meta = await metaCollection.findOne({ _id: orderId }, { session });
        const reservationCollection = this.db.collection<any>('inventoryReservations');
        const rows = await reservationCollection.find(
          { orderId, offerId: { $in: offerIds } }, { session },
        ).toArray();
        if (!rows.length) throw new ConflictException('رزرو موجودی این کسب‌وکار برای سفارش پیدا نشد.');

        const businessDocument = meta?.accounting?.businessDocuments?.[businessId];
        if (businessDocument?.syncStatus === 'synced') {
          const canonicalDocumentId = String(businessDocument.externalDocumentId ?? '');
          if (canonicalDocumentId !== externalDocumentId) {
            // A previous application version could acknowledge the same invoice by its
            // display number while a retry now supplies its immutable Mongo invoice ID.
            // Treat this as an idempotent retry only when every reservation for this
            // business is already posted against the exact document stored on the order.
            const alreadyPostedToCanonicalDocument = Boolean(canonicalDocumentId) &&
              rows.every(row => row.status === 'posted' &&
                String(row.accountingDocumentId ?? '') === canonicalDocumentId);
            if (!alreadyPostedToCanonicalDocument) {
              throw new ConflictException('این سفارش برای کسب‌وکار قبلاً با سند حسابداری دیگری ثبت شده است.');
            }
            return {
              orderId, businessId, status: 'posted', idempotent: true,
              externalDocumentId: canonicalDocumentId,
              requestedExternalDocumentId: externalDocumentId,
              legacyDocumentReference: true,
            };
          }
          return { orderId, businessId, status: 'posted', idempotent: true, externalDocumentId: canonicalDocumentId };
        }
        for (const row of rows) {
          if (row.status === 'posted') {
            if (String(row.accountingDocumentId ?? '') !== externalDocumentId) {
              throw new ConflictException('رزرو این قلم قبلاً با سند حسابداری دیگری ثبت شده است.');
            }
            continue;
          }
          if (row.status !== 'staged') {
            throw new ConflictException('وضعیت رزرو موجودی این کسب‌وکار قابل ثبت حسابداری نیست.');
          }
          const source = await this.db.collection<any>('web_workspace_entries').updateOne(
            { _id: new Types.ObjectId(row.offerId), memberId: new Types.ObjectId(row.sellerId),
              section: 'products', 'offer.productId': new Types.ObjectId(row.productId),
              'offer.stock': { $gte: row.quantity }, 'offer.reservedStock': { $gte: row.quantity } },
            { $inc: { 'offer.stock': -row.quantity, 'offer.reservedStock': -row.quantity }, $set: { updatedAt: new Date() } },
            { session },
          );
          if (!source.modifiedCount) throw new ConflictException('موجودی پیشنهاد فروشنده با رزرو ثبت‌شده مغایرت دارد.');
          const stagingWarehouseId = String(row.stagingWarehouseId || STAGING_WAREHOUSE_ID);
          const staging = await this.db.collection<any>('stagingWarehouseBalances').updateOne(
            { _id: stagingWarehouseId + ':' + row.productId, quantity: { $gte: row.quantity }, pendingAccounting: { $gte: row.quantity } },
            { $inc: { quantity: -row.quantity, pendingAccounting: -row.quantity }, $set: { updatedAt: new Date() } },
            { session },
          );
          if (!staging.modifiedCount) throw new ConflictException('موجودی انبار واسط با سند سفارش مغایرت دارد.');
          const posted = await reservationCollection.updateOne(
            { _id: row._id, status: 'staged' },
            { $set: { status: 'posted', postedAt: new Date(), accountingDocumentId: externalDocumentId, updatedAt: new Date() } },
            { session },
          );
          if (!posted.modifiedCount) throw new ConflictException('وضعیت رزرو سفارش هم‌زمان تغییر کرده است.');
          await this.db.collection<any>('inventoryMovements').updateOne(
            { _id: row._id + ':accounted' },
            { $setOnInsert: {
              orderId, orderItemId: row.orderItemId, productId: row.productId, quantity: row.quantity,
              movementType: 'accounting_issue', fromWarehouseId: 'SELLER:' + row.sellerId, toWarehouseId: null,
              sellerId: row.sellerId, offerId: row.offerId, accountingDocumentId: externalDocumentId,
              actor, correlationId, occurredAt: new Date(), schemaVersion: 1,
            } },
            { upsert: true, session },
          );
        }

        const [allReservations, allOrderItems] = await Promise.all([
          reservationCollection.find({ orderId }, { session }).toArray(),
          this.db.collection<any>('orderItems').find({ orderId }, { session, projection: { _id: 1 } }).toArray(),
        ]);
        const allPosted = allOrderItems.length > 0 &&
          allReservations.length === allOrderItems.length &&
          allReservations.every(row => row.status === 'posted');
        const now = new Date();
        const businessDocumentsPath = 'accounting.businessDocuments.' + businessId;
        await metaCollection.updateOne(
          { _id: orderId },
          { $set: {
            [businessDocumentsPath]: { externalDocumentId, syncStatus: 'synced', syncedAt: now },
            'accounting.syncStatus': allPosted ? 'synced' : 'partial',
            'inventory.status': allPosted ? 'posted_to_accounting' : 'partially_posted',
            updatedAt: now,
          } },
          { session },
        );
        await this.db.collection<any>('accountingOutbox').updateOne(
          { _id: 'order:' + orderId },
          { $set: { status: allPosted ? 'completed' : 'partial', updatedAt: now, ...(allPosted ? { completedAt: now } : {}) } },
          { session },
        );
        await orders.updateOne(
          { _id: orderId },
          { $set: { inventoryStatus: allPosted ? 'posted_to_accounting' : 'partially_posted', updatedAt: now } },
          { session },
        );
        await this.log(session, {
          orderId, stage: 'accounting.business_posting.completed', status: 'succeeded', actor, correlationId,
          details: { businessId, externalDocumentId, lineCount: rows.length, allPosted },
        });
        return { orderId, businessId, status: 'posted', externalDocumentId, allPosted, lineCount: rows.length };
      });
    } catch (error: any) {
      await this.db.collection<any>('orderProcessingLogs').insertOne({
        orderId, stage: 'accounting.business_posting.failed', status: 'failed', actor, correlationId,
        error: String(error?.message ?? error), occurredAt: new Date(), schemaVersion: 1,
      }).catch(() => undefined);
      throw error;
    }
  }

}
