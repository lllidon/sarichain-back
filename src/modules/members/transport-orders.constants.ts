import { TransportZoneTariffRecord } from './transport-orders.types';

export const transportUrgencies = ['normal', 'special', 'express', 'urgent'] as const;
export const transportCategories = ['intracity', 'intercity', 'interprovincial'] as const;
export const transportZoneIds = ['zone-0', 'zone-1', 'zone-2', 'zone-3', 'zone-4', 'zone-5'] as const;

export const zoneDefinitions = [
  { id: 'zone-0', label: 'زون ۰', minKm: 0, maxKm: 10 },
  { id: 'zone-1', label: 'زون ۱', minKm: 10, maxKm: 20 },
  { id: 'zone-2', label: 'زون ۲', minKm: 20, maxKm: 50 },
  { id: 'zone-3', label: 'زون ۳', minKm: 50, maxKm: 200 },
  { id: 'zone-4', label: 'زون ۴', minKm: 200, maxKm: 500 },
  { id: 'zone-5', label: 'زون ۵', minKm: 500, maxKm: null },
] as const;
export const speedDefinitions = [
  { id: 'normal', label: 'اقتصادی', target: 'حدود ۵ روز' },
  { id: 'special', label: 'عادی', target: 'حدود ۳ روز' },
  { id: 'express', label: 'سریع', target: 'تا فردا' },
  { id: 'urgent', label: 'فوری', target: 'همان روز، در صورت وجود بازه' },
] as const;
export const defaultTransportZoneTariffs: TransportZoneTariffRecord = {
  _id: 'default', baseKar: 2, distanceWeight: 0.02, billableWeightWeight: 0.001,
  stopWeight: 0.1, densityKgPerM3: 250, minimumKar: 2,
  normalMultiplier: 1, specialMultiplier: 1.35, expressMultiplier: 1.8, urgentMultiplier: 2.5,
  refrigeratedBaseKar: 0, refrigeratedPerKgKar: 0, fragileMultiplier: 1.15,
  hubEnabled: false, hubLatitude: null, hubLongitude: null, hubHandlingKar: 0, hubPerKgKar: 0,
  hubSupportsRefrigeration: false, hubSupportsFragile: false, hubMaxWeightKg: 0, hubMaxVolumeM3: 0,
};
