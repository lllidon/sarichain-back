import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { createHash } from 'node:crypto';
import { Connection, Model } from 'mongoose';
import { PriceRange, Product } from '../products/schemas/product.schema';
import { CartService } from '../cart/cart.service';
import { customerFacingPrice, producerOffers } from '../catalog/producer-offers';
import { quoteBasketDelivery, resolveDelivery } from './web-delivery';
import { OrderPersistenceService } from './order-persistence.service';
import { CategoryCommissionService } from './category-commission.service';
import { WebOrderDto } from './dto/web-order.dto';
import { CheckoutRequestContext, PreparedWebCheckout } from './web-order-checkout.types';

@Injectable()
export class WebOrderCheckoutPreparationService {
  constructor(
    private readonly cart: CartService,
    @InjectModel(Product.name) private readonly products: Model<Product>,
    private readonly orderPersistence: OrderPersistenceService,
    private readonly commissions: CategoryCommissionService,
    @InjectConnection() private readonly connection: Connection,
  ) {}

  createRequestContext(member: any, input: WebOrderDto): CheckoutRequestContext {
    const request = input.items.map(({ productId, quantity, unitId, offerId }) => ({
      productId: productId.toLowerCase(), quantity, ...(unitId && unitId !== 'unit' && { unitId }),
      ...(offerId && { offerId: offerId.toLowerCase() }),
    }));
    const savedAddress = input.delivery?.addressId
      ? member.deliveryAddresses?.find((address: any) => address.id === input.delivery!.addressId) : undefined;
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
    return { request, requestedDelivery, signature, fromCart, id };
  }

  async prepare(member: any, input: WebOrderDto, context: CheckoutRequestContext): Promise<PreparedWebCheckout> {
    const { id, request, requestedDelivery, signature, fromCart } = context;
    await this.orderPersistence.recordWorkflowLog({ orderId: id, stage: 'checkout.request.received', status: 'succeeded', actorId: member._id, correlationId: input.requestId, details: { itemCount: request.length, fromCart } });
    const existing = await this.orderPersistence.findExisting(id, signature, member._id);
    if (existing) {
      await this.orderPersistence.recordWorkflowLog({ orderId: id, stage: 'checkout.idempotency.replayed', status: 'succeeded', actorId: member._id, correlationId: input.requestId });
      return { ...context, existing };
    }

    const checkout = fromCart ? await this.cart.checkout(member._id, input.cartRevision!, request) : null;
    await this.orderPersistence.recordWorkflowLog({ orderId: id, stage: 'checkout.cart.validated', status: 'succeeded', actorId: member._id, correlationId: input.requestId, details: { cartRevision: input.cartRevision } });
    const records = await this.products.find({
      _id: { $in: request.map(item => item.productId) }, isActive: true,
    }).select('name saleUnit saleUnits maxOrderQuantity kind masterId categoryId').lean();
    const products = new Map(records.map(product => [String(product._id), product]));
    const offers = await producerOffers(this.products.db.db!, [...products.keys()]);
    const masterIds = records.flatMap(product => product.kind === 'variant' && product.masterId ? [product.masterId] : []);
    const parents = masterIds.length ? await this.products.find({ _id: { $in: masterIds }, kind: 'master', isActive: true })
      .select('name saleUnit saleUnits maxOrderQuantity categoryId').lean() : [];
    const masters = new Map(parents.map(product => [String(product._id), product]));
    const categoryIds = records.map(product => String(
      product.kind === 'variant' ? masters.get(String(product.masterId))?.categoryId ?? '' : product.categoryId ?? '',
    )).filter(Boolean);
    const commissionRates = await this.commissions.resolveRates(categoryIds);
    const quantities = new Map<string, number>();
    const familyQuantities = new Map<string, number>();
    const offerQuantities = new Map<string, number>();
    const lines = new Set<string>();
    const items = request.map(({ productId, quantity, unitId, offerId }) => {
      const product = products.get(productId);
      const parent = product?.kind === 'variant' ? masters.get(String(product.masterId)) : undefined;
      if (!product || (product.kind === 'variant' && !parent)) throw new BadRequestException('یکی از محصولات برای سفارش در دسترس نیست.');
      const categoryId = String(parent?.categoryId ?? product.categoryId ?? '');
      const commission = categoryId ? commissionRates.get(categoryId) : undefined;
      const saleUnits = product.saleUnits?.length ? product.saleUnits : parent?.saleUnits;
      const unit = unitId ? saleUnits?.find(option => option.code === unitId) : undefined;
      if (unitId && !unit) throw new BadRequestException('واحد فروش محصول در دسترس نیست.');
      const unitsPerPack = unit?.quantity ?? 1;
      const baseQuantity = quantity * unitsPerPack;
      const availableOffers = offers.get(productId) ?? [];
      const offer = offerId ? availableOffers.find(item => item.id === offerId) : availableOffers.find(item => item.stock >= 1);
      if (!offer) throw new BadRequestException('عرضهٔ فروشنده در دسترس نیست.');
      if (offer.source === 'business_accounting' && (
        !/^[a-f0-9]{24}$/i.test(String(offer.businessId ?? '')) ||
        !/^[a-f0-9]{24}$/i.test(String(offer.businessProductId ?? '')) ||
        offer.sourceCurrencyCode !== 'IRR' || !Number.isSafeInteger(Number(offer.sourcePriceMinor)) ||
        Number(offer.sourcePriceMinor) <= 0 || !Number.isFinite(Number(offer.exchangeRateTomanPerKarsha)) ||
        Number(offer.exchangeRateTomanPerKarsha) <= 0
      )) throw new BadRequestException('قیمت ریالی یا نرخ تبدیل ثبت‌شده برای عرضه کسب‌وکار معتبر نیست.');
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
        businessId: offer.businessId, businessProductId: offer.businessProductId,
        producerPriceMinor: offer.sourcePriceMinor, producerCurrencyCode: offer.sourceCurrencyCode,
        exchangeRateTomanPerKarsha: offer.exchangeRateTomanPerKarsha,
        commissionCategoryId: categoryId || undefined,
        commissionCategoryName: commission?.categoryName ?? undefined,
        commissionRateBps: commission?.rateBps ?? 0,
        commissionRatePercent: (commission?.rateBps ?? 0) / 100,
        commissionSourceCategoryId: commission?.sourceCategoryId ?? undefined,
        commissionSourceCategoryName: commission?.sourceCategoryName ?? undefined,
        commissionPolicyVersion: commission?.policyVersion ?? 0,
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
    return { ...context, items, delivery: delivery as unknown as Record<string, unknown>, subtotal, producerSubtotal, price, total: price.max };
  }
}
