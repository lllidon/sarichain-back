import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, Min } from 'class-validator';

export class DecideInspectionAssignmentDto {
  @IsIn(['accept', 'decline'])
  decision!: 'accept' | 'decline';

  @IsOptional() @Type(() => Number) @IsInt() @Min(0)
  availabilityIndex?: number;
}
