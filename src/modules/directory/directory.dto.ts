import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayUnique, IsArray, IsBoolean, IsEmail, IsIn, IsInt, IsMongoId, IsNotEmpty, IsOptional, IsString, Matches, Max, MaxLength, Min, ValidateIf, ValidateNested } from 'class-validator';
import { Type, Transform } from 'class-transformer';
import { CatalogQueryDto } from '../catalog/catalog-query.dto';
import { MATERIAL_SUPPLIER_CATEGORIES } from './supplier-categories';

export const normalizeDirectoryText = (value: string) =>
  value.normalize('NFKC').trim().replace(/\s+/g, ' ').replace(/ي/g, 'ی').replace(/ك/g, 'ک');
const trim = ({ value }: { value: unknown }) => typeof value === 'string' ? normalizeDirectoryText(value) : value;
const contactNumber = ({ value }: { value: unknown }) => typeof value === 'string' ? normalizeDirectoryText(value)
  .replace(/[۰-۹]/g, digit => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)))
  .replace(/[٠-٩]/g, digit => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
  .replace(/[\s()\-]/g, '') : value;
const categoryIds = MATERIAL_SUPPLIER_CATEGORIES.map(item => item.id);
const subcategoryIds = MATERIAL_SUPPLIER_CATEGORIES.flatMap(item => item.subcategories.map(sub => sub.id));

export class DirectoryQueryDto extends CatalogQueryDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) @Transform(trim) city?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) @Transform(trim) province?: string;
  @ApiPropertyOptional() @IsOptional() @IsMongoId() tagId?: string;
  @ApiPropertyOptional({ enum: categoryIds }) @IsOptional() @IsIn(categoryIds) categoryId?: string;
  @ApiPropertyOptional({ enum: subcategoryIds }) @IsOptional() @IsIn(subcategoryIds) subcategoryId?: string;
}

export class SupplierProductDto {
  @ApiPropertyOptional() @IsOptional() @IsMongoId() _id?: string;
  @ApiProperty() @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(160) title!: string;
  @ApiProperty({ enum: categoryIds }) @Transform(trim) @IsIn(categoryIds) categoryId!: string;
  @ApiProperty({ enum: subcategoryIds }) @Transform(trim) @IsIn(subcategoryIds) @IsString() @IsNotEmpty() @MaxLength(80) subcategoryId!: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(100) brand?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(1000) description?: string;
  @ApiPropertyOptional() @ValidateIf((_, value) => value !== undefined && value !== '') @Transform(trim)
  @IsString() @MaxLength(2048) @Matches(/^(https?:\/\/[^\s]+|\/web\/catalog-images\/[a-f0-9]{64})$/i) imageUrl?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isActive?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(100) priority?: number;
}

export class SupplierCatalogAssetDto {
  @ApiProperty() @IsString() @Matches(/^\\/directory\\/material-suppliers\\/assets\\/[a-f0-9]{64}$/i) url!: string;
  @ApiProperty() @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(180) fileName!: string;
  @ApiProperty({ enum: ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'] })
  @IsIn(['application/pdf', 'image/jpeg', 'image/png', 'image/webp']) mimeType!: string;
}

export class SupplierProductInlineDto {
  @ApiProperty() @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(160) title!: string;
  @ApiProperty({ enum: categoryIds }) @IsIn(categoryIds) categoryId!: string;
  @ApiProperty({ enum: subcategoryIds }) @IsIn(subcategoryIds) subcategoryId!: string;
}

export class SupplierDto {
  @ApiProperty() @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(160) name!: string;
  @ApiProperty() @Transform(contactNumber) @Matches(/^\+?[0-9]{7,15}$/) phone!: string;
  @ApiProperty() @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(100) province!: string;
  @ApiProperty() @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(100) city!: string;
  @ApiPropertyOptional() @IsOptional() @Matches(/^\\d{1,10}$/) provinceCode?: string;
  @ApiPropertyOptional() @IsOptional() @Matches(/^\\d{1,10}$/) cityCode?: string;
  @ApiPropertyOptional({ type: SupplierCatalogAssetDto }) @IsOptional() @ValidateNested() @Type(() => SupplierCatalogAssetDto) catalogAsset?: SupplierCatalogAssetDto;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(120) contactName?: string;
  @ApiPropertyOptional() @ValidateIf((_, value) => value !== undefined && value !== '') @Transform(contactNumber) @Matches(/^\+?[0-9]{7,15}$/) alternatePhone?: string;
  @ApiPropertyOptional() @ValidateIf((_, value) => value !== undefined && value !== '') @IsEmail() @MaxLength(254) email?: string;
  @ApiPropertyOptional() @ValidateIf((_, value) => value !== undefined && value !== '') @IsString() @MaxLength(2048) @Matches(/^https?:\/\/[^\s/]+\S*$/i) website?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) address?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(180) hours?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1500) description?: string;
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @ArrayUnique() @ArrayMaxSize(30) @IsMongoId({ each: true }) tagIds?: string[];
  @ApiPropertyOptional({ type: [SupplierProductDto] }) @IsOptional() @IsArray() @ArrayMaxSize(80)
  @ValidateNested({ each: true }) @Type(() => SupplierProductDto) products?: SupplierProductDto[];
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isActive?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(100) priority?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(1000000) feedbackCount?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(1000000) positiveFeedbackCount?: number;
}

export class SupplierUpdateDto extends PartialType(SupplierDto, { skipNullProperties: false }) {}
