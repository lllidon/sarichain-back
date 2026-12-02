import { Injectable, OnModuleInit } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection } from 'mongoose';
import { FinancialAdminService } from './financial-admin.service';
import { FinancialCoreBaseService } from './financial-core.base';
import { FinancialDepositService } from './financial-deposit.service';
import { FinancialRateService } from './financial-rate.service';
import { FinancialReconciliationService } from './financial-reconciliation.service';
import { FinancialWithdrawalService } from './financial-withdrawal.service';
import { CreateFinancialDepositDto } from './dto/create-financial-deposit.dto';
import { CreateFinancialWithdrawalDto } from './dto/create-financial-withdrawal.dto';
import { ProposeKarshaRateDto } from './dto/propose-karsha-rate.dto';

@Injectable()
export class FinancialCoreService extends FinancialCoreBaseService implements OnModuleInit {
  constructor(
    @InjectConnection() connection: Connection,
    private readonly depositsService: FinancialDepositService,
    private readonly withdrawalsService: FinancialWithdrawalService,
    private readonly adminService: FinancialAdminService,
    private readonly rateService: FinancialRateService,
    private readonly reconciliationService: FinancialReconciliationService,
  ) { super(connection); }

  async onModuleInit() {
    await Promise.all([
      this.journals.createIndex({ idempotencyKey: 1 }, { unique: true, name: 'uniq_financial_journal_idempotency' }),
      this.journals.createIndex({ createdAt: -1, _id: -1 }),
      this.entries.createIndex({ journalId: 1, lineNo: 1 }, { unique: true }),
      this.deposits.createIndex({ memberId: 1, createdAt: -1 }),
      this.deposits.createIndex({ idempotencyKey: 1 }, { unique: true }),
      this.withdrawals.createIndex({ memberId: 1, createdAt: -1 }),
      this.withdrawals.createIndex({ idempotencyKey: 1 }, { unique: true }),
      this.payments.createIndex({ tokenHash: 1 }, { unique: true }),
      this.deposits.createIndex({ 'bankTransfer.trackingCode': 1 }, { unique: true, partialFilterExpression: { 'bankTransfer.trackingCode': { $type: 'string' } }, name: 'uniq_bank_transfer_tracking_code' }),
      this.rates.createIndex({ status: 1, effectiveFrom: -1 }),
      this.rates.createIndex({ version: 1 }, { unique: true, name: 'uniq_financial_rate_version' }),
      this.rates.createIndex({ status: 1 }, { unique: true, partialFilterExpression: { status: 'active' }, name: 'uniq_active_financial_rate' }),
      this.audit.createIndex({ createdAt: -1, actorId: 1 }),
      this.wallets.createIndex({ memberId: 1 }, { unique: true }),
    ]);
  }

  depositInstructions() { return this.depositsService.depositInstructions(); }
  summary(memberId: string) { return this.depositsService.summary(memberId); }
  createDeposit(memberId: string, input: CreateFinancialDepositDto, idempotencyKey: string) { return this.depositsService.createDeposit(memberId, input, idempotencyKey); }
  getTestPayment(token: string) { return this.depositsService.getTestPayment(token); }
  resolveTestPayment(token: string, action: 'confirm' | 'cancel') { return this.depositsService.resolveTestPayment(token, action); }
  listMemberDeposits(memberId: string) { return this.depositsService.listMemberDeposits(memberId); }
  reviewDeposit(id: string, actorId: string, status: 'approved' | 'rejected', note = '') { return this.depositsService.reviewDeposit(id, actorId, status, note); }

  createWithdrawal(memberId: string, input: CreateFinancialWithdrawalDto, idempotencyKey: string) { return this.withdrawalsService.createWithdrawal(memberId, input, idempotencyKey); }
  listMemberWithdrawals(memberId: string) { return this.withdrawalsService.listMemberWithdrawals(memberId); }
  reviewWithdrawal(id: string, actorId: string, status: 'approved' | 'rejected', note = '') { return this.withdrawalsService.reviewWithdrawal(id, actorId, status, note); }
  settleWithdrawal(id: string, actorId: string, trackingCode: string) { return this.withdrawalsService.settleWithdrawal(id, actorId, trackingCode); }

  adminDashboard() { return this.adminService.adminDashboard(); }
  adminList(kind: 'deposits' | 'withdrawals', status = 'pending', page = 1) { return this.adminService.adminList(kind, status, page); }

  proposeRate(actorId: string, input: ProposeKarshaRateDto) { return this.rateService.proposeRate(actorId, input); }
  approveRate(id: string, actorId: string) { return this.rateService.approveRate(id, actorId); }
  listRates() { return this.rateService.listRates(); }

  listLedger(page = 1) { return this.reconciliationService.listLedger(page); }
  listReconciliations() { return this.reconciliationService.listReconciliations(); }
  runReconciliation(actorId: string) { return this.reconciliationService.runReconciliation(actorId); }
  backfillLegacyLedger(actorId: string) { return this.reconciliationService.backfillLegacyLedger(actorId); }
}
