import { locationTypes } from './inspections.constants';
import { Coordinates, ProductionLocation } from './inspections.types';

const earthRadiusKm = 6371.0088;

export const validCoordinates = (value: unknown): value is Coordinates => {
  if (typeof value !== 'object' || value === null) return false;
  const coordinates = value as Record<string, unknown>;
  return typeof coordinates.latitude === 'number' && Number.isFinite(coordinates.latitude) &&
    coordinates.latitude >= -90 && coordinates.latitude <= 90 &&
    typeof coordinates.longitude === 'number' && Number.isFinite(coordinates.longitude) &&
    coordinates.longitude >= -180 && coordinates.longitude <= 180;
};

export const validProductionLocation = (value: unknown): value is ProductionLocation => {
  if (!validCoordinates(value)) return false;
  const type = (value as Record<string, unknown>).type;
  return typeof type === 'string' && locationTypes.includes(type as typeof locationTypes[number]);
};

export function distanceKm(a: Coordinates, b: Coordinates) {
  const radians = (value: number) => value * Math.PI / 180;
  const dLat = radians(b.latitude - a.latitude);
  const dLon = radians(b.longitude - a.longitude);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(radians(a.latitude)) * Math.cos(radians(b.latitude)) * Math.sin(dLon / 2) ** 2;
  return 2 * earthRadiusKm * Math.asin(Math.sqrt(h));
}

export const cleanText = (value: unknown, max: number) => typeof value === 'string' ? value.trim().slice(0, max) : '';
