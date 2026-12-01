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
