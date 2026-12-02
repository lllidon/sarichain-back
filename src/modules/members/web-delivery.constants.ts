export const deliveryMethods = ['economy', 'standard', 'express', 'urgent', 'pickup_at_farm'] as const;
export const deliverySlots = [
  { id: 'morning', label: '۹ تا ۱۲' },
  { id: 'afternoon', label: '۱۲ تا ۱۵' },
  { id: 'evening', label: '۱۵ تا ۱۸' },
] as const;

export const policies = [
  { id: 'economy', label: 'ارسال اقتصادی', lead: 4, dispatchOffset: 1, speed: 'normal' },
  { id: 'standard', label: 'ارسال عادی', lead: 2, dispatchOffset: 1, speed: 'special' },
  { id: 'express', label: 'ارسال سریع', lead: 1, dispatchOffset: 0, speed: 'express' },
  { id: 'urgent', label: 'ارسال فوری', lead: 0, dispatchOffset: 0, speed: 'urgent' },
] as const;
export const dateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Tehran', year: 'numeric', month: '2-digit', day: '2-digit',
});

