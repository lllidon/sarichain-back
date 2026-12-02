export const STATUSES = ['pending', 'confirmed', 'processing', 'ready_for_pickup', 'driver_assigned', 'in_transit', 'shipped', 'completed', 'cancelled', 'returned'] as const;
class StoreOrderUpdateDto {
  @IsOptional() @IsIn(STATUSES) status?: typeof STATUSES[number];
  @IsOptional() @IsNumber({ maxDecimalPlaces: 4 }) @Min(0) @Max(100000000) total?: number;
  @IsOptional() @IsNumber({ maxDecimalPlaces: 4 }) @Min(0) @Max(100000000) shippingFee?: number;
  @IsOptional() @IsString() @MaxLength(80) trackingCode?: string;
  @IsOptional() @IsString() @MaxLength(2000) adminNote?: string;
}

export const BOARD_STATUSES = ['pending', 'confirmed', 'processing', 'ready_for_pickup', 'driver_assigned', 'in_transit', 'shipped', 'completed', 'cancelled', 'returned'] as const;
export const DEFAULT_BOARD_CONFIG = {
  columns: [
    { id: 'pending', title: 'سفارش جدید', statuses: ['pending'], color: 'slate', actions: [
      { id: 'reject', label: 'لغو سفارش', type: 'status', targetStatus: 'cancelled' },
      { id: 'print', label: 'چاپ سفارش', type: 'print' },
    ] },
    { id: 'confirmed', title: 'تأیید شده', statuses: ['confirmed'], color: 'blue', actions: [
      { id: 'print', label: 'چاپ سفارش', type: 'print' },
    ] },
    { id: 'processing', title: 'در حال آماده‌سازی', statuses: ['processing'], color: 'amber', actions: [
      { id: 'print', label: 'چاپ سفارش', type: 'print' },
    ] },
    { id: 'ready_for_pickup', title: 'آماده بارگیری راننده', statuses: ['ready_for_pickup'], color: 'violet', actions: [
      { id: 'print', label: 'چاپ سفارش', type: 'print' },
    ] },
    { id: 'driver_assigned', title: 'راننده و زمان بارگیری تعیین شد', statuses: ['driver_assigned'], color: 'blue', actions: [
      { id: 'print', label: 'چاپ سفارش', type: 'print' },
    ] },
    { id: 'in_transit', title: 'در مسیر تحویل', statuses: ['in_transit'], color: 'violet', actions: [
      { id: 'print', label: 'چاپ سفارش', type: 'print' },
    ] },
    { id: 'shipped', title: 'ارسال قدیمی', statuses: ['shipped'], color: 'violet', actions: [
      { id: 'print', label: 'چاپ سفارش', type: 'print' },
    ] },
    { id: 'completed', title: 'تحویل شده', statuses: ['completed'], color: 'green', actions: [
      { id: 'print', label: 'چاپ سفارش', type: 'print' },
    ] },
    { id: 'exceptions', title: 'لغو و مرجوعی', statuses: ['cancelled', 'returned'], color: 'rose', actions: [
      { id: 'print', label: 'چاپ سفارش', type: 'print' },
    ] },
  ],
};

export const fromMinor = (value: any) => typeof value === 'number' ? value / 1_000_000 : 0;
export const toMinor = (value: number) => {
  const result = Math.round(value * 1_000_000);
  if (!Number.isSafeInteger(result)) throw new BadRequestException('مبلغ سفارش معتبر نیست.');
  return result;
};

