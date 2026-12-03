import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsArray, ArrayMaxSize, ArrayUnique, IsDateString, IsEmail, IsIn, IsOptional, IsString, Length, Matches, MaxLength } from 'class-validator';

export class SubmitBusinessApplicationDto {
  @ApiProperty({ enum: ['individual', 'company', 'cooperative', 'other'] })
  @IsIn(['individual', 'company', 'cooperative', 'other']) companyType!: string;

  @ApiProperty() @IsString() @Length(2, 180) legalName!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(180) tradeName?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(20) nationalId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(30) registrationNumber?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(30) economicCode?: string;
  @ApiPropertyOptional() @IsOptional() @IsDateString() establishedAt?: string;
  @ApiProperty() @IsString() @Length(2, 160) managerName!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(20) managerNationalId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80) managerPosition?: string;
  @ApiProperty() @IsString() @Length(8, 24) contactPhone!: string;
  @ApiPropertyOptional() @IsOptional() @IsEmail() @MaxLength(254) email?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) province?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) city?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Matches(/^\d{0,10}$/) provinceCode?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Matches(/^\d{0,10}$/) cityCode?: string;
  @ApiProperty() @IsString() @Length(5, 500) address!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(20) postalCode?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(32) landline?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(254) website?: string;
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @ArrayMaxSize(30) @ArrayUnique() @IsString({ each: true }) @MaxLength(80, { each: true }) activityCategories?: string[];
  @ApiPropertyOptional({ type: [String], enum: ['retail', 'wholesale'] }) @IsOptional() @IsArray() @ArrayMaxSize(2) @ArrayUnique() @IsIn(['retail', 'wholesale'], { each: true }) salesChannels?: string[];
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(2000) activityDescription?: string;
}

export class ReviewBusinessApplicationDto {
  @ApiProperty({ enum: ['approved', 'rejected', 'needs_information'] })
  @IsIn(['approved', 'rejected', 'needs_information']) decision!: 'approved' | 'rejected' | 'needs_information';
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(2000) reviewNote?: string;
}
