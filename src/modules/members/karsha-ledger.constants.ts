export const ANNUAL_DECAY_RATE = 0.002;
export const PRECISION = 100_000_000;
export const roundKarsha = (value: number) => Math.round(value * PRECISION) / PRECISION;
export const duplicateKey = (error: unknown) => typeof error === 'object' && error !== null && 'code' in error && error.code === 11000;
export const monthlyRate = 1 - Math.pow(1 - ANNUAL_DECAY_RATE, 1 / 12);
export const addMonthiversary = (anchor: Date, periods: number) => {
  const monthIndex = anchor.getUTCMonth() + periods;
  const year = anchor.getUTCFullYear() + Math.floor(monthIndex / 12);
  const month = ((monthIndex % 12) + 12) % 12;
  const day = Math.min(anchor.getUTCDate(), new Date(Date.UTC(year, month + 1, 0)).getUTCDate());
  return new Date(Date.UTC(year, month, day, anchor.getUTCHours(), anchor.getUTCMinutes(), anchor.getUTCSeconds(), anchor.getUTCMilliseconds()));
};
