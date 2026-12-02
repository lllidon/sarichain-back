import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsNumber, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { STATUSES } from '../store-orders.constants';

export class StoreOrderUpdateDto {
  @IsOptional() @IsIn(STATUSES) status?: typeof STATUSES[number];
  @IsOptional() @IsNumber({ maxDecimalPlaces: 4 }) @Min(0) @Max(100000000) total?: number;
  @IsOptional() @IsNumber({ maxDecimalPlaces: 4 }) @Min(0) @Max(100000000) shippingFee?: number;
  @IsOptional() @IsString() @MaxLength(80) trackingCode?: string;
  @IsOptional() @IsString() @MaxLength(1000) adminNote?: string;
}

export class SaveStoreOrderBoardConfigDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(12)
  columns!: unknown[];
}
