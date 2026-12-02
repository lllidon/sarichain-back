import { Transform, Type } from 'class-transformer';
import { IsIn, IsNumber, IsOptional, IsString, IsInt, Max, MaxLength, Min } from 'class-validator';

export class SubmitInspectionReportDto {
  @Type(() => Number) @IsInt() @Min(1) @Max(5)
  qualityScore!: number;

  @IsIn(['A', 'B', 'C', 'reject'])
  qualityGrade!: 'A' | 'B' | 'C' | 'reject';

  @IsString() @MaxLength(2000)
  observations!: string;

  @IsOptional() @IsString() @MaxLength(1500)
  pesticideAssessment?: string;

  @IsOptional() @IsString() @MaxLength(1500)
  fertilizerAssessment?: string;

  @IsOptional() @IsString() @MaxLength(2000)
  recommendations?: string;

  @IsOptional() @Transform(({ value }) => value === '' || value == null ? undefined : Number(value))
  @IsNumber() @Min(0) @Max(1_000_000_000)
  estimatedYieldKg?: number;
}
