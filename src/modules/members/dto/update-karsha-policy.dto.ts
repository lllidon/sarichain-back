import { Type } from 'class-transformer';
import { IsNumber, IsOptional, Max, Min } from 'class-validator';

export class UpdateKarshaPolicyDto {
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0.00000001)
  @Max(1_000_000_000_000)
  rateTomanPerKarsha?: number | null;
}
