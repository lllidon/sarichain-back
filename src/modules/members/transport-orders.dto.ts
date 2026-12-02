import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsDateString, IsIn, IsNumber, IsOptional, IsString, Length, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { transportUrgencies } from './transport-orders.constants';

const trimTransportText = ({ value }: { value: unknown }) => typeof value === 'string' ? value.trim() : value;

export class TransportStopDto {
  @IsIn(['pickup', 'dropoff']) kind!: 'pickup' | 'dropoff';
  @Transform(trimTransportText) @IsString() @Length(1, 100) label!: string;
  @Transform(trimTransportText) @IsString() @Length(1, 100) province!: string;
  @Transform(trimTransportText) @IsString() @Length(1, 100) city!: string;
  @Transform(trimTransportText) @IsString() @Length(1, 240) address!: string;
  @Type(() => Number) @IsNumber() @Min(-90) @Max(90) latitude!: number;
  @Type(() => Number) @IsNumber() @Min(-180) @Max(180) longitude!: number;
}

export class TransportOrderDto {
  @IsArray() @ArrayMinSize(2) @ArrayMaxSize(20)
  @ValidateNested({ each: true }) @Type(() => TransportStopDto)
  stops!: TransportStopDto[];
  @IsString() @Length(2, 120) goodsType!: string;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.1) @Max(100000) weightKg!: number;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01) @Max(10000) volumeM3!: number;
  @IsIn(transportUrgencies) urgency!: typeof transportUrgencies[number];
  @IsDateString() deadline!: string;
  @IsOptional() @IsString() @MaxLength(1000) description?: string;
}

export class TransportZoneTariffsDto {
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 4 }) @Min(0) @Max(100000000) baseKar!: number;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 4 }) @Min(0) @Max(1000000) distanceWeight!: number;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 6 }) @Min(0) @Max(1000) billableWeightWeight!: number;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 4 }) @Min(0) @Max(1000000) stopWeight!: number;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(1) @Max(10000) densityKgPerM3!: number;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 3 }) @Min(0) @Max(10) minimumKar!: number;
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 4 }) @Min(0) @Max(100000000) refrigeratedBaseKar?: number;
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 4 }) @Min(0) @Max(1000000) refrigeratedPerKgKar?: number;
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 3 }) @Min(0.1) @Max(10) fragileMultiplier?: number;
  @IsOptional() @IsBoolean() hubEnabled?: boolean;
  @IsOptional() @Transform(({ value }) => value == null ? value : Number(value)) @IsNumber() @Min(-90) @Max(90) hubLatitude?: number | null;
  @IsOptional() @Transform(({ value }) => value === null ? null : Number(value)) @IsNumber() @Min(-180) @Max(180) hubLongitude?: number | null;
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 4 }) @Min(0) @Max(100000000) hubHandlingKar?: number;
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 4 }) @Min(0) @Max(1000000) hubPerKgKar?: number;
  @IsOptional() @IsBoolean() hubSupportsRefrigeration?: boolean;
  @IsOptional() @IsBoolean() hubSupportsFragile?: boolean;
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(1000000) hubMaxWeightKg?: number;
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 4 }) @Min(0) @Max(100000) hubMaxVolumeM3?: number;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 3 }) @Min(0.1) @Max(10) normalMultiplier!: number;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 3 }) @Min(0.1) @Max(10) specialMultiplier!: number;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 3 }) @Min(0.1) @Max(10) expressMultiplier!: number;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 3 }) @Min(0.1) @Max(10) urgentMultiplier!: number;
}
