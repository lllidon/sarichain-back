import { Type } from 'class-transformer';
import { IsDateString, IsIn, IsInt, IsNumber, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

export class CreateFinancialDepositDto {
  @IsIn(['test_gateway', 'bank_transfer'])
  method!: 'test_gateway' | 'bank_transfer';

  @IsOptional()
  @IsIn(['TOMAN', 'KARSA'])
  amountUnit?: 'TOMAN' | 'KARSA';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10_000_000_000_000)
  amountToman?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 8 })
  @Min(0.00000001)
  @Max(1_000_000_000)
  amountKarsa?: number;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  trackingCode?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  payerName?: string;

  @IsOptional()
  @IsDateString()
  paidAt?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  receiptNote?: string;
}
