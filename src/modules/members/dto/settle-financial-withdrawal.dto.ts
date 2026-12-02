import { IsString, MaxLength, MinLength } from 'class-validator';

export class SettleFinancialWithdrawalDto {
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  trackingCode!: string;
}
