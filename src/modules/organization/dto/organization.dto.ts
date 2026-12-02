import { ArrayMaxSize, ArrayUnique, IsArray, IsIn, IsMongoId, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';

export class TransportOrderReviewDto {
  @IsIn(['approved', 'rejected']) status!: 'approved' | 'rejected';
  @IsOptional() @IsArray() @ArrayMaxSize(2) @ArrayUnique() @IsMongoId({ each: true }) specialCarrierIds?: string[];
}

export class SettingsInputDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(140) name?: string;
  @IsOptional() @IsString() @Matches(/^[a-z0-9][a-z0-9-]{0,39}$/i) code?: string;
  @IsOptional() @IsString() @MaxLength(600) description?: string;
  @IsOptional() @IsString() @MaxLength(100) city?: string;
}
