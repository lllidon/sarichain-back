import { IsMongoId, IsOptional, IsString, Length, Matches } from 'class-validator';

export class ResolveBusinessTenantDto {
  @IsOptional()
  @IsMongoId()
  businessId?: string;

  @IsOptional()
  @IsString()
  @Length(3, 3)
  @Matches(/^[A-Za-z]{3}$/)
  businessCode?: string;

  @IsOptional()
  @IsString()
  @Length(2, 160)
  businessName?: string;
}
