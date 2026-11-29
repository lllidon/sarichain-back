import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import type { AccessRequest } from '../auth/access';
import { AccessTokenGuard } from '../auth/access-token.guard';
import { MarketplaceAccounts } from '../members/marketplace-account.service';

@Injectable()
export class DirectoryAccessGuard implements CanActivate {
  constructor(
    private readonly marketplace: MarketplaceAccounts,
    private readonly userGuard: AccessTokenGuard,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AccessRequest & {
      headers: { authorization?: string };
    }>();

    try {
      const member = await this.marketplace.requireMember(request.headers.authorization);
      if (!member.producerType || member.sellerReview?.status !== 'approved') {
        throw new ForbiddenException('دسترسی بانک تأمین‌کنندگان فقط برای تولیدکنندگان تأییدشده فعال است.');
      }
      const id = member._id.toString();
      request.userId = id;
      request.access = { id, role: 'client', name: member.fullName };
      return true;
    } catch (error) {
      if (!(error instanceof UnauthorizedException)) throw error;
      // Management/admin users use the regular panel token; marketplace members
      // use the scoped member token. The regular guard rejects scoped tokens.
      return this.userGuard.canActivate(context);
    }
  }
}
