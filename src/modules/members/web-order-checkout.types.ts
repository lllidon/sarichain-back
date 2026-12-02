import type { DeliveryPoint } from './web-delivery';

export type CheckoutRequestLine = {
  productId: string;
  quantity: number;
  unitId?: string;
  offerId?: string;
};

export type CheckoutRequestContext = {
  request: CheckoutRequestLine[];
  requestedDelivery?: {
    method: string;
    dispatchDate: string;
    slot: string;
    addressId?: string;
    addressSnapshot?: Record<string, unknown>;
    destination?: DeliveryPoint;
    quotedFee?: number;
    quotedRouteMode?: 'direct' | 'hub' | 'self_pickup';
    quotedDistanceKm?: number;
  };
  signature: string;
  fromCart: boolean;
  id: string;
};

export type PreparedWebCheckout = CheckoutRequestContext & {
  existing?: any;
  items?: any[];
  delivery?: any;
  subtotal?: { min: number; max: number };
  producerSubtotal?: { min: number; max: number };
  price?: { min: number; max: number };
  total?: number;
};
