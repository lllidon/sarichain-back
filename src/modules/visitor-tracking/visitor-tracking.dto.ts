import { IsDateString, IsIn, IsInt, IsObject, IsOptional, IsString, IsUUID, Max, MaxLength, Min, Matches } from 'class-validator';
import type { TrackingEventName } from './visitor-tracking.service';

export class StartVisitorSessionDto {
  @IsUUID('4') visitorId!: string;
  @IsUUID('4') sessionId!: string;
}
export class EndVisitorSessionDto extends StartVisitorSessionDto {}
export class VisitorEventDto extends StartVisitorSessionDto {
  @IsUUID('4') eventId!: string;
  @IsIn(['page_view','page_engagement','view_item','view_category','view_cart','view_weekly_basket','search','cart_add','cart_reduce','cart_remove','cart_quantity_change','cart_clear','weekly_basket_add','weekly_basket_remove','weekly_basket_quantity_change','weekly_basket_clear','checkout_started','order_created'])
  eventName!: TrackingEventName;
  @IsOptional() @IsDateString() occurredAt?: string;
  @IsOptional() @IsString() @MaxLength(300) @Matches(/^\/[^?#\s]{0,299}$/) pagePath?: string;
  @IsOptional() @IsString() @MaxLength(300) @Matches(/^\/[^?#\s]{0,299}$/) referrerPath?: string;
  @IsOptional() @IsInt() @Min(0) @Max(300000) durationMs?: number;
  @IsOptional() @IsObject() properties?: Record<string, unknown>;
}
export class TrackingListQueryDto {
  @IsOptional() @IsString() page?: string;
  @IsOptional() @IsString() limit?: string;
  @IsOptional() @IsString() @MaxLength(100) search?: string;
}
