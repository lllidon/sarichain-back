import { IsIn, IsString, Matches } from 'class-validator';

export class AcceptLogisticsShipmentDto {
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  loadingDate!: string;

  @IsIn(['morning', 'afternoon', 'evening'])
  loadingSlot!: string;
}
