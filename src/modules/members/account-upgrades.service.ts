import { Injectable } from '@nestjs/common';
import type { AccessRequest } from '../auth/access';
import { AccountUpgradeReviewDto, AccountUpgradeSubmitDto, RequestProducerCategoriesDto } from './dto/account-upgrade.dto';
import { AccountUpgradeReviewService } from './account-upgrade-review.service';
import { AccountUpgradeSubmissionService } from './account-upgrade-submission.service';

@Injectable()
export class AccountUpgradesService {
  constructor(
    private readonly submissions: AccountUpgradeSubmissionService,
    private readonly reviews: AccountUpgradeReviewService,
  ) {}

  submit(member: any, body: AccountUpgradeSubmitDto, files: Record<string, Array<{ originalname: string; mimetype: string; buffer: Buffer }>>) {
    return this.submissions.submit(member, body, files);
  }
  requestProducerCategories(member: any, body: RequestProducerCategoriesDto) { return this.submissions.requestProducerCategories(member, body); }
  own(member: any) { return this.reviews.own(member); }
  list(request: AccessRequest) { return this.reviews.list(request); }
  review(request: AccessRequest, id: string, input: AccountUpgradeReviewDto) { return this.reviews.review(request, id, input); }
}
