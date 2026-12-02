import { Type } from 'class-transformer';
import { IsNumber, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

export class ProposeKarshaRateDto {
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0.01)
  @Max(1_000_000_000_000)
  baseRateToman?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-90)
  @Max(500)
  adjustmentPercent?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0.01)
  @Max(1_000_000_000_000)
  rateTomanPerKarsha?: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}
