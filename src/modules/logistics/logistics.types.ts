export const logisticsVehicleTypes = ['motorcycle', 'car', 'pickup', 'van', 'truckette', 'truck'] as const;
export type LogisticsVehicleType = typeof logisticsVehicleTypes[number];

export type LogisticsShipmentStatus = 'offered' | 'accepting' | 'assigned' | 'expired' | 'cancelled';

export interface LogisticsOrderAllocation {
  orderId: string;
  customerFreightKar: number;
  driverCostShareKar: number;
  platformLogisticsMarginKar: number;
}

export interface LogisticsShipmentFinancials {
  currency: 'KAR';
  customerFreightTotalKar: number;
  driverPayoutTotalKar: number;
  platformLogisticsMarginKar: number;
  driverCostRatio: number;
  allocationBasis: 'chargeable_weight';
  savingsRecipient: 'platform';
}

export interface VehicleRule {
  allowSingleOrder: boolean;
  allowConsolidated: boolean;
  supportsRefrigeration: boolean;
  supportsFragile: boolean;
  minBillableWeightKg: number;
  minFillRatio: number;
  maxStops: number;
  defaultCapacityM3: number;
  singleFallbackAfterMinutes: number;
}

export type LogisticsPolicy = {
  _id: 'default';
  enabled: boolean;
  version: number;
  vehicleRules: Record<LogisticsVehicleType, VehicleRule>;
  interprovincial: {
    enabled: boolean;
    minOrders: number;
    minWeightKg: number;
    minVolumeM3: number;
    maxWaitHours: number;
  };
  aggregation: {
    enabled: boolean;
    scanIntervalSeconds: number;
    minOrders: number;
    maxOrders: number;
    pickupRadiusKm: number;
    destinationRadiusKm: number;
    maxOfferMinutes: number;
    minSavingsKar: number;
    driverCostRatio: number;
    maxPickupStops: number;
    maxDropoffStops: number;
  };
  financial: {
    currency: 'KAR';
    precision: number;
    savingsRecipient: 'platform';
    allocationBasis: 'chargeable_weight';
  };
  updatedAt?: Date;
};

export interface Point {
  latitude: number;
  longitude: number;
  label?: string;
  title?: string;
  address?: string;
  province?: string;
  city?: string;
}

export interface Cargo {
  orderId: string;
  orderNumber: string;
  weightKg: number;
  volumeM3: number;
  billableWeightKg: number;
  weightEstimated?: boolean;
  volumeEstimated?: boolean;
  refrigerated: boolean;
  fragile: boolean;
  temperatureBand: string;
  pickups: Point[];
  destination: Point;
  dropoffCount?: number;
  deliveryFeeKar: number;
  createdAt: Date;
  deadline?: Date;
  pickupText: string;
  destinationText: string;
  originProvince: string;
  destinationProvince: string;
}

export interface VehicleMatch {
  vehicleType: LogisticsVehicleType;
  model: string;
  capacityKg: number;
  capacityM3: number;
  plate?: string;
}

export type LogisticsVehicleMode = 'single' | 'consolidated';
