import { Type } from 'class-transformer';
import { IsNumber, IsObject, ValidateNested, Max, Min } from 'class-validator';

class InspectionTypeMultipliersDto {
  @Type(() => Number) @IsNumber() @Min(0.5) @Max(3) orchard!: number;
  @Type(() => Number) @IsNumber() @Min(0.5) @Max(3) farmland!: number;
  @Type(() => Number) @IsNumber() @Min(0.5) @Max(3) greenhouse!: number;
  @Type(() => Number) @IsNumber() @Min(0.5) @Max(3) nursery!: number;
}

export class UpdateInspectionPolicyDto {
  @Type(() => Number) @IsNumber() @Min(0.00000001) @Max(100000) baseKarsha!: number;
  @Type(() => Number) @IsNumber() @Min(0) @Max(100000) perHectareKarsha!: number;
  @Type(() => Number) @IsNumber() @Min(0) @Max(100000) perThousandKgKarsha!: number;
  @Type(() => Number) @IsNumber() @Min(1) @Max(3) historyMultiplier!: number;
  @Type(() => Number) @IsNumber() @Min(0) @Max(0.5) varietyMultiplier!: number;
  @Type(() => Number) @IsNumber() @Min(1) @Max(50) maxActiveAssignments!: number;
  @Type(() => Number) @IsNumber() @Min(1) @Max(50) boardLimit!: number;
  @Type(() => Number) @IsNumber() @Min(5) @Max(1440) offerMinutes!: number;

  @IsObject() @ValidateNested() @Type(() => InspectionTypeMultipliersDto)
  typeMultipliers!: InspectionTypeMultipliersDto;
}
