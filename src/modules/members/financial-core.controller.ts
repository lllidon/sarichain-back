import {
  BadRequestException, Body, Controller, Get, Header, Headers, NotFoundException, Param, Patch, Post, Query, Req, UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AccessTokenGuard } from '../auth/access-token.guard';
import type { AccessRequest } from '../auth/access';
import { MarketplaceAccounts } from './marketplace-account.service';
import { FinancialCoreService } from './financial-core.service';
import { renderGatewayReturnPage, renderTestGatewayPage } from './test-gateway-page';
import { CreateFinancialDepositDto } from './dto/create-financial-deposit.dto';
import { CreateFinancialWithdrawalDto } from './dto/create-financial-withdrawal.dto';
import { ReviewFinancialRequestDto } from './dto/review-financial-request.dto';
import { SettleFinancialWithdrawalDto } from './dto/settle-financial-withdrawal.dto';
import { ProposeKarshaRateDto } from './dto/propose-karsha-rate.dto';
import { UpdateCategoryCommissionDto } from './dto/update-category-commission.dto';
import { CategoryCommissionService } from './category-commission.service';

@ApiTags('financial-core')
@Controller('web/karsha')
export class WebFinancialController {
  constructor(private readonly accounts: MarketplaceAccounts, private readonly financial: FinancialCoreService) {}

  @Get('deposit-instructions')
  @ApiBearerAuth()
  async depositInstructions(@Headers('authorization') authorization?: string) {
    await this.accounts.requireMember(authorization);
    return this.financial.depositInstructions();
  }

  @Get('financial-summary')
  @ApiBearerAuth()
  async summary(@Headers('authorization') authorization?: string) {
    const member = await this.accounts.requireMember(authorization);
    return this.financial.summary(member.id);
  }

  @Post('deposits')
  @ApiBearerAuth()
  async createDeposit(
    @Headers('authorization') authorization: string | undefined,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: CreateFinancialDepositDto,
  ) {
    const member = await this.accounts.requireMember(authorization);
    return this.financial.createDeposit(member.id, body, key || '');
  }

  @Get('deposits')
  @ApiBearerAuth()
  async deposits(@Headers('authorization') authorization?: string) {
    const member = await this.accounts.requireMember(authorization);
    return this.financial.listMemberDeposits(member.id);
  }

  @Post('withdrawals')
  @ApiBearerAuth()
  async createWithdrawal(
    @Headers('authorization') authorization: string | undefined,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: CreateFinancialWithdrawalDto,
  ) {
    const member = await this.accounts.requireMember(authorization);
    return this.financial.createWithdrawal(member.id, body, key || '');
  }

  @Get('withdrawals')
  @ApiBearerAuth()
  async withdrawals(@Headers('authorization') authorization?: string) {
    const member = await this.accounts.requireMember(authorization);
    return this.financial.listMemberWithdrawals(member.id);
  }

  @Get('test-payments/:token')
  async testPayment(@Param('token') token: string) {
    return this.financial.getTestPayment(token);
  }

  @Post('test-payments/:token/confirm')
  async confirmTestPayment(@Param('token') token: string) {
    return this.financial.resolveTestPayment(token, 'confirm');
  }

  @Post('test-payments/:token/cancel')
  async cancelTestPayment(@Param('token') token: string) {
    return this.financial.resolveTestPayment(token, 'cancel');
  }
}

@ApiTags('financial-admin')
@ApiBearerAuth()
@UseGuards(AccessTokenGuard)
@Controller('admin/financial')
export class AdminFinancialController {
  constructor(
    private readonly financial: FinancialCoreService,
    private readonly accounts: MarketplaceAccounts,
    private readonly commissions: CategoryCommissionService,
  ) {}

  private authorize(request: AccessRequest) {
    if (!['management', 'admin'].includes(request.access.role)) {
      throw new BadRequestException('دسترسی مدیریت مالی لازم است.');
    }
  }

  @Get('currency-preferences')
  currencyPreferences(@Req() request: AccessRequest) {
    this.authorize(request);
    return this.accounts.listCurrencyPreferenceChanges();
  }

  @Get('dashboard')
  dashboard(@Req() request: AccessRequest) {
    this.authorize(request);
    return this.financial.adminDashboard();
  }

  @Get('category-commissions')
  categoryCommissions(@Req() request: AccessRequest) {
    this.authorize(request);
    return this.commissions.list();
  }

  @Patch('category-commissions/:categoryId')
  updateCategoryCommission(
    @Req() request: AccessRequest,
    @Param('categoryId') categoryId: string,
    @Body() body: UpdateCategoryCommissionDto,
  ) {
    this.authorize(request);
    return this.commissions.update(categoryId, body.ratePercent, request.userId);
  }

  @Get('ledger')
  ledger(@Req() request: AccessRequest, @Query('page') page = '1') {
    this.authorize(request);
    const value = /^\d+$/.test(page) ? Math.max(1, Math.min(100000, Number(page))) : 1;
    return this.financial.listLedger(value);
  }

  @Get('deposits')
  deposits(@Req() request: AccessRequest, @Query('status') status = 'pending', @Query('page') page = '1') {
    this.authorize(request);
    const value = /^\d+$/.test(page) ? Math.max(1, Math.min(100000, Number(page))) : 1;
    return this.financial.adminList('deposits', status, value);
  }

  @Post('deposits/:id/review')
  reviewDeposit(
    @Req() request: AccessRequest,
    @Param('id') id: string,
    @Body() body: ReviewFinancialRequestDto,
  ) {
    this.authorize(request);
    if (!['approved', 'rejected'].includes(body.status || '') || (body.note && body.note.length > 500)) {
      throw new BadRequestException('تصمیم یا توضیحات معتبر نیست.');
    }
    return this.financial.reviewDeposit(id, request.userId, body.status as 'approved' | 'rejected', body.note || '');
  }

  @Get('withdrawals')
  withdrawals(@Req() request: AccessRequest, @Query('status') status = 'pending', @Query('page') page = '1') {
    this.authorize(request);
    const value = /^\d+$/.test(page) ? Math.max(1, Math.min(100000, Number(page))) : 1;
    return this.financial.adminList('withdrawals', status, value);
  }

  @Post('withdrawals/:id/review')
  reviewWithdrawal(
    @Req() request: AccessRequest,
    @Param('id') id: string,
    @Body() body: ReviewFinancialRequestDto,
  ) {
    this.authorize(request);
    if (!['approved', 'rejected'].includes(body.status || '') || (body.note && body.note.length > 500)) {
      throw new BadRequestException('تصمیم یا توضیحات معتبر نیست.');
    }
    return this.financial.reviewWithdrawal(id, request.userId, body.status as 'approved' | 'rejected', body.note || '');
  }

  @Post('withdrawals/:id/settle')
  settleWithdrawal(@Req() request: AccessRequest, @Param('id') id: string, @Body() body: SettleFinancialWithdrawalDto) {
    this.authorize(request);
    return this.financial.settleWithdrawal(id, request.userId, String(body.trackingCode || ''));
  }

  @Post('migrations/legacy-karsha/run')
  backfillLegacyKarsha(@Req() request: AccessRequest) {
    this.authorize(request);
    return this.financial.backfillLegacyLedger(request.userId);
  }

  @Get('reconciliation')
  reconciliation(@Req() request: AccessRequest) {
    this.authorize(request);
    return this.financial.listReconciliations();
  }

  @Post('reconciliation/run')
  runReconciliation(@Req() request: AccessRequest) {
    this.authorize(request);
    return this.financial.runReconciliation(request.userId);
  }

  @Get('rates')
  rates(@Req() request: AccessRequest) {
    this.authorize(request);
    return this.financial.listRates();
  }

  @Post('rates/proposals')
  proposeRate(@Req() request: AccessRequest, @Body() body: ProposeKarshaRateDto) {
    this.authorize(request);
    return this.financial.proposeRate(request.userId, body);
  }

  @Post('rates/:id/approve')
  approveRate(@Req() request: AccessRequest, @Param('id') id: string) {
    this.authorize(request);
    return this.financial.approveRate(id, request.userId);
  }
}

@Controller('payment')
export class TestGatewayPageController {
  @Get('landing-gateway')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'private, no-store, no-cache, must-revalidate')
  @Header('Referrer-Policy', 'no-referrer')
  @Header('X-Content-Type-Options', 'nosniff')
  renderReturn() {
    return renderGatewayReturnPage();
  }

  @Get('test-gateway/:token')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'private, no-store, no-cache, must-revalidate')
  @Header('Referrer-Policy', 'no-referrer')
  @Header('X-Content-Type-Options', 'nosniff')
  render(@Param('token') token: string) {
    if (!/^[a-f0-9]{64}$/i.test(token)) throw new NotFoundException('نشانی پرداخت معتبر نیست.');
    return renderTestGatewayPage(token);
  }
}
