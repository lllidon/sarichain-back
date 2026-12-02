export type CheckoutRequestLine = {
  productId: string;
  quantity: number;
  unitId?: string;
  offerId?: string;
};

export type CheckoutRequestContext = {
  request: CheckoutRequestLine[];
  requestedDelivery?: Record<string, any>;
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
