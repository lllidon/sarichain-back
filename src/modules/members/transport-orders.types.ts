export interface TransportZoneTariffRecord {
  _id: string; baseKar: number; distanceWeight: number; billableWeightWeight: number; stopWeight: number;
  densityKgPerM3: number; minimumKar: number; normalMultiplier: number; specialMultiplier: number;
  expressMultiplier: number; urgentMultiplier: number;
  refrigeratedBaseKar: number; refrigeratedPerKgKar: number; fragileMultiplier: number;
  hubEnabled: boolean; hubLatitude?: number | null; hubLongitude?: number | null; hubHandlingKar: number; hubPerKgKar: number;
  hubSupportsRefrigeration: boolean; hubSupportsFragile: boolean; hubMaxWeightKg: number; hubMaxVolumeM3: number;
  createdAt?: Date; updatedAt?: Date;
}
