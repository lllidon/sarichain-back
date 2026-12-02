import { ApiProperty } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsDateString, IsIn, IsInt, IsMongoId, IsNumber, IsOptional, IsString, Length, Matches, Max, MaxLength, Min } from 'class-validator';
import { coordinate, locationTypes, vehicleTypes } from '../workspace.constants';

export class WorkspaceEntryDto {
  @ApiProperty()
  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
  @IsString() @Length(1, 120) title!: string;

  @ApiProperty()
  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
  @IsString() @Length(1, 1000) details!: string;
}

export class VehicleProfileDto {
  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
  @IsIn(vehicleTypes) type!: (typeof vehicleTypes)[number];
  @IsOptional() @IsString() @MaxLength(40) className?: string;
  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
  @IsString() @Length(2, 100) model!: string;
  @IsInt() @Min(1300) @Max(1500) year!: number;
  @IsInt() @Min(1) @Max(100000) capacityKg!: number;
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01) @Max(10000) capacityM3?: number;
  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
  @IsString() @Length(3, 40) plate!: string;
  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
  @IsString() @Length(3, 80) license!: string;
  @IsOptional() @IsString() @MaxLength(40) licenseClass?: string;
  @IsOptional() @IsString() @MaxLength(40) bodyType?: string;
  @IsOptional() @IsString() @Matches(/^(?:\d{4}\/\d{2}\/\d{2})?$/) insuranceExpiry?: string;
  @IsOptional() @IsString() @Matches(/^(?:\d{4}\/\d{2}\/\d{2})?$/) technicalInspectionExpiry?: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
}

export class ProductOfferLocationDto {
  @IsOptional() @IsMongoId() locationId?: string;
}

export class ProductOfferDto {
  @IsMongoId() productId!: string;
  @IsNumber({ maxDecimalPlaces: 4 }) @Min(0) @Max(1_000_000) price!: number;
  @IsNumber({ maxDecimalPlaces: 3 }) @Min(0) @Max(1_000_000_000) stock!: number;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) @IsDateString({ strict: true }) harvestDate?: string;
  @IsOptional() @IsString() @MaxLength(1000) notes?: string;
  @IsMongoId() locationId!: string;
}

export class ImportProductOffersDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(1000)
  rows!: Array<{ id?: string; price?: number; stock?: number }>;
}

export class LocationEntryDto {
  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
  @IsString() @Length(1, 120) title!: string;
  @IsIn(locationTypes) type!: (typeof locationTypes)[number];
  @Matches(/^\d{1,10}$/) provinceCode!: string;
  @Matches(/^\d{1,10}$/) cityCode!: string;
  @Transform(coordinate) @IsNumber() @Min(-90) @Max(90) latitude!: number;
  @Transform(coordinate) @IsNumber() @Min(-180) @Max(180) longitude!: number;
  @IsOptional() @IsString() @MaxLength(1000) details?: string;
}
