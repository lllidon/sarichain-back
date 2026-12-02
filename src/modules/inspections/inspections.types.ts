import { locationTypes } from './inspections.constants';

export type Coordinates = { latitude: number; longitude: number };
export type ProductionLocation = Coordinates & {
  type: typeof locationTypes[number];
  city?: string;
  province?: string;
};
export type InspectionPolicyDocument = { _id: string; [key: string]: any };
