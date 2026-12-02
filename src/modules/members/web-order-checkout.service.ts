import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { createHash, randomUUID } from 'node:crypto';
import { Connection, Model } from 'mongoose';
import { PriceRange, Product } from '../products/schemas/product.schema';
import { CartService } from '../cart/cart.service';
import { customerFacingPrice, producerOffers } from '../catalog/producer-offers';
import { quoteBasketDelivery, resolveDelivery } from './web-delivery';
import { OrderPersistenceService } from './order-persistence.service';
import { KarshaLedgerService } from './karsha-ledger.service';
import { WebOrderDto } from './dto/web-order.dto';
import { StringIdDocument } from './web-order.types';

@Injectable()
export class WebOrderCheckoutService {
  constructor(
    private readonly cart: CartService,
    @InjectModel(Product.name) private readonly products: Model<Product>,
    private readonly orderPersistence: OrderPersistenceService,
    private readonly karsha: KarshaLedgerService,
    @InjectConnection() private readonly connection: Connection,
  ) {}

  async create(member: any, visitorId: string | undefined, sessionId: string | undefined, input: WebOrderDto) {
async create(member: any, visitorId: string | undefined, sessionId: string | undefined, input: WebOrderDto) {
    let workflowOrderId = 'request:' + input.requestId;
    try {
      const request = input.items.map(({ productId, quantity, unitId, offerId }) => ({
        productId: productId.toLowerCase(), quantity, ...(unitId && unitId !== 'unit' && { unitId }),
        ...(offerId && { offerId: offerId.toLowerCase() }),
      }));
      const savedAddress = input.delivery?.addressId
        ? member.deliveryAddresses?.find(address => address.id === input.delivery!.addressId) : undefined;
      if (input.delivery?.addressId && (!savedAddress || savedAddress.latitude == null || savedAddress.longitude == null)) {
        throw new BadRequestException('نشانی انتخاب‌شده معتبر نیست یا موقعیت جغرافیایی آن ثبت نشده است. از تنظیمات نشانی‌ها موقعیت را مشخص کنید.');
      }
      const requestedDelivery = input.delivery && {
        method: input.delivery.method, dispatchDate: input.delivery.dispatchDate, slot: input.delivery.slot,
        addressId: input.delivery.addressId,
        ...(savedAddress && { addressSnapshot: {
          id: savedAddress.id, title: savedAddress.title, recipientName: savedAddress.recipientName,
          phone: savedAddress.phone, address: savedAddress.address, province: savedAddress.province,
          city: savedAddress.city, postalCode: savedAddress.postalCode,
          latitude: savedAddress.latitude, longitude: savedAddress.longitude,
        } }),
        destination: savedAddress ? { latitude: savedAddress.latitude!, longitude: savedAddress.longitude!, city: savedAddress.city, province: savedAddress.province } : input.delivery.destination,
        quotedFee: input.delivery.quotedFee,
        quotedRouteMode: input.delivery.quotedRouteMode, quotedDistanceKm: input.delivery.quotedDistanceKm,
      };
      const selfPickup = requestedDelivery?.method === 'pickup_at_farm';
      if (!selfPickup && (!requestedDelivery?.destination ||
          !Number.isFinite(requestedDelivery.destination.latitude) || !Number.isFinite(requestedDelivery.destination.longitude))) {
        throw new BadRequestException('نشانی و موقعیت جغرافیایی مقصد برای ثبت سفارش الزامی است.');
      }
      const signature = JSON.stringify({ items: request, delivery: requestedDelivery });
      const fromCart = input.cartRevision != null;
      const orderKey = fromCart ? 'cart:' + input.cartRevision : input.requestId;
      const id = createHash('sha256').update(member.id + ':' + orderKey).digest('hex');
      workflowOrderId = id;
      await this.orderPersistence.recordWorkflowLog({ orderId: id, stage: 'checkout.request.received', status: 'succeeded', actorId: member._id, correlationId: input.requestId, details: { itemCount: request.length, fromCart } });
      const existing = await this.orderPersistence.findExisting(id, signature, member._id);
      if (existing) {
        await this.orderPersistence.recordWorkflowLog({ orderId: id, stage: 'checkout.idempotency.replayed', status: 'succeeded', actorId: member._id, correlationId: input.requestId });
        if (fromCart) await this.cart.clear(member._id, input.cartRevision);
        return existing;
      }
  
      const checkout = fromCart ? await this.cart.checkout(member._id, input.cartRevision!, request) : null;
      await this.orderPersistence.recordWorkflowLog({ orderId: id, stage: 'checkout.cart.validated', status: 'succeeded', actorId: member._id, correlationId: input.requestId, details: { cartRevision: input.cartRevision } });
      const records = await this.products.find({
        _id: { $in: request.map(item => item.productId) }, isActive: true,
      }).select('name saleUnit saleUnits maxOrderQuantity kind masterId').lean();
      const products = new Map(records.map(product => [String(product._id), product]));
      const offers = await producerOffers(this.products.db.db!, [...products.keys()]);
      const masterIds = records.flatMap(product => product.kind === 'variant' && product.masterId ? [product.masterId] : []);
      const parents = masterIds.length ? await this.products.find({ _id: { $in: masterIds }, kind: 'master', isActive: true })
        .select('name saleUnit saleUnits maxOrderQuantity').lean() : [];
      const masters = new Map(parents.map(product => [String(product._id), product]));
      const quantities = new Map<string, number>();
      const familyQuantities = new Map<string, number>();
      const offerQuantities = new Map<string, number>();
      const lines = new Set<string>();
      const items = request.map(({ productId, quantity, unitId, offerId }) => {
        const product = products.get(productId);
        const parent = product?.kind === 'variant' ? masters.get(String(product.masterId)) : undefined;
        if (!product || (product.kind === 'variant' && !parent)) throw new BadRequestException('یکی از محصولات برای سفارش در دسترس نیست.');
        const saleUnits = product.saleUnits?.length ? product.saleUnits : parent?.saleUnits;
        const unit = unitId ? saleUnits?.find(option => option.code === unitId) : undefined;
        if (unitId && !unit) throw new BadRequestException('واحد فروش محصول در دسترس نیست.');
        const unitsPerPack = unit?.quantity ?? 1;
        const baseQuantity = quantity * unitsPerPack;
        const availableOffers = offers.get(productId) ?? [];
        const offer = offerId ? availableOffers.find(item => item.id === offerId) : availableOffers.find(item => item.stock >= 1);
        if (!offer) throw new BadRequestException('عرضهٔ فروشنده در دسترس نیست.');
        const quoted = checkout?.find(line => line.productId === productId && line.offerId === offerId && line.unitId === (unitId ?? 'unit'));
        if (checkout && (!quoted || quoted.price !== Math.round(customerFacingPrice(offer.price) * 1_000_000) * unitsPerPack / 1_000_000)) {
          throw new ConflictException('قیمت عرضه تغییر کرده است. سبد خرید را دوباره بررسی کنید.');
        }
        const key = [productId, unitId ?? 'unit', offer.id].join(':');
        if (lines.has(key)) throw new BadRequestException('واحد تکراری برای محصول ارسال شده است.');
        lines.add(key);
        const offeredQuantity = (offerQuantities.get(offer.id) ?? 0) + baseQuantity;
        if (offeredQuantity > offer.stock) throw new BadRequestException('تعداد سفارش از موجودی اعلامی فروشنده بیشتر است.');
        offerQuantities.set(offer.id, offeredQuantity);
        const accumulated = (quantities.get(productId) ?? 0) + baseQuantity;
        const familyId = parent ? String(parent._id) : productId;
        const familyTotal = (familyQuantities.get(familyId) ?? 0) + baseQuantity;
        if (!Number.isSafeInteger(accumulated) || !Number.isSafeInteger(familyTotal)) {
          throw new BadRequestException('تعداد سفارش بیش از حد قابل محاسبه است.');
        }
        if (product.maxOrderQuantity != null && accumulated > product.maxOrderQuantity) {
          throw new BadRequestException(`تعداد «${product.name}» از سقف ${product.maxOrderQuantity} واحد اصلی بیشتر است.`);
        }
        const familyLimit = parent ? parent.maxOrderQuantity : product.kind === 'master' ? product.maxOrderQuantity : null;
        if (familyLimit != null && familyTotal > familyLimit) {
          throw new BadRequestException(`تعداد «${parent?.name ?? product.name}» و گزینه‌های آن از سقف ${familyLimit} واحد اصلی بیشتر است.`);
        }
        quantities.set(productId, accumulated);
        familyQuantities.set(familyId, familyTotal);
        return {
          productId, quantity, baseQuantity, name: product.name, unitId: unitId ?? 'unit',
          unitName: unit?.name ?? offer.unit, unitsPerPack,
          price: { min: customerFacingPrice(offer.price), max: customerFacingPrice(offer.price) },
          producerPrice: offer.price, pickupLocation: offer.pickupLocation,
          offerId: offer.id, sellerId: offer.sellerId, sellerName: offer.name,
        };
      });
      await this.orderPersistence.recordWorkflowLog({ orderId: id, stage: 'checkout.products.validated', status: 'succeeded', actorId: member._id, correlationId: input.requestId, details: { itemCount: items.length } });
      const shippingOptions = requestedDelivery
        ? await quoteBasketDelivery(this.products.db.db!, request, requestedDelivery.destination)
        : [];
      const delivery = requestedDelivery ? resolveDelivery(requestedDelivery, shippingOptions) : undefined;
      if (delivery && input.delivery?.quotedFee !== undefined && (
        Math.abs(delivery.fee - input.delivery.quotedFee) > 0.0001 ||
        delivery.routeMode !== input.delivery.quotedRouteMode ||
        Math.abs((delivery.distanceKm ?? 0) - (input.delivery.quotedDistanceKm ?? 0)) > 0.11
      )) {
        throw new ConflictException('تعرفه یا مسیر حمل تغییر کرده است؛ گزینه‌های ارسال را دوباره بررسی کنید.');
      }
      const currency = 'KAR';
      const sum = (bound: keyof PriceRange) => items.reduce((total, item) =>
        total + Math.round(item.price[bound] * 1_000_000) * item.baseQuantity, 0);
      const min = sum('min'), max = sum('max');
      const producerMinor = items.reduce((total, item) =>
        total + Math.round(item.producerPrice * 1_000_000) * item.baseQuantity, 0);
      if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || !Number.isSafeInteger(producerMinor) || min < 0 || max < min || producerMinor < 0) {
        throw new BadRequestException('بازه قیمت سفارش معتبر نیست.');
      }
      const shipping = Math.round((delivery?.fee ?? 0) * 1_000_000);
      if (!Number.isSafeInteger(max + shipping)) throw new BadRequestException('مبلغ سفارش بیش از حد مجاز است.');
      const subtotal = { min: min / 1_000_000, max: max / 1_000_000 };
      const producerSubtotal = { min: producerMinor / 1_000_000, max: producerMinor / 1_000_000 };
      const price = { min: (min + shipping) / 1_000_000, max: (max + shipping) / 1_000_000 };
      const total = price.max;
      const escrowAccountCode = 'marketplace_order_escrow:' + id;
      await this.karsha.debit(member.id, total, {
        type: 'purchase', reason: 'پرداخت و نگهداری اعتبار سفارش ' + id,
        idempotencyKey: 'order-payment:' + id, counterAccountCode: escrowAccountCode,
      });
      let saved: any;
      try {
        saved = await this.orderPersistence.create({
          id, memberId: member._id, customerPhone: member.phone, signature, items, subtotal, producerSubtotal, price, total, currency: 'KAR',
          ...(delivery && { delivery: delivery as unknown as Record<string, unknown> }),
          payment: { method: 'karsha', status: 'paid', escrowAccountCode, paidAt: new Date() },
          source: { channel: 'web', requestId: input.requestId, ...(fromCart && { cartRevision: input.cartRevision }) },
        });
      } catch (persistenceError) {
        let refundFailed = false;
        try {
          await this.karsha.credit(member.id, total, {
            kind: 'purchase_refund', reason: 'بازگشت خودکار اعتبار سفارش ثبت‌نشده ' + id,
            idempotencyKey: 'order-refund:creation-failed:' + id, counterAccountCode: escrowAccountCode,
          });
        } catch {
          refundFailed = true;
        }
        await this.connection.db!.collection<any>('orders').updateOne({ _id: id, status: { $in: ['creating', 'pending'] } },
          { $set: { status: 'cancelled', updatedAt: new Date() } }).catch(() => undefined);
        await this.connection.db!.collection<any>('orderMeta').updateOne({ _id: id },
          { $set: {
            'payment.status': refundFailed ? 'refund_pending' : 'refunded',
            'payment.settlementStatus': refundFailed ? 'refund_pending' : 'refunded',
            'payment.refundAttemptedAt': new Date(), updatedAt: new Date(),
          }, $setOnInsert: { orderId: id, createdAt: new Date() } }, { upsert: true }).catch(() => undefined);
        if (refundFailed) {
          throw new ConflictException('سفارش ثبت نشد و بازگشت کارسا نیازمند بررسی پشتیبانی است.');
        }
        throw persistenceError;
      }
      await this.orderPersistence.recordWorkflowLog({ orderId: id, stage: 'checkout.order.persisted', status: 'succeeded', actorId: member._id, correlationId: input.requestId, details: { status: saved.status } });
      if (visitorId && sessionId &&
          /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(visitorId) &&
          /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(sessionId)) {
        const session = await this.connection.db!.collection<StringIdDocument>('web_sessions').findOne({
          _id: sessionId, visitorId, memberId: member._id.toString(), actorType: 'member',
        });
        if (session) {
          const occurredAt = new Date();
          await this.connection.db!.collection<StringIdDocument>('activity_events').insertOne({
            _id: randomUUID(), eventId: randomUUID(), schemaVersion: 1, eventName: 'order_created',
            visitorId, sessionId, memberId: member._id.toString(),
            occurredAt, receivedAt: occurredAt, createdAt: occurredAt,
            properties: { orderId: id, cartType: fromCart ? 'regular' : 'direct', itemCount: items.length },
          }).catch(() => undefined);
        }
      }
      if (fromCart) {
        await this.cart.clear(member._id, input.cartRevision);
        await this.orderPersistence.recordWorkflowLog({ orderId: id, stage: 'checkout.cart.cleared', status: 'succeeded', actorId: member._id, correlationId: input.requestId });
      }
      return saved;
    } catch (error: any) {
      await this.orderPersistence.recordWorkflowLog({
        orderId: workflowOrderId, stage: 'checkout.failed', status: 'failed',
        actorId: member._id, correlationId: input.requestId,
        error: String(error?.message ?? error),
      }).catch(() => undefined);
      throw error;
    }
  }
}
