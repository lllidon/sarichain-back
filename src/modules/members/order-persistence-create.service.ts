import { ConflictException, Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection } from 'mongoose';
import { normalizePhone } from '../auth/phone';
import { moneyToMinor } from './order-persistence.constants';
import { OrderCreateInput } from './order-persistence.types';
import { OrderPersistenceBaseService } from './order-persistence.base';

@Injectable()
export class OrderPersistenceCreateService extends OrderPersistenceBaseService {
  constructor(@InjectConnection() connection: Connection) { super(connection); }

  async create(input: OrderCreateInput) {
    await this.ensureIndexes();
    await this.recordWorkflowLog({ orderId: input.id, stage: 'order.persistence.started', status: 'started', actorId: input.memberId, correlationId: input.source.requestId, details: { itemCount: input.items.length } });
    const orders = this.db.collection<any>('orders');
    const existing = await orders.findOne({ _id: input.id });
    if (existing) {
      if (existing.signature !== input.signature || String(existing.memberId) !== String(input.memberId)) {
        throw new ConflictException('این شناسه درخواست قبلاً برای سفارش دیگری استفاده شده است.');
      }
      if (existing.status === 'pending' || existing.status !== 'creating') return this.summary(existing);
    }

    let orderNumber = existing?.orderNumber as string | undefined;
    if (!orderNumber) {
      // Use the Iranian (Jalali) calendar and Tehran's local date for customer-facing order numbers.
      const dateParts = new Intl.DateTimeFormat('en-US-u-ca-persian-nu-latn', {
        timeZone: 'Asia/Tehran', year: 'numeric', month: '2-digit', day: '2-digit',
      }).formatToParts(new Date()).reduce<Record<string, string>>((parts, part) => {
        if (part.type !== 'literal') parts[part.type] = part.value;
        return parts;
      }, {});
      const year = dateParts.year?.slice(-2);
      const month = dateParts.month?.padStart(2, '0');
      const day = dateParts.day?.padStart(2, '0');
      if (!year || !month || !day) throw new ConflictException('تاریخ سفارش برای تولید شماره سفارش قابل محاسبه نیست.');

      const normalizedPhone = input.customerPhone ? normalizePhone(input.customerPhone) : '';
      const customerCode = normalizedPhone ? normalizedPhone.slice(-2) : '00';
      const dateCode = year + month + day;

      // MongoDB Node driver versions differ: v5 returns ModifyResult.value (document),
      // while newer versions return the updated document directly.
      const counterResult = await this.db.collection<any>('order_sequences').findOneAndUpdate(
        { _id: 'orders:' + dateCode + ':' + customerCode },
        { $inc: { value: 1 }, $setOnInsert: { createdAt: new Date() } },
        { upsert: true, returnDocument: 'after' },
      ) as any;
      const counterDocument = counterResult?.value && typeof counterResult.value === 'object'
        ? counterResult.value
        : counterResult;
      const sequence = Number(counterDocument?.value);
      if (!Number.isSafeInteger(sequence) || sequence < 1) {
        throw new ConflictException('شمارنده شماره سفارش به‌درستی تولید نشد.');
      }
      orderNumber = 'SC' + dateCode + customerCode + String(sequence).padStart(4, '0');
    }

    const now = new Date();
    const order = {
      _id: input.id, orderNumber, memberId: input.memberId, createdBy: input.memberId,
      status: 'creating', inventoryStatus: 'not_reserved', currency: input.currency, subtotal: {
        min: moneyToMinor(input.subtotal.min), max: moneyToMinor(input.subtotal.max),
      }, total: moneyToMinor(input.total), producerSubtotal: {
        min: moneyToMinor(input.producerSubtotal.min), max: moneyToMinor(input.producerSubtotal.max),
      }, price: {
        min: moneyToMinor(input.price.min), max: moneyToMinor(input.price.max),
      }, itemCount: input.items.length, source: input.source, signature: input.signature, ...(input.delivery && { delivery: input.delivery }),
      schemaVersion: 1, createdAt: existing?.createdAt ?? now, updatedAt: now,
    };
    await orders.updateOne({ _id: input.id }, { $setOnInsert: order }, { upsert: true });
    const current = await orders.findOne({ _id: input.id });
    if (!current || current.signature !== input.signature) throw new ConflictException('ثبت سفارش هم‌زمان با درخواست دیگری تداخل پیدا کرد.');
    if (current.status !== 'pending') {
      const itemCollection = this.db.collection<any>('orderItems');
      for (let index = 0; index < input.items.length; index++) {
        const item = input.items[index];
        const unitPriceMin = moneyToMinor(item.price.min);
        const unitPriceMax = moneyToMinor(item.price.max);
        await itemCollection.replaceOne({ _id: input.id + ':' + (index + 1) }, { 
          _id: input.id + ':' + (index + 1), orderId: input.id, lineNumber: index + 1,
          productId: item.productId, offerId: item.offerId, sellerId: item.sellerId, name: item.name,
          quantity: item.quantity, baseQuantity: item.baseQuantity, unitId: item.unitId,
          unitName: item.unitName, unitsPerPack: item.unitsPerPack,
          unitPrice: { min: unitPriceMin, max: unitPriceMax },
          lineSubtotal: { min: moneyToMinor(item.price.min * item.baseQuantity), max: moneyToMinor(item.price.max * item.baseQuantity) },
          producerUnitPrice: moneyToMinor(item.producerPrice),
          producerLineSubtotal: moneyToMinor(item.producerPrice * item.baseQuantity),
          ...(item.businessId && { businessId: item.businessId }),
          ...(item.businessProductId && { businessProductId: item.businessProductId }),
          ...(Number.isSafeInteger(item.producerPriceMinor) && { producerPriceMinor: item.producerPriceMinor }),
          ...(item.producerCurrencyCode && { producerCurrencyCode: item.producerCurrencyCode }),
          ...(Number.isFinite(Number(item.exchangeRateTomanPerKarsha)) && Number(item.exchangeRateTomanPerKarsha) > 0 && { exchangeRateTomanPerKarsha: Number(item.exchangeRateTomanPerKarsha) }),
          commissionCategoryId: item.commissionCategoryId ?? null,
          commissionCategoryName: item.commissionCategoryName ?? null,
          commissionRateBps: item.commissionRateBps ?? 0,
          commissionRatePercent: item.commissionRatePercent ?? 0,
          commissionSourceCategoryId: item.commissionSourceCategoryId ?? null,
          commissionSourceCategoryName: item.commissionSourceCategoryName ?? null,
          commissionPolicyVersion: item.commissionPolicyVersion ?? 0,
          ...(item.pickupLocation && { pickupLocation: item.pickupLocation }),
          currency: input.currency, sellerName: item.sellerName,
          createdBy: input.memberId, createdAt: now, updatedAt: now, schemaVersion: 1,
        }, { upsert: true });
      }
      await this.db.collection<any>('orderMeta').updateOne({ _id: input.id }, {
        $setOnInsert: { orderId: input.id, createdAt: now },
        $set: {
          shipping: input.delivery ? { method: input.delivery, status: 'pending' } : { status: 'not_requested' },
          payment: input.payment ? { ...input.payment, currency: input.currency, settlementStatus: 'held' } : { method: 'unselected', status: 'pending', currency: input.currency },
          inventory: { status: 'not_reserved', source: 'seller_offers', stagingWarehouseId: null },
          discounts: { total: 0, currency: input.currency, allocations: [] },
          accounting: { provider: null, externalDocumentId: null, syncStatus: 'not_synced' },
          extensions: {}, updatedAt: now, schemaVersion: 1,
        },
      }, { upsert: true });
      await this.db.collection<any>('orderEvents').updateOne(
        { _id: input.id + ':created' },
        { $setOnInsert: { orderId: input.id, type: 'order.created', fromStatus: null, toStatus: 'pending', actorId: input.memberId, occurredAt: now, payload: { source: input.source }, schemaVersion: 1 } },
        { upsert: true },
      );
      await orders.updateOne({ _id: input.id, status: 'creating' }, { $set: { status: 'pending', updatedAt: new Date() } });
      await this.recordWorkflowLog({ orderId: input.id, stage: 'order.persistence.completed', status: 'succeeded', actorId: input.memberId, correlationId: input.source.requestId, details: { orderNumber, itemCount: input.items.length } });
    }
    return this.summary(await orders.findOne({ _id: input.id }));
  }
}
