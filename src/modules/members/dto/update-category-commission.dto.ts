import { ApiProperty } from '@nestjs/swagger';
import { IsNumber, Max, Min, ValidateIf } from 'class-validator';

export class UpdateCategoryCommissionDto {
  @ApiProperty({
    nullable: true,
    minimum: 0,
    maximum: 100,
    description: 'Percentage override; null clears the override and inherits the nearest parent category rate.',
  })
  @ValidateIf((_, value) => value !== null)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  ratePercent!: number | null;
}
