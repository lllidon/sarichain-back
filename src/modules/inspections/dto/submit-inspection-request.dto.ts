import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsDateString, IsIn, IsNumber, IsOptional, IsString, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';

class InspectionAvailabilitySlotDto {
  @IsDateString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  date!: string;

  @IsString()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/)
  startTime!: string;

  @IsString()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/)
  endTime!: string;
}

export class SubmitInspectionRequestDto {
  @IsString() @Matches(/^[a-f0-9]{24}$/i)
  locationId!: string;

  @Type(() => Number) @IsNumber() @Min(0.00000001) @Max(100000)
  acreage!: number;

  @IsIn(['orchard', 'farmland', 'greenhouse', 'nursery'])
  inspectionType!: string;

  @IsOptional() @IsString() @MaxLength(100)
  cropType?: string;

  @IsOptional() @IsString() @MaxLength(300)
  varieties?: string;

  @IsOptional() @Transform(({ value }) => value === '' || value == null ? undefined : Number(value))
  @IsNumber() @Min(0) @Max(1_000_000_000)
  expectedProductionKg?: number;

  @IsOptional() @Transform(({ value }) => value === '' || value == null ? undefined : Number(value))
  @IsNumber() @Min(0) @Max(1_000_000_000)
  previousProductionKg?: number;

  @IsOptional() @IsString() @MaxLength(1000)
  pesticideNotes?: string;

  @IsOptional() @IsString() @MaxLength(1000)
  fertilizerNotes?: string;

  @IsOptional() @IsString() @MaxLength(1500)
  notes?: string;

  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(3)
  @ValidateNested({ each: true }) @Type(() => InspectionAvailabilitySlotDto)
  availability!: InspectionAvailabilitySlotDto[];
}
