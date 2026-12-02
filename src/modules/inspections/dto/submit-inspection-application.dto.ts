import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayNotEmpty, IsArray, IsIn, IsNumber, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

export class SubmitInspectionApplicationDto {
  @IsArray() @ArrayNotEmpty() @ArrayMaxSize(6)
  @IsIn(['orchard', 'farmland', 'greenhouse', 'nursery', 'crop_quality', 'all-crops'], { each: true })
  specialties!: string[];

  @Type(() => Number) @IsNumber() @Min(-90) @Max(90)
  latitude!: number;

  @Type(() => Number) @IsNumber() @Min(-180) @Max(180)
  longitude!: number;

  @Type(() => Number) @IsNumber() @Min(1) @Max(300)
  serviceRadiusKm!: number;

  @IsOptional() @IsString() @MaxLength(1000)
  biography?: string;
}
