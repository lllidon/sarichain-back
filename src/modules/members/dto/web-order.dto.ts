import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsDefined, IsIn, IsInt, IsMongoId, IsNumber, IsOptional, IsString, IsUUID, Matches, Max, Min, ValidateNested } from 'class-validator';
import { deliveryMethods, deliverySlots } from '../web-delivery';

class OrderLineDto {
  @ApiProperty() @IsMongoId() productId!: string;
  @IsOptional() @IsMongoId() offerId?: string;
  @ApiProperty() @IsInt() @Min(1) @Max(Number.MAX_SAFE_INTEGER) quantity!: number;
  @IsOptional() @IsString() @Matches(/^[a-z0-9][a-z0-9-]{0,29}$/) unitId?: string;
}

export class DeliveryPointDto {
  @ApiProperty() @Type(() => Number) @IsNumber() @Min(-90) @Max(90) latitude!: number;
  @ApiProperty() @Type(() => Number) @IsNumber() @Min(-180) @Max(180) longitude!: number;
}

export class DeliveryDto {
  @ApiProperty({ enum: deliveryMethods }) @IsIn(deliveryMethods) method!: string;
  @ApiProperty() @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/) dispatchDate!: string;
  @ApiProperty({ enum: deliverySlots.map(slot => slot.id) })
  @IsIn(deliverySlots.map(slot => slot.id)) slot!: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() @Matches(/^[a-zA-Z0-9-]{8,40}$/) addressId?: string;
  @ApiProperty({ type: DeliveryPointDto, required: false }) @IsOptional() @ValidateNested() @Type(() => DeliveryPointDto) destination?: DeliveryPointDto;
  @ApiProperty({ required: false }) @IsOptional() @IsNumber({ maxDecimalPlaces: 4 }) @Min(0) @Max(100000000) quotedFee?: number;
  @ApiProperty({ enum: ['direct', 'hub', 'self_pickup'], required: false }) @IsOptional() @IsIn(['direct', 'hub', 'self_pickup']) quotedRouteMode?: 'direct' | 'hub' | 'self_pickup';
  @ApiProperty({ required: false }) @IsOptional() @IsNumber({ maxDecimalPlaces: 1 }) @Min(0) @Max(1000000) quotedDistanceKm?: number;
}

class DeliveryQuoteLineDto {
  @IsMongoId() productId!: string;
  @IsOptional() @IsMongoId() offerId?: string;
  @IsInt() @Min(1) @Max(Number.MAX_SAFE_INTEGER) quantity!: number;
  @IsOptional() @IsString() @Matches(/^[a-z0-9][a-z0-9-]{0,29}$/) unitId?: string;
}

export class DeliveryQuoteRequestDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(50) @ValidateNested({ each: true }) @Type(() => DeliveryQuoteLineDto)
  items!: DeliveryQuoteLineDto[];
  @IsOptional() @ValidateNested() @Type(() => DeliveryPointDto) destination?: DeliveryPointDto;
}

export class WebOrderDto {
  @IsOptional() @IsInt() @Min(0) @Max(Number.MAX_SAFE_INTEGER) cartRevision?: number;
  @ApiProperty() @IsUUID('4') requestId!: string;
  @ApiProperty({ type: [OrderLineDto] })
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(50) @ArrayUnique((item: OrderLineDto) => [item?.productId, item?.unitId ?? 'unit', item?.offerId].join(':'))
  @ValidateNested({ each: true }) @Type(() => OrderLineDto) items!: OrderLineDto[];
  @ApiProperty({ type: DeliveryDto })
  @IsDefined() @ValidateNested() @Type(() => DeliveryDto) delivery!: DeliveryDto;
}
