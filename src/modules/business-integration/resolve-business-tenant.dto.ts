import { IsMongoId, IsOptional, IsString, Length } from 'class-validator';

export class ResolveBusinessTenantDto {
  @IsOptional()
  @IsMongoId()
  businessId?: string;

  @IsOptional()
  @IsString()
  @Length(2, 160)
  businessName?: string;
}
