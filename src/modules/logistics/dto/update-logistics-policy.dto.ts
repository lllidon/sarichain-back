import { IsBoolean, IsObject, IsOptional } from 'class-validator';

export class UpdateLogisticsPolicyDto {
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsObject()
  aggregation?: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  interprovincial?: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  vehicleRules?: Record<string, Record<string, unknown>>;
}
