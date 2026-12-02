export const retentionSeconds = 183 * 24 * 60 * 60;

export const eventNames = [
  'page_view', 'page_engagement', 'view_item', 'view_category', 'view_cart', 'view_weekly_basket', 'search',
  'cart_add', 'cart_reduce', 'cart_remove', 'cart_quantity_change', 'cart_clear',
  'weekly_basket_add', 'weekly_basket_remove', 'weekly_basket_quantity_change', 'weekly_basket_clear',
  'checkout_started', 'order_created',
] as const;
export type TrackingEventName = typeof eventNames[number];
