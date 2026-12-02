import { IsMongoId, IsOptional } from 'class-validator';

export class ResolveBusinessTenantDto {
  @IsOptional()
  @IsMongoId()
  businessId?: string;
}
