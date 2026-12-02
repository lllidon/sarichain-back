import { deliveryMethods, deliverySlots } from './web-delivery.constants';

export type BasketShippingLine = { productId: string; offerId?: string; quantity: number; unitId?: string };
export type DeliveryPoint = { latitude: number; longitude: number };
export type LegacyDeliveryOption = {
  id: typeof deliveryMethods[number];
  label: string;
  fee: number;
  windows: Array<{ dispatchDate: string; deliveryDate: string; slots: Array<(typeof deliverySlots)[number]> }>;
  slots: typeof deliverySlots;
};

export type BasketDeliveryQuote = {
  id: typeof deliveryMethods[number];
  label: string;
  fee: number;
  windows: Array<{ dispatchDate: string; deliveryDate: string; slots: typeof deliverySlots[number][] }>;
  routeMode: 'direct' | 'hub' | 'self_pickup';
  distanceKm: number;
  routingPending: boolean;
  refrigerated: boolean;
  fragile: boolean;
  breakdown: { transportKar: number; coldChainKar: number; handlingKar: number };
  routeLabel: string;
  defaultsApplied: Array<{ productId: string; productName: string; unitWeightKg: number; unitVolumeLiters: number; defaultWeight: boolean; defaultVolume: boolean; densityKgM3: number }>;
  pickupLocations?: Array<{ label: string; details?: string; latitude: number; longitude: number }>;
};
