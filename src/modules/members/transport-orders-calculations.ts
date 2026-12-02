import { TransportStopDto } from './transport-orders.dto';
import { speedDefinitions, transportUrgencies, zoneDefinitions } from './transport-orders.constants';
import { TransportZoneTariffRecord } from './transport-orders.types';

function normalize(value: string) {
  return value.trim().toLocaleLowerCase('fa-IR').replace(/^(?:استان|شهرستان|شهر)\\s+/, '').replace(/\\s+/g, ' ');
}
export function classifyTransportRoute(stops: TransportStopDto[]) {
  const provinces = new Set(stops.map(stop => normalize(stop.province)));
  const cities = new Set(stops.map(stop => normalize(stop.city)));
  if (provinces.size > 1) return 'interprovincial' as const;
  if (cities.size > 1) return 'intercity' as const;
  return 'intracity' as const;
}
function haversine(a: TransportStopDto, b: TransportStopDto) {
  const radians = (value: number) => value * Math.PI / 180;
  const dLat = radians(b.latitude - a.latitude), dLon = radians(b.longitude - a.longitude);
  const value = Math.sin(dLat / 2) ** 2 + Math.cos(radians(a.latitude)) * Math.cos(radians(b.latitude)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value));
}
function zoneForDistance(distanceKm: number) {
  return zoneDefinitions.find(zone => distanceKm >= zone.minKm && (zone.maxKm === null || distanceKm < zone.maxKm || (zone.id === 'zone-4' && distanceKm <= zone.maxKm))) ?? zoneDefinitions[5];
}
const routeCache = new Map<string, { promise: Promise<number | null>; expiresAt: number }>();

async function roadLegKm(a: TransportStopDto, b: TransportStopDto): Promise<number | null> {
  const key = [a.latitude, a.longitude, b.latitude, b.longitude].join(',');
  const cached = routeCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.promise;

  const base = process.env.ROUTING_SERVICE_URL?.replace(/\/$/, '') || 'https://router.project-osrm.org';
  const promise = (async () => {
    try {
      const response = await fetch(base + '/route/v1/driving/' + a.longitude + ',' + a.latitude + ';' + b.longitude + ',' + b.latitude + '?overview=false&alternatives=false&steps=false', { signal: AbortSignal.timeout(5000) });
      if (!response.ok) return null;
      const data = await response.json() as { routes?: Array<{ distance?: number }> };
      const meters = data.routes?.[0]?.distance;
      return typeof meters === 'number' && Number.isFinite(meters) && meters >= 0 ? meters / 1000 : null;
    } catch { return null; }
  })();
  const entry = { promise, expiresAt: Date.now() + 5000 };
  routeCache.set(key, entry);
  void promise.then(value => { entry.expiresAt = Date.now() + (value === null ? 10000 : 60000); });
  if (routeCache.size > 2000) routeCache.delete(routeCache.keys().next().value!);
  return promise;
}
export async function quoteTransportOrder(stops: TransportStopDto[], weightKg: number, volumeM3: number, urgency: string, tariffs: TransportZoneTariffRecord) {
  const directDistanceKm = stops.slice(1).reduce((sum, stop, index) => sum + haversine(stops[index], stop), 0);
  const legs = await Promise.all(stops.slice(1).map((stop, index) => roadLegKm(stops[index], stop)));
  const hasRoadDistance = legs.every(value => value !== null);
  const roadDistanceKm = hasRoadDistance ? (legs as number[]).reduce((sum, value) => sum + value, 0) : null;
  const billableWeightKg = Math.max(weightKg, volumeM3 * tariffs.densityKgPerM3);
  const distanceKm = roadDistanceKm ?? directDistanceKm;
  const zone = zoneForDistance(distanceKm);
  const speed = speedDefinitions.some(item => item.id === urgency) ? urgency as typeof transportUrgencies[number] : 'normal';
  const speedMultiplier = ({
    normal: tariffs.normalMultiplier, special: tariffs.specialMultiplier,
    express: tariffs.expressMultiplier, urgent: tariffs.urgentMultiplier,
  })[speed];
  const stopCount = Math.max(0, stops.length - 2);
  const raw = tariffs.baseKar + distanceKm * tariffs.distanceWeight +
    billableWeightKg * tariffs.billableWeightWeight + stopCount * tariffs.stopWeight;
  const standardKar = Math.max(tariffs.minimumKar, Math.round(raw * speedMultiplier * 10000) / 10000);
  return {
    category: classifyTransportRoute(stops), zoneId: zone.id, speed, distanceKm: Math.round(distanceKm * 10) / 10,
    directDistanceKm: Math.round(directDistanceKm * 10) / 10, roadDistanceKm: roadDistanceKm === null ? null : Math.round(roadDistanceKm * 10) / 10,
    distanceSource: hasRoadDistance ? 'road' as const : 'direct_estimate' as const,
    billableWeightKg: Math.round(billableWeightKg * 100) / 100, standardKar,
    specialKar: Math.round(standardKar * 1.5 * 10000) / 10000, currency: 'KAR' as const,
    routingPending: !hasRoadDistance,
  };
}
export async function findEligibleTransportCarriers(db: import('mongodb').Db, weightKg: number, volumeM3: number, stops: TransportStopDto[], densityKgPerM3 = 250) {
  const members = await db.collection('members').find({
    serviceTypes: 'driver', 'driverReview.status': 'approved', isActive: { $ne: false },
  }, { projection: { fullName: 1, phone: 1, organization: 1, city: 1, province: 1, serviceArea: 1 } }).toArray();
  if (!members.length) return [];
  const vehicles = await db.collection('member_vehicles').find({
    memberId: { $in: members.map(member => member._id) }, capacityKg: { $gte: Math.max(weightKg, volumeM3 * densityKgPerM3) },
    $or: [{ capacityM3: { $gte: volumeM3 } }, { capacityM3: { $exists: false } }],
  }, { projection: { memberId: 1, type: 1, model: 1, capacityKg: 1, capacityM3: 1, plate: 1 } }).toArray();
  const routeText = normalize(stops.map(stop => stop.city + ' ' + stop.province).join(' '));
  const memberMap = new Map(members.map(member => [String(member._id), member]));
  const candidates = new Map<string, { memberId: string; fullName: string; phone?: string; city?: string; vehicleType: string; model: string; capacityKg: number; capacityM3?: number }>();
  for (const vehicle of vehicles) {
    const member = memberMap.get(String(vehicle.memberId));
    if (!member) continue;
    const area = typeof member.serviceArea === 'string' ? normalize(member.serviceArea) : '';
    const areaTokens = area.split(/[،,؛;\\s]+/).filter(part => part.length > 2 && !['استان', 'شهرستان', 'شهر'].includes(part));
    const nationwide = /کل کشور|سراسری|ایران|همه|تمام/.test(area);
    if (area && !nationwide && !routeText.includes(area) && areaTokens.length && !areaTokens.some(part => routeText.includes(part))) continue;
    const memberId = String(member._id);
    const candidate = { memberId, fullName: member.fullName || member.organization || 'همکار حمل', phone: member.phone, city: member.city,
      vehicleType: vehicle.type, model: vehicle.model, capacityKg: vehicle.capacityKg, ...(vehicle.capacityM3 != null && { capacityM3: vehicle.capacityM3 }) };
    const previous = candidates.get(memberId);
    if (!previous || candidate.capacityKg < previous.capacityKg) candidates.set(memberId, candidate);
  }
  return [...candidates.values()];
}
