import { BadRequestException } from '@nestjs/common';
import { Types } from 'mongoose';
import { producerOffers } from '../catalog/producer-offers';
import { defaultTransportZoneTariffs, quoteTransportOrder, TransportStopDto, TransportZoneTariffRecord } from './transport-orders';
import { dateFormatter, deliveryMethods, deliverySlots, policies } from './web-delivery.constants';
import { BasketDeliveryQuote, BasketShippingLine, DeliveryPoint, LegacyDeliveryOption } from './web-delivery.types';
import { dayAt, roundKar, stop } from './web-delivery-calculations';

function missingPickupLocationException(
  message: string,
  product: any,
  line: BasketShippingLine,
  baseQuantity: number,
  offer: any,
) {
  const diagnostics = offer.pickupLocationDiagnostics ?? null;
  const stored = diagnostics?.stored ?? null;
  const legacy = diagnostics?.legacy ?? null;
  const location = offer.pickupLocation ?? null;
  let reason = 'PICKUP_COORDINATES_INVALID';
  if (!location || diagnostics?.resolvedSource === 'none') {
    if (stored && !stored.valid) reason = 'BUSINESS_WAREHOUSE_COORDINATES_INVALID';
    else if (legacy && !legacy.found) reason = 'LEGACY_PICKUP_LOCATION_NOT_FOUND';
    else if (Number(diagnostics?.producerLocations?.validCount ?? 0) > 1) reason = 'PICKUP_LOCATION_AMBIGUOUS';
    else reason = 'PICKUP_LOCATION_NOT_CONFIGURED';
  } else if (diagnostics?.resolvedSource === 'legacy_orchard' && !diagnostics?.resolvedValid) {
    reason = 'LEGACY_PICKUP_COORDINATES_INVALID';
  }
  const reasonMessage: Record<string, string> = {
    BUSINESS_WAREHOUSE_COORDINATES_INVALID: 'مختصات ذخیره‌شده انبار کسب‌وکار وجود دارد، اما معتبر نیست.',
    LEGACY_PICKUP_LOCATION_NOT_FOUND: 'شناسه موقعیت قدیمی عرضه ثبت شده، اما رکورد آن در محل‌های تولیدکننده پیدا نشد.',
    PICKUP_LOCATION_NOT_CONFIGURED: 'برای این عرضه موقعیت بارگیری ثبت نشده و محل یکتایی هم برای تولیدکننده پیدا نشد.',
    PICKUP_LOCATION_AMBIGUOUS: 'چند موقعیت معتبر برای تولیدکننده ثبت شده است؛ محل بارگیری این عرضه را در بخش محصولات من مشخص کنید.',
    LEGACY_PICKUP_COORDINATES_INVALID: 'رکورد موقعیت قدیمی پیدا شده، اما مختصات آن معتبر نیست.',
    PICKUP_COORDINATES_INVALID: 'موقعیت نهایی بارگیری وجود دارد، اما مختصات آن معتبر نیست.',
  };

  return new BadRequestException({
    message,
    error: 'Bad Request',
    statusCode: 400,
    code: 'DELIVERY_PICKUP_LOCATION_MISSING',
    endpoint: 'POST /web/delivery-options',
    details: {
      product: {
        id: String(product?._id ?? line.productId),
        name: product?.name ?? null,
        kind: product?.kind ?? null,
      },
      cartLine: {
        productId: line.productId,
        quantity: line.quantity,
        unitId: line.unitId ?? 'unit',
        baseQuantity,
      },
      offerSelection: {
        strategy: line.offerId ? 'explicit_offer_id' : 'first_offer_with_sufficient_stock',
        requestedOfferId: line.offerId ?? null,
      },
      offer: {
        id: offer.id ?? null,
        sellerId: offer.sellerId ?? null,
        sellerName: offer.name ?? null,
        businessId: offer.businessId ?? null,
        businessName: offer.businessName ?? null,
        businessProductId: offer.businessProductId ?? null,
        source: offer.source ?? null,
        unit: offer.unit ?? null,
        availableStock: offer.stock ?? null,
        totalStock: offer.totalStock ?? null,
        reservedStock: offer.reservedStock ?? null,
      },
      pickupLocation: {
        reason,
        reasonMessage: reasonMessage[reason] ?? 'موقعیت بارگیری معتبر نیست.',
        resolved: location ? {
          id: location.id ?? null,
          title: location.title ?? null,
          latitude: location.latitude ?? null,
          longitude: location.longitude ?? null,
          city: location.city ?? null,
          province: location.province ?? null,
        } : null,
        diagnostics,
      },
    },
  });
}

export function selfPickupDeliveryOption(now = new Date(), pickupLocations: Array<{ label: string; details?: string; latitude: number; longitude: number }> = []): BasketDeliveryQuote {
  const today = dateFormatter.format(now);
  const start = new Date(today + 'T12:00:00Z');
  const windows = Array.from({ length: 7 }, (_, index) => {
    const pickupDate = dayAt(start, index);
    return { dispatchDate: pickupDate, deliveryDate: pickupDate, slots: [...deliverySlots] };
  });
  return {
    id: 'pickup_at_farm', label: 'دریافت از درب باغ / محل تولیدکننده', fee: 0, windows,
    routeMode: 'self_pickup', distanceKm: 0, routingPending: false,
    refrigerated: false, fragile: false,
    breakdown: { transportKar: 0, coldChainKar: 0, handlingKar: 0 },
    routeLabel: 'دریافت حضوری از محل تولیدکنندگان', defaultsApplied: [], pickupLocations,
  };
}

export async function quoteBasketDelivery(
  db: import('mongodb').Db,
  lines: BasketShippingLine[],
  destination?: DeliveryPoint,
  now = new Date(),
): Promise<BasketDeliveryQuote[]> {
  if (!lines.length || lines.length > 50) throw new BadRequestException('اقلام سبد برای محاسبه حمل معتبر نیستند.');
  if (lines.some(line => !Number.isSafeInteger(line.quantity) || line.quantity < 1)) {
    throw new BadRequestException('تعداد اقلام برای محاسبه حمل معتبر نیست.');
  }
  if (destination && (!Number.isFinite(destination.latitude) || Math.abs(destination.latitude) > 90 ||
      !Number.isFinite(destination.longitude) || Math.abs(destination.longitude) > 180)) {
    throw new BadRequestException('موقعیت مقصد برای محاسبه هزینه حمل معتبر نیست.');
  }

  const ids = [...new Set(lines.map(line => line.productId.toLowerCase()))];
  const [products, offers, storedTariffs] = await Promise.all([
    db.collection('products').find({ _id: { $in: ids.map(id => new Types.ObjectId(id)) }, isActive: true },
      { projection: { name: 1, kind: 1, masterId: 1, saleUnits: 1, physical: 1 } }).toArray(),
    producerOffers(db, ids),
    db.collection<TransportZoneTariffRecord>('transport_zone_tariffs').findOne({ _id: 'default' }),
  ]);
  const tariffs = { ...defaultTransportZoneTariffs, ...(storedTariffs ?? {}) };
  const productMap = new Map(products.map(product => [String(product._id), product]));
  const parentIds = products.flatMap(product => product.kind === 'variant' && product.masterId ? [product.masterId] : []);
  const parents = parentIds.length ? await db.collection('products').find({
    _id: { $in: parentIds }, kind: 'master', isActive: true,
  }, { projection: { name: 1, saleUnits: 1, physical: 1 } }).toArray() : [];
  const parentMap = new Map(parents.map(product => [String(product._id), product]));

  if (!destination) {
    const pickupLocations = new Map<string, { label: string; details?: string; latitude: number; longitude: number }>();
    const offerQuantities = new Map<string, number>();
    for (const line of lines) {
      const product = productMap.get(line.productId.toLowerCase());
      const parent = product?.kind === 'variant' && product.masterId ? parentMap.get(String(product.masterId)) : undefined;
      if (!product || (product.kind === 'variant' && !parent)) {
        throw new BadRequestException('یکی از محصولات سبد برای دریافت از محل تولیدکننده در دسترس نیست.');
      }
      const units = (product.saleUnits?.length ? product.saleUnits : parent?.saleUnits) ?? [];
      const unit = line.unitId && line.unitId !== 'unit' ? units.find((item: { code: string; quantity: number }) => item.code === line.unitId) : undefined;
      if (line.unitId && line.unitId !== 'unit' && !unit) throw new BadRequestException('واحد فروش یکی از محصولات معتبر نیست.');
      const baseQuantity = line.quantity * (unit?.quantity ?? 1);
      const available = offers.get(line.productId.toLowerCase()) ?? [];
      const offerId = line.offerId?.toLowerCase();
      const offer = offerId ? available.find(item => item.id === offerId)
        : available.find(item => item.stock >= baseQuantity);
      if (!offer || (offerQuantities.get(offer.id) ?? 0) + baseQuantity > offer.stock) {
        throw new BadRequestException('موجودی عرضه برای دریافت مستقیم کافی نیست.');
      }
      offerQuantities.set(offer.id, (offerQuantities.get(offer.id) ?? 0) + baseQuantity);
      if (!offer.pickupLocation || !Number.isFinite(offer.pickupLocation.latitude) ||
          !Number.isFinite(offer.pickupLocation.longitude)) {
        throw missingPickupLocationException(
          'برای دریافت مستقیم، موقعیت بارگیری یکی از تولیدکنندگان ثبت نشده است.',
          product, line, baseQuantity, offer,
        );
      }
      const location = offer.pickupLocation;
      const key = String(location.id ?? [location.latitude, location.longitude].join(':'));
      pickupLocations.set(key, { label: [location.title ?? offer.name ?? 'محل تولیدکننده', location.city ?? offer.city, location.province].filter(Boolean).join(' · '),
        ...(location.details && { details: String(location.details) }),
        latitude: Number(location.latitude), longitude: Number(location.longitude) });
    }
    return [selfPickupDeliveryOption(now, [...pickupLocations.values()])];
  }

  type PickupGroup = { point: DeliveryPoint; label: string; details?: string; weightKg: number; volumeM3: number; refrigerated: boolean; fragile: boolean; temperatureBand: string };
  const groups = new Map<string, PickupGroup>();
  let refrigerated = false;
  let fragile = false;
  let totalWeightKg = 0;
  let totalVolumeM3 = 0;
  let coldWeightKg = 0;
  const defaultsApplied: BasketDeliveryQuote['defaultsApplied'] = [];
  const offerQuantities = new Map<string, number>();

  for (const line of lines) {
    const product = productMap.get(line.productId.toLowerCase());
    const parent = product?.kind === 'variant' && product.masterId ? parentMap.get(String(product.masterId)) : undefined;
    if (!product || (product.kind === 'variant' && !parent)) {
      throw new BadRequestException('یکی از محصولات سبد برای محاسبه حمل در دسترس نیست.');
    }
    const physical = {
      ...(parent?.physical ?? {}), ...(product.physical ?? {}),
      requiresRefrigeration: Boolean(parent?.physical?.requiresRefrigeration || product.physical?.requiresRefrigeration),
      fragile: Boolean(parent?.physical?.fragile || product.physical?.fragile),
    };
    const units = (product.saleUnits?.length ? product.saleUnits : parent?.saleUnits) ?? [];
    const unit = line.unitId && line.unitId !== 'unit' ? units.find((item: { code: string; quantity: number }) => item.code === line.unitId) : undefined;
    if (line.unitId && line.unitId !== 'unit' && !unit) throw new BadRequestException('واحد فروش یکی از محصولات معتبر نیست.');
    const baseQuantity = line.quantity * (unit?.quantity ?? 1);
    if (!Number.isSafeInteger(baseQuantity)) throw new BadRequestException('تعداد واحدهای قابل حمل بیش از حد مجاز است.');
    const sellerOffers = offers.get(line.productId.toLowerCase()) ?? [];
    const offerId = line.offerId?.toLowerCase();
    const offer = offerId ? sellerOffers.find(item => item.id === offerId) : sellerOffers.find(item => item.stock >= baseQuantity);
    if (!offer) throw new BadRequestException('عرضهٔ انتخاب‌شده در دسترس نیست.');
    const offeredQuantity = (offerQuantities.get(offer.id) ?? 0) + baseQuantity;
    if (offeredQuantity > offer.stock) throw new BadRequestException('موجودی عرضه برای تعداد درخواستی کافی نیست.');
    offerQuantities.set(offer.id, offeredQuantity);
    if (!offer.pickupLocation || !Number.isFinite(offer.pickupLocation.latitude) || !Number.isFinite(offer.pickupLocation.longitude)) {
      throw missingPickupLocationException(
        'برای یکی از عرضه‌کنندگان، موقعیت بارگیری روی نقشه ثبت نشده است.',
        product, line, baseQuantity, offer,
      );
    }
    const dimensions = physical?.shippingDimensions;
    const unitVolume = dimensions
      ? dimensions.lengthMm * dimensions.widthMm * dimensions.heightMm / 1_000_000_000
      : undefined;
    const defaultWeight = typeof physical?.shippingWeightG !== 'number';
    const unitWeight = defaultWeight ? 1 : physical.shippingWeightG! / 1000;
    const configuredDensity = physical?.standardDensityKgM3 ?? tariffs.densityKgPerM3;
    const density = Number.isFinite(configuredDensity) && configuredDensity > 0 ? configuredDensity : 250;
    const defaultVolume = unitVolume === undefined;
    const resolvedUnitVolume = unitVolume ?? unitWeight / density;
    const volumeM3 = resolvedUnitVolume * baseQuantity;
    const weightKg = unitWeight * baseQuantity;
    if (defaultWeight || defaultVolume) {
      defaultsApplied.push({
        productId: line.productId, productName: product.name || 'محصول',
        unitWeightKg: unitWeight, unitVolumeLiters: resolvedUnitVolume * 1000,
        defaultWeight, defaultVolume, densityKgM3: density,
      });
    }
    if (!Number.isFinite(volumeM3) || volumeM3 <= 0 || !Number.isFinite(weightKg) || weightKg <= 0) {
      throw new BadRequestException('مشخصات وزن و حجم یکی از محصولات برای حمل معتبر نیست.');
    }
    const cold = Boolean(physical?.requiresRefrigeration);
    const isFragile = Boolean(physical?.fragile);
    refrigerated ||= cold;
    fragile ||= isFragile;
    if (cold) coldWeightKg += Math.max(weightKg, volumeM3 * tariffs.densityKgPerM3);
    totalWeightKg += weightKg;
    totalVolumeM3 += volumeM3;

    const location = offer.pickupLocation;
    const temperatureBand = cold ? `cold:${physical?.temperatureMinC ?? '*'}:${physical?.temperatureMaxC ?? '*'}` : 'ambient';
    const key = location.id + ':' + temperatureBand;
    const current = groups.get(key) ?? {
      point: { latitude: location.latitude!, longitude: location.longitude! },
      label: [location.title || offer.name, location.city ?? offer.city, location.province].filter(Boolean).join(' · '),
      ...(location.details && { details: String(location.details) }), weightKg: 0, volumeM3: 0, refrigerated: false, fragile: false, temperatureBand,
    };
    current.weightKg += weightKg;
    current.volumeM3 += volumeM3;
    current.refrigerated ||= cold;
    current.fragile ||= isFragile;
    groups.set(key, current);
  }

  if (totalWeightKg > 100000 || totalVolumeM3 > 10000) {
    throw new BadRequestException('وزن یا حجم کل سفارش از ظرفیت قابل محاسبه موتور حمل بیشتر است.');
  }
  const pickups = [...groups.values()];
  const destinationStop = stop('dropoff', 'مقصد مشتری', destination);
  const temperatureBands = new Set(pickups.map(pickup => pickup.temperatureBand));
  const hubReady = pickups.length > 1 && tariffs.hubEnabled && Number.isFinite(tariffs.hubLatitude) &&
    Number.isFinite(tariffs.hubLongitude) && tariffs.hubMaxWeightKg > 0 && tariffs.hubMaxVolumeM3 > 0 &&
    totalWeightKg <= tariffs.hubMaxWeightKg && totalVolumeM3 <= tariffs.hubMaxVolumeM3 &&
    (!refrigerated || tariffs.hubSupportsRefrigeration) && (!fragile || tariffs.hubSupportsFragile) && temperatureBands.size === 1;
  const hub = hubReady ? { latitude: tariffs.hubLatitude!, longitude: tariffs.hubLongitude! } : null;
  const today = dateFormatter.format(now);
  const start = new Date(today + 'T12:00:00Z');
  const currentHour = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Tehran', hour: '2-digit', hourCycle: 'h23' }).format(now));
  const slotStartHour: Record<string, number> = { morning: 9, afternoon: 12, evening: 15 };

  const results = await Promise.all(policies.map(async policy => {
    const speedMultiplier = policy.speed === 'normal' ? tariffs.normalMultiplier
      : policy.speed === 'special' ? tariffs.specialMultiplier
      : policy.speed === 'express' ? tariffs.expressMultiplier : tariffs.urgentMultiplier;
    const extraPickupKar = Math.max(0, pickups.length - 1) * tariffs.stopWeight * speedMultiplier;
    const coldShipmentCount = pickups.filter(pickup => pickup.refrigerated).length;
    const directColdBase = refrigerated ? coldShipmentCount * tariffs.refrigeratedBaseKar : 0;
    let directTransport = 0;
    let directDistance = 0;
    let directRoutingPending = false;
    for (const pickup of pickups) {
      const quote = await quoteTransportOrder(
        [stop('pickup', pickup.label, pickup.point), destinationStop],
        pickup.weightKg, pickup.volumeM3, policy.speed, tariffs,
      );
      directTransport += quote.standardKar;
      directDistance += quote.distanceKm;
      directRoutingPending ||= quote.routingPending;
    }
    directTransport += extraPickupKar;

    let selectedTransport = directTransport;
    let selectedDistance = directDistance;
    let routingPending = directRoutingPending;
    let routeMode: 'direct' | 'hub' = 'direct';
    let handlingKar = 0;
    if (hub) {
      let hubTransport = 0;
      let hubDistance = 0;
      let hubRoutingPending = false;
      for (const pickup of pickups) {
        const quote = await quoteTransportOrder(
          [stop('pickup', pickup.label, pickup.point), stop('dropoff', 'مرکز تجمیع ساری‌چین', hub)],
          pickup.weightKg, pickup.volumeM3, policy.speed, tariffs,
        );
        hubTransport += quote.standardKar;
        hubDistance += quote.distanceKm;
        hubRoutingPending ||= quote.routingPending;
      }
      const finalLeg = await quoteTransportOrder(
        [stop('pickup', 'مرکز تجمیع ساری‌چین', hub), destinationStop],
        totalWeightKg, totalVolumeM3, policy.speed, tariffs,
      );
      hubTransport += finalLeg.standardKar + extraPickupKar;
      hubDistance += finalLeg.distanceKm;
      hubRoutingPending ||= finalLeg.routingPending;
      const hubHandling = tariffs.hubHandlingKar + totalWeightKg * tariffs.hubPerKgKar;
      const hubColdBase = refrigerated ? (coldShipmentCount + 1) * tariffs.refrigeratedBaseKar : 0;
      if (hubTransport + hubHandling + hubColdBase < directTransport + directColdBase) {
        selectedTransport = hubTransport;
        selectedDistance = hubDistance;
        routingPending = hubRoutingPending;
        routeMode = 'hub';
        handlingKar = hubHandling;
      }
    }

    const coldBaseCount = routeMode === 'hub' ? coldShipmentCount + 1 : coldShipmentCount;
    const coldChainKar = refrigerated ? coldBaseCount * tariffs.refrigeratedBaseKar + coldWeightKg * tariffs.refrigeratedPerKgKar : 0;
    const adjustedTransport = selectedTransport * (fragile ? tariffs.fragileMultiplier : 1);
    const fee = roundKar(adjustedTransport + coldChainKar + handlingKar);
    const windows = Array.from({ length: 7 }, (_, index) => {
      const dispatchDate = dayAt(start, index + policy.dispatchOffset);
      const slots = dispatchDate === today
        ? deliverySlots.filter(slot => slotStartHour[slot.id] > currentHour)
        : [...deliverySlots];
      return { dispatchDate, deliveryDate: dayAt(start, index + policy.dispatchOffset + policy.lead), slots };
    });
    return {
      id: policy.id, label: policy.label, fee, windows,
      routeMode, distanceKm: Math.round(selectedDistance * 10) / 10, routingPending,
      refrigerated, fragile,
      breakdown: { transportKar: roundKar(adjustedTransport), coldChainKar: roundKar(coldChainKar), handlingKar: roundKar(handlingKar) },
      routeLabel: routeMode === 'hub' ? 'تجمیع در مرکز ساری‌چین' : 'ارسال مستقیم از تولیدکنندگان', defaultsApplied,
    };
  }));
  return [...results, selfPickupDeliveryOption(now, [...groups.values()].map(group => ({
    label: group.label, ...(group.details && { details: group.details }), latitude: group.point.latitude, longitude: group.point.longitude,
  })))];
}


export function deliveryOptions(now = new Date()): LegacyDeliveryOption[] {
  const legacyPolicies = [
    { id: 'express', label: 'ارسال سریع', lead: 1, fee: 0.45, env: 'WEB_DELIVERY_EXPRESS_FEE' },
    { id: 'standard', label: 'ارسال عادی', lead: 2, fee: 0.3, env: 'WEB_DELIVERY_STANDARD_FEE' },
    { id: 'economy', label: 'ارسال اقتصادی', lead: 4, fee: 0.15, env: 'WEB_DELIVERY_ECONOMY_FEE' },
  ] as const;
  const today = dateFormatter.format(now);
  const start = new Date(today + 'T12:00:00Z');
  return legacyPolicies.map(policy => {
    const raw = process.env[policy.env]?.trim();
    const configured = raw ? Number(raw) : NaN;
    const fee = Number.isFinite(configured) && configured >= 0 && configured <= 1_000_000
      ? Math.round(configured * 1_000_000) / 1_000_000 : policy.fee;
    const windows = Array.from({ length: 7 }, (_, index) => ({
      dispatchDate: dayAt(start, index + 1),
      deliveryDate: dayAt(start, index + 1 + policy.lead),
      slots: [...deliverySlots],
    }));
    return { id: policy.id, label: policy.label, fee, windows, slots: deliverySlots };
  });
}

export function resolveDelivery(
  input: { method: string; dispatchDate: string; slot: string; destination?: DeliveryPoint },
  options: Array<BasketDeliveryQuote | LegacyDeliveryOption>,
) {
  const method = options.find(option => option.id === input.method);
  const slot = deliverySlots.find(option => option.id === input.slot);
  const window = method?.windows.find(option => option.dispatchDate === input.dispatchDate);
  const availableSlots = window?.slots ?? (method && 'slots' in method ? method.slots : deliverySlots);
  if (!method || !slot || !window || !availableSlots.some(option => option.id === input.slot) ||
      !Number.isFinite(method.fee) || method.fee < 0) {
    throw new BadRequestException('روش یا زمان ارسال معتبر نیست. گزینه‌های ارسال را دوباره بررسی کنید.');
  }
  return {
    ...input, date: window.deliveryDate, label: method.label, slotLabel: slot.label, fee: method.fee,
    ...('routeMode' in method ? {
      routeMode: method.routeMode, routeLabel: method.routeLabel, distanceKm: method.distanceKm,
      routingPending: method.routingPending, refrigerated: method.refrigerated, fragile: method.fragile,
      breakdown: method.breakdown, defaultsApplied: method.defaultsApplied,
    } : {}),
  };
}
