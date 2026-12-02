import { Point } from '../logistics.types';

export const roundKar = (value: number) => Math.round(value * 1_000_000) / 1_000_000;
export const toMinor = (value: number) => Math.round(value * 1_000_000);
export const fromMinor = (value: number) => value / 1_000_000;
export const validPoint = (value: any): value is Point =>
  Number.isFinite(value?.latitude) && Math.abs(value.latitude) <= 90 &&
  Number.isFinite(value?.longitude) && Math.abs(value.longitude) <= 180;
export const distanceKm = (a: Point, b: Point) => {
  const rad = (v: number) => v * Math.PI / 180;
  const dLat = rad(b.latitude - a.latitude), dLon = rad(b.longitude - a.longitude);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
};
export const textOf = (value: unknown) => typeof value === 'string' ? value.trim().toLocaleLowerCase('fa-IR') : '';
export const normalizeCargoText = (value: string) => value.replace(/^(?:استان|شهرستان|شهر)\s+/, '').replace(/\s+/g, ' ');
