import { Types } from 'mongoose';

export type Actor = { id: Types.ObjectId | string; type: 'member' | 'system' | 'accounting' };
export type InventoryMovementFilters = { orderId?: string; productId?: string; warehouseId?: string; limit?: number };
