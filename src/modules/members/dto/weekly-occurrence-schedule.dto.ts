import { IsString, Matches } from 'class-validator';

export class WeeklyOccurrenceScheduleDto {
  @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/)
  deliveryDate!: string;

  @IsString() @Matches(/^([01]\d|2[0-3]):[0-5]\d$/)
  deliveryTime!: string;
}
