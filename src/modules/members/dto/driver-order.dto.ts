import { IsIn, IsString, Matches } from 'class-validator';
import { deliverySlots } from '../web-delivery';

export class DriverScheduleDto {
  @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/)
  loadingDate!: string;

  @IsIn(deliverySlots.map(slot => slot.id))
  loadingSlot!: string;
}

export class DriverDeliveryCodeDto {
  @IsString() @Matches(/^\d{6}$/)
  confirmationCode!: string;
}
