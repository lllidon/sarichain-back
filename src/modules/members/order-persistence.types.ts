import { Types } from 'mongoose';

export interface OrderItemInput {
  productId: string;
  quantity: number;
  baseQuantity: number;
  name: string;
  unitId: string;
  unitName: string;
  unitsPerPack: number;
  price: { min: number; max: number };
  producerPrice: number;
  businessId?: string;
  businessProductId?: string;
  producerPriceMinor?: number;
  producerCurrencyCode?: string;
  exchangeRateTomanPerKarsha?: number;
  commissionCategoryId?: string;
  commissionCategoryName?: string;
  commissionRateBps?: number;
  commissionRatePercent?: number;
  commissionSourceCategoryId?: string;
  commissionSourceCategoryName?: string;
  commissionPolicyVersion?: number;
  pickupLocation?: { id: string; title?: string; details?: string; latitude?: number; longitude?: number; city?: string; province?: string };
  offerId: string;
  sellerId?: string;
  sellerName?: string;
}
export interface OrderCreateInput {
  id: string;
  memberId: Types.ObjectId;
  customerPhone?: string;
  signature: string;
  items: OrderItemInput[];
  subtotal: { min: number; max: number };
  producerSubtotal: { min: number; max: number };
  price: { min: number; max: number };
  total: number;
  currency: 'KAR';
  delivery?: Record<string, unknown>;
  payment?: { method: 'karsha'; status: 'paid'; escrowAccountCode: string; paidAt: Date };
  source: { channel: 'web'; cartRevision?: number; requestId: string };
}
