import { Body, Controller, Get, Headers, Param, Patch, Post, Req, UploadedFiles, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AccessTokenGuard } from '../auth/access-token.guard';
import type { AccessRequest } from '../auth/access';
import { MarketplaceAccounts } from './marketplace-account.service';
import { AccountUpgradesService } from './account-upgrades.service';
import { AccountUpgradeReviewDto, AccountUpgradeSubmitDto, RequestProducerCategoriesDto } from './dto/account-upgrade.dto';
import { uploadFields, MAX_ACCOUNT_DOCUMENT_BYTES } from './account-upgrades.constants';

@ApiTags('account-upgrades')
@Controller()
export class AccountUpgradesController {
  constructor(
    private readonly accounts: MarketplaceAccounts,
    private readonly upgrades: AccountUpgradesService,
  ) {}

  @Post('web/account-upgrades')
  @ApiBearerAuth()
  @UseInterceptors(FileFieldsInterceptor(uploadFields, { limits: { fileSize: MAX_ACCOUNT_DOCUMENT_BYTES, files: 4 } }))
  async submit(
    @Headers('authorization') authorization: string | undefined,
    @Body() body: AccountUpgradeSubmitDto,
    @UploadedFiles() files: Record<string, Array<{ originalname: string; mimetype: string; buffer: Buffer }>>,
  ) {
    const member = await this.accounts.requireMember(authorization);
    return this.upgrades.submit(member, body, files);
  }

  @Post('web/account-upgrades/producer-categories')
  @ApiBearerAuth()
  async requestProducerCategories(
    @Headers('authorization') authorization: string | undefined,
    @Body() body: RequestProducerCategoriesDto,
  ) {
    const member = await this.accounts.requireMember(authorization);
    return this.upgrades.requestProducerCategories(member, body);
  }

  @Get('web/account-upgrades')
  @ApiBearerAuth()
  async own(@Headers('authorization') authorization?: string) {
    const member = await this.accounts.requireMember(authorization);
    return this.upgrades.own(member);
  }

  @Get('members/account-upgrades/requests')
  @ApiBearerAuth()
  @UseGuards(AccessTokenGuard)
  list(@Req() request: AccessRequest) { return this.upgrades.list(request); }

  @Patch('members/account-upgrades/:id/review')
  @ApiBearerAuth()
  @UseGuards(AccessTokenGuard)
  review(@Req() request: AccessRequest, @Param('id') id: string, @Body() input: AccountUpgradeReviewDto) {
    return this.upgrades.review(request, id, input);
  }
}
