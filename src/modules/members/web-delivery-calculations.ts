import type { TransportStopDto } from './transport-orders';
import { DeliveryPoint } from './web-delivery.types';

export function dayAt(start: Date, offset: number) {
  const date = new Date(start);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

export function stop(kind: 'pickup' | 'dropoff', label: string, point: DeliveryPoint): TransportStopDto {
  return {
    kind, label, province: 'نامشخص', city: 'نامشخص', address: label,
    latitude: point.latitude, longitude: point.longitude,
  };
}

export function roundKar(value: number) {
  return Math.round(value * 10000) / 10000;
}
