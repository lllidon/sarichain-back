import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';
import { runWithOptionalTransaction } from '../../database/transactions';
import { deliverySlots } from './web-delivery';

const SELLER_STATES = ['pending', 'accepted', 'preparing', 'ready', 'handed_over'] as const;
type SellerState = typeof SELLER_STATES[number];
const NEXT: Record<SellerState, SellerState | null> = {
  pending: 'accepted', accepted: 'preparing', preparing: 'ready', ready: null, handed_over: null,
};
const LABELS: Record<SellerState, string> = {
  pending: 'در انتظار بررسی', accepted: 'پذیرفته‌شده', preparing: 'در حال آماده‌سازی',
  ready: 'آماده بارگیری راننده', handed_over: 'بارگیری توسط راننده ثبت شد',
};

@Injectable()
export class SellerFulfillmentService {
  constructor(@InjectConnection() private readonly connection: Connection) {}
  private get db() { if (!this.connection.db) throw new Error('MongoDB is not connected.'); return this.connection.db; }

  async list(memberId: Types.ObjectId, page = 1, limit = 20, filter = 'active') {
    const sellerId = String(memberId);
    const safePage = Math.max(1, Math.floor(page));
    const safeLimit = Math.min(50, Math.max(1, Math.floor(limit)));
    const orderItems = this.db.collection<any>('orderItems');
    await orderItems.createIndex({ sellerId: 1, createdAt: -1, orderId: 1 }, { name: 'ix_seller_order_items_dashboard' });
    const lines = await orderItems.find({ sellerId, $or: [{ businessId: { $exists: false } }, { businessId: null }, { businessId: '' }] }).sort({ createdAt: -1, orderId: 1, lineNumber: 1 }).toArray();
    const orderIds = [...new Set(lines.map(line => String(line.orderId)))];
    if (!orderIds.length) return { items: [], total: 0, page: safePage, limit: safeLimit, counts: { active: 0, pending: 0, accepted: 0, preparing: 0, ready: 0, handed_over: 0 } };
    const [orders, fulfillments] = await Promise.all([
      this.db.collection<any>('orders').find({ _id: { $in: orderIds }, status: { $nin: ['creating', 'completed', 'cancelled', 'canceled', 'returned', 'refunded'] } },
        { projection: { signature: 0 } }).sort({ createdAt: -1, _id: -1 }).toArray(),
      this.db.collection<any>('sellerOrderFulfillments').find({ sellerId, orderId: { $in: orderIds } }).toArray(),
    ]);
    const visibleIds = new Set(orders.map(order => String(order._id)));
    const meta = await this.db.collection<any>('orderMeta').find({ _id: { $in: [...visibleIds] } }).toArray();
    const memberIds = Array.from(new Set(orders.map(order => order.memberId).filter(Boolean).map(String)))
      .filter((id: string) => Types.ObjectId.isValid(id))
      .map((id: string) => new Types.ObjectId(id));
    const buyers = memberIds.length ? await this.db.collection<any>('members').find({ _id: { $in: memberIds } },
      { projection: { fullName: 1, organization: 1, city: 1, province: 1 } }).toArray() : [];
    const fulfillmentByOrder = new Map(fulfillments.map(row => [String(row.orderId), row]));
    const metaByOrder = new Map(meta.map(row => [String(row._id), row]));
    const buyerById = new Map(buyers.map(row => [String(row._id), row]));
    const linesByOrder = new Map<string, any[]>();
    for (const line of lines) {
      const id = String(line.orderId);
      if (!visibleIds.has(id)) continue;
      const bucket = linesByOrder.get(id) ?? [];
      bucket.push({
        id: String(line._id), name: line.name, sku: line.sku, quantity: line.quantity,
        baseQuantity: line.baseQuantity, unitName: line.unitName, unit: line.unit,
        sellerName: line.sellerName, price: Number(line.producerUnitPrice ?? line.unitPrice?.max ?? line.unitPrice?.min ?? 0) / 1_000_000,
        subtotal: Number(line.producerLineSubtotal ?? line.lineSubtotal?.max ?? line.lineSubtotal?.min ?? 0) / 1_000_000,
      });
      linesByOrder.set(id, bucket);
    }
    const rows = orders.map(order => {
      const id = String(order._id);
      const fulfillment = fulfillmentByOrder.get(id);
      const state: SellerState = SELLER_STATES.includes(fulfillment?.status) ? fulfillment.status : 'pending';
      const buyer = buyerById.get(String(order.memberId));
      const shipping = metaByOrder.get(id)?.shipping ?? {};
      const delivery = order.delivery ?? {};
      const address = delivery.addressSnapshot ?? {};
      return {
        id, orderNumber: order.orderNumber, orderStatus: order.status, createdAt: order.createdAt,
        updatedAt: fulfillment?.updatedAt ?? order.updatedAt, status: state, statusLabel: LABELS[state],
        nextStatus: NEXT[state], buyer: { name: buyer?.organization || buyer?.fullName || 'مشتری ساری‌چین', city: buyer?.city || address.city || '', province: buyer?.province || address.province || '' },
        items: linesByOrder.get(id) ?? [], itemCount: (linesByOrder.get(id) ?? []).length,
        total: (linesByOrder.get(id) ?? []).reduce((sum, line) => sum + Number(line.subtotal || 0), 0),
        delivery: { method: delivery.method, dispatchDate: delivery.dispatchDate, slot: delivery.slot,
          addressTitle: address.title, city: address.city, province: address.province, shippingStatus: shipping.status },
        allowedToPrepare: metaByOrder.get(id)?.payment?.status === 'paid' && metaByOrder.get(id)?.payment?.settlementStatus === 'held' && Boolean(metaByOrder.get(id)?.payment?.escrowAccountCode),
      };
    });
    const filtered = filter === 'all' ? rows : filter === 'completed' ? rows.filter(row => row.status === 'handed_over')
      : rows.filter(row => row.status !== 'handed_over');
    const counts = { active: rows.filter(row => row.status !== 'handed_over').length,
      ...Object.fromEntries(SELLER_STATES.map(state => [state, rows.filter(row => row.status === state).length])) };
    return { items: filtered.slice((safePage - 1) * safeLimit, safePage * safeLimit), total: filtered.length,
      page: safePage, limit: safeLimit, counts };
  }

  async update(memberId: Types.ObjectId, orderId: string, target: string, options?: { source?: 'business_panel'; loadingDate?: string; loadingSlot?: string }) {
    if (!/^[a-f0-9]{64}$/i.test(orderId) || !SELLER_STATES.includes(target as SellerState)) {
      throw new BadRequestException('شناسه سفارش یا وضعیت انتخاب‌شده معتبر نیست.');
    }
    if (target === 'accepted' && options?.source === 'business_panel') {
      const loadingDate = String(options.loadingDate ?? '');
      const parsedLoadingDate = new Date(loadingDate + 'T00:00:00Z');
      const loadingSlot = String(options.loadingSlot ?? '');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(loadingDate) ||
          Number.isNaN(parsedLoadingDate.getTime()) || parsedLoadingDate.toISOString().slice(0, 10) !== loadingDate) {
        throw new BadRequestException('تاریخ بارگیری معتبر نیست.');
      }
      if (!deliverySlots.some(slot => slot.id === loadingSlot)) {
        throw new BadRequestException('بازه زمانی بارگیری معتبر نیست.');
      }
      const today = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Tehran', year: 'numeric', month: '2-digit', day: '2-digit',
      }).format(new Date());
      if (loadingDate < today) throw new BadRequestException('تاریخ بارگیری نمی‌تواند در گذشته باشد.');
    }
    const sellerId = String(memberId);
    const collection = this.db.collection<any>('sellerOrderFulfillments');
    await collection.createIndex({ orderId: 1, sellerId: 1 }, { unique: true, name: 'uq_seller_fulfillment_order_seller' });
    return await runWithOptionalTransaction(this.connection, async session => {
      let response: any;
        const orderItems = this.db.collection<any>('orderItems');
        const ownedLines = await orderItems.countDocuments({ orderId, sellerId }, { session });
        if (!ownedLines) throw new NotFoundException('این سفارش برای حساب شما ثبت نشده است.');
        const businessLines = await orderItems.countDocuments({ orderId, sellerId, businessId: { $exists: true, $nin: [null, ''] } }, { session });
        if (businessLines && options?.source !== 'business_panel') {
          throw new ConflictException('سفارش‌های کسب‌وکار باید از پنل اختصاصی کسب‌وکار تأیید و پردازش شوند.');
        }
        const order = await this.db.collection<any>('orders').findOne({ _id: orderId }, { session });
        if (!order || ['cancelled', 'canceled', 'returned', 'refunded', 'completed'].includes(order.status)) {
          throw new ConflictException('این سفارش دیگر قابل پردازش نیست.');
        }
        if (target === 'accepted' && options?.source === 'business_panel') {
          const requestedDate = String(order.delivery?.dispatchDate ?? '');
          const today = new Intl.DateTimeFormat('en-CA', {
            timeZone: 'Asia/Tehran', year: 'numeric', month: '2-digit', day: '2-digit',
          }).format(new Date());
          if (/^\d{4}-\d{2}-\d{2}$/.test(requestedDate) && requestedDate >= today && String(options.loadingDate) > requestedDate) {
            throw new ConflictException('تاریخ بارگیری نمی‌تواند بعد از زمان درخواستی آینده مشتری باشد.');
          }
        }
        const meta = await this.db.collection<any>('orderMeta').findOne({ _id: orderId }, { session });
        if (meta?.payment?.status !== 'paid' || meta.payment.settlementStatus !== 'held' || !meta.payment.escrowAccountCode) {
          throw new ConflictException('پرداخت کارسای سفارش در حساب واسط تأیید نشده است؛ پردازش سفارش ممکن نیست.');
        }
        const id = orderId + ':' + sellerId;
        const current = await collection.findOne({ _id: id }, { session });
        const previous: SellerState = SELLER_STATES.includes(current?.status) ? current.status : 'pending';
        if (previous === target) {
          if (target === 'accepted' && options?.source === 'business_panel') {
            const hasSchedule = Boolean(current?.loadingDate && current?.loadingSlot);
            if (!hasSchedule) {
              const now = new Date();
              const scheduleFields = {
                loadingDate: options.loadingDate,
                loadingSlot: options.loadingSlot,
                scheduleSource: 'business_panel',
                acceptedAt: current?.acceptedAt ?? now,
              };
              const scheduleUpdate = await collection.updateOne(
                { _id: id, status: previous, ...(current?.updatedAt ? { updatedAt: current.updatedAt } : {}) },
                { $set: { ...scheduleFields, updatedAt: now, updatedBy: memberId } },
                { session },
              );
              if (!scheduleUpdate.modifiedCount) {
                throw new ConflictException('وضعیت زمان بارگیری هم‌زمان تغییر کرده است؛ صفحه را تازه کنید.');
              }
              await this.db.collection<any>('sellerOrderFulfillmentEvents').insertOne({
                orderId, sellerId, fromStatus: previous, toStatus: previous, actorId: memberId,
                payload: { loadingDate: options.loadingDate, loadingSlot: options.loadingSlot, source: 'business_panel', scheduleOnly: true },
                occurredAt: now, schemaVersion: 1,
              }, { session });
              response = {
                orderId, status: previous, statusLabel: LABELS[previous], updatedAt: now,
                loadingDate: options.loadingDate, loadingSlot: options.loadingSlot, idempotent: false,
              };
              return response;
            }
            if (String(current.loadingDate) !== String(options.loadingDate) ||
                String(current.loadingSlot) !== String(options.loadingSlot)) {
              throw new ConflictException('زمان بارگیری این سفارش قبلاً تأیید شده است و از این مسیر قابل تغییر نیست.');
            }
          }
          response = {
            orderId, status: previous, statusLabel: LABELS[previous], idempotent: true,
            ...(current?.loadingDate ? { loadingDate: current.loadingDate, loadingSlot: current.loadingSlot } : {}),
          };
          return response;
        }
        if (NEXT[previous] !== target) throw new ConflictException('ترتیب مراحل پردازش رعایت نشده است؛ ابتدا مرحله قبلی را تکمیل کنید.');
        const now = new Date();
        const scheduleFields = target === 'accepted' && options?.source === 'business_panel'
          ? {
              loadingDate: options.loadingDate,
              loadingSlot: options.loadingSlot,
              scheduleSource: 'business_panel',
              acceptedAt: now,
            }
          : {};
        const updated = await collection.updateOne(
          { _id: id, ...(current ? { status: previous, updatedAt: current.updatedAt } : { status: { $exists: false } }) },
          { $set: { status: target, updatedAt: now, updatedBy: memberId, ...scheduleFields },
            $setOnInsert: { orderId, sellerId, createdAt: now } }, { upsert: !current, session },
        );
        if (!updated.modifiedCount && !updated.upsertedCount) throw new ConflictException('وضعیت سفارش هم‌زمان تغییر کرده است؛ صفحه را تازه کنید.');
        await this.db.collection<any>('sellerOrderFulfillmentEvents').insertOne({
          orderId, sellerId, fromStatus: previous, toStatus: target, actorId: memberId,
          ...(Object.keys(scheduleFields).length ? { payload: {
            loadingDate: options?.loadingDate, loadingSlot: options?.loadingSlot, source: 'business_panel',
          } } : {}),
          occurredAt: now, schemaVersion: 1,
        }, { session });

        const sellerIds = (await this.db.collection<any>('orderItems').distinct('sellerId', { orderId }, { session })).map(String);
        const fulfillmentRows = sellerIds.length
          ? await collection.find({ orderId, sellerId: { $in: sellerIds } }, { session }).toArray() : [];
        const stateBySeller = new Map(fulfillmentRows.map(row => [String(row.sellerId), row.status]));
        const allAccepted = sellerIds.length > 0 && sellerIds.every(id => ['accepted', 'preparing', 'ready', 'handed_over'].includes(stateBySeller.get(id)));
        const allReady = sellerIds.length > 0 && sellerIds.every(id => ['ready', 'handed_over'].includes(stateBySeller.get(id)));
        const anyPreparing = sellerIds.some(id => ['preparing', 'ready', 'handed_over'].includes(stateBySeller.get(id)));
        const nextOrderStatus = allReady ? 'ready_for_pickup' : anyPreparing ? 'processing' : allAccepted ? 'confirmed' : 'pending';
        const progression = ['pending', 'confirmed', 'processing', 'ready_for_pickup', 'driver_assigned', 'in_transit', 'completed'];
        const nextRank = progression.indexOf(nextOrderStatus);
        const earlierStatuses = progression.slice(0, nextRank);
        if (earlierStatuses.length) {
          const orderUpdate = await this.db.collection<any>('orders').updateOne(
            { _id: orderId, status: { $in: earlierStatuses } },
            { $set: { status: nextOrderStatus, updatedAt: now } }, { session },
          );
          if (orderUpdate.modifiedCount) {
            await this.db.collection<any>('orderEvents').updateOne(
              { _id: orderId + ':status:' + nextOrderStatus },
              { $setOnInsert: { orderId, type: 'order.status_changed', fromStatus: order.status,
                toStatus: nextOrderStatus, actorId: memberId, actorType: 'seller',
                occurredAt: now, payload: { source: 'seller_fulfillment' }, schemaVersion: 1 } },
              { upsert: true, session },
            );
            if (nextOrderStatus === 'ready_for_pickup') {
              await this.db.collection<any>('orderMeta').updateOne({ _id: orderId },
                { $set: { 'shipping.status': 'ready_for_pickup', updatedAt: now } }, { session });
            }
          }
        }
        response = {
          orderId, status: target, statusLabel: LABELS[target as SellerState], updatedAt: now,
          ...(Object.keys(scheduleFields).length ? { loadingDate: options?.loadingDate, loadingSlot: options?.loadingSlot } : {}),
        };
      return response;
    });
  }
}
