import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection } from 'mongoose';
import { KarshaLedgerBaseService } from './karsha-ledger.base';
import { KarshaLedgerPolicyService } from './karsha-ledger-policy.service';
import { KarshaLedgerQueryService } from './karsha-ledger-query.service';
import { KarshaWalletDecayService } from './karsha-wallet-decay.service';
import { KarshaWalletMutationService } from './karsha-wallet-mutation.service';
import { KarshaCreditOptions, KarshaDebitOptions, KarshaEscrowTransferOptions, KarshaLedgerQuery } from './karsha-ledger.types';
import { UpdateKarshaPolicyDto } from './dto/update-karsha-policy.dto';

@Injectable()
export class KarshaLedgerService extends KarshaLedgerBaseService implements OnModuleInit, OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>;

  constructor(
    @InjectConnection() connection: Connection,
    private readonly policyService: KarshaLedgerPolicyService,
    private readonly mutationService: KarshaWalletMutationService,
    private readonly decayService: KarshaWalletDecayService,
    private readonly queryService: KarshaLedgerQueryService,
  ) { super(connection); }

  async onModuleInit() {
    await Promise.all([
      this.lots.createIndex({ memberId: 1, createdAt: 1, _id: 1 }),
      this.lots.createIndex({ nextDecayAt: 1, status: 1 }),
      this.lots.createIndex({ legacyMigrationKey: 1 }, { unique: true, sparse: true }),
      this.ledger.createIndex({ idempotencyKey: 1 }, { unique: true, sparse: true }),
      this.ledger.createIndex({ memberId: 1, createdAt: -1, _id: -1 }),
    ]);
    await this.policyService.readPolicy();
    void this.decayService.sweepDueLots().catch(error => console.error('[karsha] Initial decay sweep failed:', error));
    this.timer = setInterval(() => void this.decayService.sweepDueLots().catch(error =>
      console.error('[karsha] Scheduled decay sweep failed:', error)), 6 * 60 * 60 * 1000);
    this.timer.unref?.();
  }

  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }
  readPolicy() { return this.policyService.readPolicy(); }
  savePolicy(input: UpdateKarshaPolicyDto) { return this.policyService.savePolicy(input); }
  credit(memberId: string, amount: number, options: KarshaCreditOptions) { return this.mutationService.credit(memberId, amount, options); }
  debit(memberId: string, amount: number, options: KarshaDebitOptions) { return this.mutationService.debit(memberId, amount, options); }
  transferEscrowToAccount(amount: number, options: KarshaEscrowTransferOptions) { return this.mutationService.transferEscrowToAccount(amount, options); }
  sweepDueLots() { return this.decayService.sweepDueLots(); }
  summary(memberId: string) { return this.queryService.summary(memberId); }
  listTransactions(memberId: string, page = 1, limit = 20) { return this.queryService.listTransactions(memberId, page, limit); }
  adminLedger(query: KarshaLedgerQuery) { return this.queryService.adminLedger(query); }
}
