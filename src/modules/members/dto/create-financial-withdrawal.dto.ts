import { Transform, Type } from 'class-transformer';
import { IsNumber, IsString, Matches, Max, MaxLength, Min } from 'class-validator';

export class CreateFinancialWithdrawalDto {
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 8 })
  @Min(1)
  @Max(1_000_000_000)
  amountKarsa!: number;

  @IsString()
  @MaxLength(120)
  accountHolder!: string;

  @Transform(({ value }) => typeof value === 'string' ? value.replace(/\s/g, '') : value)
  @IsString()
  @Matches(/^IR[0-9]{24}$/i)
  iban!: string;
}
