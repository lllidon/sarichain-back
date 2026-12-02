import { ArrayMaxSize, IsArray, IsIn, IsInt, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import { WeeklySubscriptionInput } from '../weekly-basket.types';

export class WeeklySubscriptionDto implements WeeklySubscriptionInput {
  @IsIn(['daily', 'weekly', 'twice_weekly'])
  frequency!: 'daily' | 'weekly' | 'twice_weekly';

  @IsArray() @ArrayMaxSize(2) @IsInt({ each: true }) @Min(1, { each: true }) @Max(7, { each: true })
  weekdays!: number[];

  @IsString() @Matches(/^([01]\d|2[0-3]):[0-5]\d$/)
  deliveryTime!: string;

  @IsString() @MaxLength(80)
  addressId!: string;

  @IsIn(['economy', 'standard', 'express', 'urgent'])
  deliveryMethod!: 'economy' | 'standard' | 'express' | 'urgent';

  @IsIn(['morning', 'afternoon', 'evening'])
  deliverySlot!: 'morning' | 'afternoon' | 'evening';
}
