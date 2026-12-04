import { IsIn } from 'class-validator';

export class UpdateCurrencyPreferenceDto {
  @IsIn(['KARSA', 'IRR'])
  currencyPreference!: 'KARSA' | 'IRR';
}
