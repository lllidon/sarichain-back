export enum Section {
  Products = 'products',
  Transport = 'transport',
  Bulletin = 'bulletin',
  Orchards = 'orchards',
  Advisory = 'advisory',
}

export const vehicleTypes = ['motorcycle', 'car', 'pickup', 'van', 'truckette', 'truck'] as const;
export const locationTypes = ['orchard', 'farmland', 'greenhouse', 'nursery', 'warehouse', 'other'] as const;

export function coordinate({ value }: { value: unknown }) {
  return typeof value === 'string' && /^-?\d{1,3}(?:\.\d{1,6})?$/.test(value) ? Number(value) : NaN;
}
