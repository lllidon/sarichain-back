export type WeeklyFrequency = 'daily' | 'weekly' | 'twice_weekly';
export type WeeklySubscriptionStatus = 'active' | 'paused' | 'cancelled';
export type WeeklyOccurrenceStatus =
  | 'scheduled' | 'processing' | 'order_created' | 'cancelled'
  | 'skipped' | 'blocked' | 'failed';

export interface WeeklySubscriptionInput {
  frequency: WeeklyFrequency;
  weekdays: number[];
  deliveryTime: string;
  addressId: string;
  deliveryMethod: 'economy' | 'standard' | 'express' | 'urgent';
  deliverySlot: 'morning' | 'afternoon' | 'evening';
}
