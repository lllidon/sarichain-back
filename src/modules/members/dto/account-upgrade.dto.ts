import { IsArray, IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { documentKinds, requestKinds } from '../account-upgrades.constants';

export class AccountUpgradeSubmitDto {
  @IsIn(requestKinds)
  kind!: (typeof requestKinds)[number];
  @IsOptional() @IsString() vehicle?: string;
  @IsOptional() @IsString() producerType?: string;
  @IsOptional() @IsString() requestedCategoryIds?: string;
}

export class RequestProducerCategoriesDto {
  @IsArray()
  requestedCategoryIds!: unknown[];
}

export class AccountUpgradeReviewDto {
  @IsIn(['approved', 'rejected'])
  status!: 'approved' | 'rejected';
  @IsOptional() @IsString() @MaxLength(500)
  note?: string;
}
