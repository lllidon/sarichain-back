import { LogisticsPolicy } from './logistics.types';

export const DEFAULT_LOGISTICS_POLICY: LogisticsPolicy = {
  _id: 'default',
  enabled: true,
  version: 1,
  vehicleRules: {
    motorcycle: { allowSingleOrder: true, allowConsolidated: false, supportsRefrigeration: false, supportsFragile: false, minBillableWeightKg: 0, minFillRatio: 0, maxStops: 2, defaultCapacityM3: 0.08, singleFallbackAfterMinutes: 0 },
    car: { allowSingleOrder: true, allowConsolidated: false, supportsRefrigeration: false, supportsFragile: true, minBillableWeightKg: 0, minFillRatio: 0, maxStops: 2, defaultCapacityM3: 0.6, singleFallbackAfterMinutes: 0 },
    pickup: { allowSingleOrder: true, allowConsolidated: true, supportsRefrigeration: false, supportsFragile: true, minBillableWeightKg: 0, minFillRatio: 0, maxStops: 12, defaultCapacityM3: 3, singleFallbackAfterMinutes: 30 },
    van: { allowSingleOrder: true, allowConsolidated: true, supportsRefrigeration: true, supportsFragile: true, minBillableWeightKg: 0, minFillRatio: 0, maxStops: 14, defaultCapacityM3: 6, singleFallbackAfterMinutes: 30 },
    truckette: { allowSingleOrder: true, allowConsolidated: true, supportsRefrigeration: true, supportsFragile: true, minBillableWeightKg: 250, minFillRatio: 0.15, maxStops: 20, defaultCapacityM3: 12, singleFallbackAfterMinutes: 60 },
    truck: { allowSingleOrder: true, allowConsolidated: true, supportsRefrigeration: true, supportsFragile: true, minBillableWeightKg: 1000, minFillRatio: 0.2, maxStops: 30, defaultCapacityM3: 30, singleFallbackAfterMinutes: 60 },
  },
  interprovincial: { enabled: true, minOrders: 2, minWeightKg: 500, minVolumeM3: 2, maxWaitHours: 24 },
  aggregation: {
    enabled: true, scanIntervalSeconds: 60, minOrders: 2, maxOrders: 10,
    pickupRadiusKm: 15, destinationRadiusKm: 30, maxOfferMinutes: 20,
    minSavingsKar: 0.1, driverCostRatio: 0.8, maxPickupStops: 10, maxDropoffStops: 10,
  },
  financial: { currency: 'KAR', precision: 6, savingsRecipient: 'platform', allocationBasis: 'chargeable_weight' },
};
