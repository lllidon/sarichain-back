import { Connection, Types } from 'mongoose';

// Customer-facing merchandise prices must match the seller's offer exactly.
 // Currency conversion for business-accounting offers happens before this helper.
export function customerFacingPrice(producerPrice: number) {
  return producerPrice;
}

export interface ProducerPriceRange { min: number; max: number }
type PriceRangeSource = { price?: { min?: number | string; max?: number | string } | null } | null | undefined;

export const DEFAULT_PRODUCER_PRICE_RANGE: Readonly<ProducerPriceRange> = Object.freeze({ min: 0, max: 2 });

function numericPriceBound(value: number | string | undefined) {
  if (typeof value === 'number') return value;
  if (typeof value === 'string' && value.trim()) return Number(value.trim());
  return NaN;
}

export function configuredProducerPriceRange(product: PriceRangeSource, master?: PriceRangeSource): ProducerPriceRange {
  for (const range of [product?.price, master?.price]) {
    if (!range) continue;
    const min = numericPriceBound(range.min);
    const max = numericPriceBound(range.max);
    if (Number.isFinite(min) && Number.isFinite(max) && min >= 0 && max >= min) return { min, max };
  }
  return { ...DEFAULT_PRODUCER_PRICE_RANGE };
}

interface OfferEntry {
  memberId: Types.ObjectId;
  offer: {
    productId: Types.ObjectId;
    businessId?: string;
    price: number;
    stock: number;
    reservedStock?: number;
    unit: string;
    harvestDate?: string;
    locationId?: Types.ObjectId;
    businessProductId?: string;
    isActive?: boolean;
    source?: string;
    sourcePriceMinor?: number;
    sourceCurrencyCode?: string;
    pickupLocation?: {
      id?: string; title?: string; details?: string; address?: string; city?: string; province?: string;
      latitude?: number; longitude?: number;
    } | null;
  };
}

interface Producer {
  fullName: string;
  organization?: string;
  city?: string;
  province?: string;
  producerType?: string;
  isActive?: boolean;
  sellerReview?: { status?: string };
}

export async function producerOffers(db: NonNullable<Connection['db']>, productIds: string[]) {
  if (!productIds.length) return new Map<string, PublicOffer[]>();
  const rows = await db.collection<OfferEntry>('web_workspace_entries').find({
    section: 'products',
    'offer.isActive': { $ne: false },
    'offer.productId': { $in: productIds.map(id => new Types.ObjectId(id)) },
  }, { projection: { memberId: 1, offer: 1 } }).sort({ createdAt: -1, _id: -1 }).toArray();
  if (!rows.length) return new Map<string, PublicOffer[]>();

  const hasRialAccountingOffers = rows.some(row =>
    row.offer.source === 'business_accounting' &&
    row.offer.sourceCurrencyCode === 'IRR' &&
    Number.isSafeInteger(Number(row.offer.sourcePriceMinor)) &&
    Number(row.offer.sourcePriceMinor) > 0,
  );
  const activeRate = hasRialAccountingOffers
    ? await db.collection<{ rateTomanPerKarsha?: number }>('financial_rate_versions').findOne(
        { status: 'active' },
        { sort: { effectiveFrom: -1 }, projection: { rateTomanPerKarsha: 1 } },
      )
    : null;
  const rateTomanPerKarsha = Number(activeRate?.rateTomanPerKarsha);
  const locationIds = rows.flatMap(row => row.offer.locationId ? [row.offer.locationId] : []);
  const sellerIds = [...new Map(rows.map(row => [String(row.memberId), row.memberId])).values()];
  const unassignedSellerIds = [...new Map(rows
    .filter(row => !row.offer.locationId && !row.offer.businessId && !row.offer.source)
    .map(row => [String(row.memberId), row.memberId])).values()];
  const [locationRows, unassignedOrchards] = await Promise.all([
    locationIds.length ? db.collection('web_workspace_entries').find({
      _id: { $in: locationIds }, section: 'orchards', memberId: { $in: sellerIds },
    }, { projection: { memberId: 1, title: 1, details: 1, 'location.city': 1, 'location.province': 1, 'location.latitude': 1, 'location.longitude': 1 } }).toArray() : [],
    unassignedSellerIds.length ? db.collection('web_workspace_entries').find({
      section: 'orchards', memberId: { $in: unassignedSellerIds },
    }, { projection: { memberId: 1, title: 1, details: 1, 'location.city': 1, 'location.province': 1, 'location.latitude': 1, 'location.longitude': 1 } }).toArray() : [],
  ]);
  const locations = new Map(locationRows.map(location => [String(location._id), location]));
  const validProducerOrchards = new Map<string, any[]>();
  for (const orchard of unassignedOrchards) {
    const latitude = orchard.location?.latitude;
    const longitude = orchard.location?.longitude;
    const valid = latitude !== null && latitude !== undefined && longitude !== null && longitude !== undefined &&
      Number.isFinite(Number(latitude)) && Math.abs(Number(latitude)) <= 90 &&
      Number.isFinite(Number(longitude)) && Math.abs(Number(longitude)) <= 180;
    if (!valid) continue;
    const sellerId = String(orchard.memberId);
    const candidates = validProducerOrchards.get(sellerId) ?? [];
    candidates.push(orchard);
    validProducerOrchards.set(sellerId, candidates);
  }
  const singleProducerOrchards = new Map(
    [...validProducerOrchards.entries()].filter(([, candidates]) => candidates.length === 1)
      .map(([sellerId, candidates]) => [sellerId, candidates[0]]),
  );

  const businessIds = [...new Set(rows.flatMap(row => {
    const id = String(row.offer.businessId ?? '');
    return /^[a-f\d]{24}$/i.test(id) ? [id] : [];
  }))].map(id => new Types.ObjectId(id));
  const businessRows = businessIds.length ? await db.collection<{ _id: Types.ObjectId; name?: string; status?: string }>('business_tenants').find({
    _id: { $in: businessIds }, status: 'active',
  }, { projection: { name: 1 } }).toArray() : [];
  const businesses = new Map(businessRows.map(business => [String(business._id), String(business.name ?? '')]));

  const members = await db.collection<Producer>('members').find({
    _id: { $in: rows.map(row => row.memberId) },
    isActive: { $ne: false },
    producerType: { $type: 'string', $ne: '' },
    'sellerReview.status': 'approved',
  }, { projection: { fullName: 1, organization: 1, city: 1, province: 1 } }).toArray();
  const producers = new Map(members.map(member => [String(member._id), member]));
  const grouped = new Map<string, PublicOffer[]>();
  const seen = new Set<string>();
  for (const row of rows) {
    const productId = String(row.offer.productId);
    const businessId = String(row.offer.businessId ?? '');
    if (businessId && !businesses.has(businessId) && businessId !== String(row.memberId)) continue;
    const key = productId + ':' + row.memberId + ':' + businessId;
    const producer = producers.get(String(row.memberId));
    if (!producer || seen.has(key)) continue;
    seen.add(key);
    const offers = grouped.get(productId) ?? [];
    const isRialAccountingOffer = row.offer.source === 'business_accounting' &&
      row.offer.sourceCurrencyCode === 'IRR' &&
      Number.isSafeInteger(Number(row.offer.sourcePriceMinor)) &&
      Number(row.offer.sourcePriceMinor) > 0;
    const liveKarshaPrice = isRialAccountingOffer && Number.isFinite(rateTomanPerKarsha) && rateTomanPerKarsha > 0
      ? (Number(row.offer.sourcePriceMinor) / 10) / rateTomanPerKarsha
      : row.offer.price;
    const storedPickup = row.offer.pickupLocation;
    const legacyLocation = row.offer.locationId ? locations.get(String(row.offer.locationId)) : undefined;
    const storedPickupValid = Boolean(storedPickup &&
      storedPickup.latitude !== null && storedPickup.latitude !== undefined &&
      storedPickup.longitude !== null && storedPickup.longitude !== undefined &&
      Number.isFinite(Number(storedPickup.latitude)) && Math.abs(Number(storedPickup.latitude)) <= 90 &&
      Number.isFinite(Number(storedPickup.longitude)) && Math.abs(Number(storedPickup.longitude)) <= 180);
    const legacyOwnedBySeller = Boolean(legacyLocation && String(legacyLocation.memberId) === String(row.memberId));
    const legacyPickup = legacyLocation?.location;
    const legacyPickupValid = Boolean(legacyOwnedBySeller && legacyPickup &&
      legacyPickup.latitude !== null && legacyPickup.latitude !== undefined &&
      legacyPickup.longitude !== null && legacyPickup.longitude !== undefined &&
      Number.isFinite(Number(legacyPickup.latitude)) && Math.abs(Number(legacyPickup.latitude)) <= 90 &&
      Number.isFinite(Number(legacyPickup.longitude)) && Math.abs(Number(legacyPickup.longitude)) <= 180);
    const producerOrchard = !row.offer.locationId && !businessId && !row.offer.source
      ? singleProducerOrchards.get(String(row.memberId))
      : undefined;
    const producerOrchardValid = Boolean(producerOrchard);
    const producerOrchardCount = !row.offer.locationId && !businessId && !row.offer.source
      ? (validProducerOrchards.get(String(row.memberId))?.length ?? 0)
      : 0;
    const pickupLocation = storedPickupValid
      ? {
          id: String(storedPickup!.id ?? row.offer.businessProductId ?? row._id),
          title: storedPickup!.title || businesses.get(businessId) || producer.organization || producer.fullName,
          ...(storedPickup!.details || storedPickup!.address
            ? { details: storedPickup!.details || storedPickup!.address } : {}),
          latitude: Number(storedPickup!.latitude),
          longitude: Number(storedPickup!.longitude),
          city: storedPickup!.city || producer.city,
          province: storedPickup!.province || producer.province,
        }
      : legacyPickupValid ? {
          id: String(legacyLocation!._id),
          title: legacyLocation!.title,
          details: legacyLocation!.details,
          latitude: Number(legacyLocation!.location.latitude),
          longitude: Number(legacyLocation!.location.longitude),
          city: legacyLocation!.location?.city || producer.city,
          province: legacyLocation!.location?.province || producer.province,
        }
      : producerOrchardValid ? {
          id: String(producerOrchard._id),
          title: producerOrchard.title,
          ...(producerOrchard.details && { details: producerOrchard.details }),
          latitude: Number(producerOrchard.location.latitude),
          longitude: Number(producerOrchard.location.longitude),
          city: producerOrchard.location?.city || producer.city,
          province: producerOrchard.location?.province || producer.province,
        } : undefined;
    const pickupLocationDiagnostics: PublicOffer['pickupLocationDiagnostics'] = {
      resolvedSource: storedPickupValid ? 'business_warehouse'
        : legacyPickupValid ? 'legacy_orchard'
          : producerOrchardValid ? 'producer_single_orchard' : 'none',
      resolvedValid: storedPickupValid || legacyPickupValid || producerOrchardValid,
      stored: storedPickup ? {
        id: storedPickup.id ?? null,
        title: storedPickup.title ?? null,
        address: storedPickup.address ?? null,
        city: storedPickup.city ?? null,
        province: storedPickup.province ?? null,
        latitude: storedPickup.latitude ?? null,
        longitude: storedPickup.longitude ?? null,
        valid: storedPickupValid,
      } : null,
      legacy: row.offer.locationId ? {
        id: String(row.offer.locationId),
        found: legacyOwnedBySeller,
        title: legacyLocation?.title ?? null,
        latitude: legacyLocation?.location?.latitude ?? null,
        longitude: legacyLocation?.location?.longitude ?? null,
        valid: legacyPickupValid,
      } : null,
      producerLocations: !row.offer.locationId && !businessId && !row.offer.source
        ? { validCount: producerOrchardCount, fallbackApplied: producerOrchardValid }
        : null,
    };
    offers.push({
      id: String(row._id), sellerId: String(row.memberId),
      name: businesses.get(businessId) || producer.organization || producer.fullName, city: producer.city,
      ...(businessId && { businessId }),
      ...(businesses.get(businessId) && { businessName: businesses.get(businessId) }),
      ...(row.offer.businessProductId && { businessProductId: String(row.offer.businessProductId) }),
      ...(row.offer.source && { source: row.offer.source }),
      ...(Number.isSafeInteger(Number(row.offer.sourcePriceMinor)) && { sourcePriceMinor: Number(row.offer.sourcePriceMinor) }),
      ...(row.offer.sourceCurrencyCode && { sourceCurrencyCode: String(row.offer.sourceCurrencyCode).toUpperCase() }),
      ...(isRialAccountingOffer && Number.isFinite(rateTomanPerKarsha) && rateTomanPerKarsha > 0 && { exchangeRateTomanPerKarsha: rateTomanPerKarsha }),
      price: liveKarshaPrice, stock: Math.max(0, row.offer.stock - (row.offer.reservedStock ?? 0)),
      totalStock: row.offer.stock, reservedStock: row.offer.reservedStock ?? 0,
      unit: row.offer.unit, harvestDate: row.offer.harvestDate,
      pickupLocationDiagnostics,
      ...(pickupLocation && { pickupLocation }),
    });
    grouped.set(productId, offers);
  }
  for (const offers of grouped.values()) offers.sort((a, b) => a.price - b.price || a.id.localeCompare(b.id));
  return grouped;
}

interface PublicOffer {
  id: string;
  sellerId: string;
  name: string;
  city?: string;
  businessId?: string;
  businessName?: string;
  businessProductId?: string;
  source?: string;
  sourcePriceMinor?: number;
  sourceCurrencyCode?: string;
  exchangeRateTomanPerKarsha?: number;
  price: number;
  stock: number;
  totalStock: number;
  reservedStock: number;
  unit: string;
  harvestDate?: string;
  pickupLocationDiagnostics: {
    resolvedSource: 'business_warehouse' | 'legacy_orchard' | 'producer_single_orchard' | 'none';
    resolvedValid: boolean;
    stored: {
      id: string | null;
      title: string | null;
      address: string | null;
      city: string | null;
      province: string | null;
      latitude: unknown;
      longitude: unknown;
      valid: boolean;
    } | null;
    legacy: {
      id: string;
      found: boolean;
      title: string | null;
      latitude: unknown;
      longitude: unknown;
      valid: boolean;
    } | null;
    producerLocations: { validCount: number; fallbackApplied: boolean } | null;
  };
  pickupLocation?: { id: string; title?: string; details?: string; latitude?: number; longitude?: number; city?: string; province?: string };
}
