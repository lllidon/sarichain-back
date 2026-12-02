import { ConflictException } from '@nestjs/common';

export const moneyToMinor = (value: number) => {
  const minor = Math.round(value * 1_000_000);
  if (!Number.isSafeInteger(minor) || minor < 0) throw new ConflictException('مبلغ سفارش معتبر نیست.');
  return minor;
};
