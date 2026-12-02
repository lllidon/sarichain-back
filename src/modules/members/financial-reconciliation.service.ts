import { Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';
import { FinancialCoreBaseService, KARSA_SCALE } from './financial-core.base';

@Injectable()
export class FinancialReconciliationService extends FinancialCoreBaseService {
  constructor(@InjectConnection() connection: Connection) { super(connection); }

  async listLedger(page = 1) {
    const [items, total] = await Promise.all([
      this.journals.find({}).sort({ createdAt: -1 }).skip((page - 1) * 50).limit(50).toArray(),
      this.journals.countDocuments({}),
    ]);
    return { items, total, page, limit: 50 };
  }
  async listReconciliations() {
    return { items: await this.reconciliations.find({}).sort({ createdAt: -1 }).limit(20).toArray() };
  }

  async runReconciliation(actorId: string) {
    const [members, lotRows, walletRows, withdrawalRows] = await Promise.all([
      this.members.find({}, { projection: { _id: 1, karshaBalance: 1 } }).toArray(),
      this.lots.aggregate([{ $group: { _id: '$memberId', total: { $sum: '$remainingAmount' } } }]).toArray(),
      this.wallets.find({}).toArray(),
      this.withdrawals.aggregate([
        { $match: { status: { $in: ['pending', 'approved'] } } },
        { $group: { _id: '$memberId', total: { $sum: '$amountKarsa' } } },
      ]).toArray(),
    ]);
    const lotsByMember = new Map(lotRows.map(row => [String(row._id), Number(row.total || 0)]));
    const reservedByMember = new Map(walletRows.map(row => [String(row.memberId), Number(row.reservedKarsa || 0)]));
    const withdrawalByMember = new Map(withdrawalRows.map(row => [String(row._id), Number(row.total || 0)]));
    const journalWalletBalances = new Map<string, { debit: bigint; credit: bigint }>();
    const walletEntryCursor = this.entries.find({ currency: 'KARSA', accountCode: { $regex: '^member_wallet:' } }, {
      projection: { accountCode: 1, debitMinor: 1, creditMinor: 1 },
    });
    for await (const entry of walletEntryCursor) {
      const current = journalWalletBalances.get(entry.accountCode) || { debit: 0n, credit: 0n };
      current.debit += BigInt(entry.debitMinor || '0');
      current.credit += BigInt(entry.creditMinor || '0');
      journalWalletBalances.set(entry.accountCode, current);
    }
    const issues: Array<Record<string, unknown>> = [];
    const migrationState = await this.col('financial_migrations').findOne({ _id: 'legacy-karsha-ledger-v1' });
    if (migrationState?.status !== 'completed') issues.push({ kind: 'legacy_migration_incomplete', status: migrationState?.status || 'not_started' });
    let walletCount = 0;
    for (const member of members) {
      walletCount += 1;
      const memberId = String(member._id);
      const balance = Number(member.karshaBalance || 0);
      const lotBalance = lotsByMember.get(memberId) || 0;
      const journalBalance = journalWalletBalances.get('member_wallet:' + memberId) || { debit: 0n, credit: 0n };
      const memberAtoms = BigInt(Math.round(balance * Number(KARSA_SCALE)));
      const journalAtoms = journalBalance.credit - journalBalance.debit;
      const reserved = reservedByMember.get(memberId) || 0;
      const openWithdrawal = withdrawalByMember.get(memberId) || 0;
      if (Math.abs(balance - lotBalance) > 0.00000001) {
        issues.push({ kind: 'wallet_lot_mismatch', memberId, memberBalance: balance, lotBalance });
      }
      if (memberAtoms !== journalAtoms) {
        issues.push({ kind: 'wallet_ledger_mismatch', memberId, memberBalance: balance, memberAtoms: memberAtoms.toString(), journalAtoms: journalAtoms.toString() });
      }
      if (Math.abs(reserved - openWithdrawal) > 0.00000001) {
        issues.push({ kind: 'withdrawal_reserve_mismatch', memberId, walletReserved: reserved, openWithdrawal });
      }
    }
    let journalCount = 0;
    let journalIssueCount = 0;
    const cursor = this.journals.find({ status: 'posted' }, { projection: { _id: 1, journalNumber: 1, entries: 1 } });
    for await (const journal of cursor) {
      journalCount += 1;
      const totals = new Map<string, { debit: bigint; credit: bigint }>();
      for (const entry of journal.entries || []) {
        const current = totals.get(entry.currency) || { debit: 0n, credit: 0n };
        current.debit += BigInt(entry.debitMinor || '0');
        current.credit += BigInt(entry.creditMinor || '0');
        totals.set(entry.currency, current);
      }
      for (const [currency, total] of totals) {
        if (total.debit !== total.credit) {
          journalIssueCount += 1;
          if (issues.length < 500) issues.push({
            kind: 'unbalanced_journal', journalId: String(journal._id),
            journalNumber: journal.journalNumber, currency,
            debitMinor: total.debit.toString(), creditMinor: total.credit.toString(),
          });
        }
      }
    }
    const result = {
      _id: new Types.ObjectId(), createdAt: new Date(), createdBy: actorId,
      status: issues.length ? 'issues_found' : 'balanced',
      summary: {
        walletsChecked: walletCount, journalsChecked: journalCount,
        walletLotMismatches: issues.filter(item => item.kind === 'wallet_lot_mismatch').length,
        walletLedgerMismatches: issues.filter(item => item.kind === 'wallet_ledger_mismatch').length,
        withdrawalReserveMismatches: issues.filter(item => item.kind === 'withdrawal_reserve_mismatch').length,
        unbalancedJournals: journalIssueCount,
        reservedKarsa: walletRows.reduce((sum, item) => sum + Number(item.reservedKarsa || 0), 0),
      },
      issues: issues.slice(0, 500),
    };
    await this.reconciliations.insertOne(result);
    await this.audit.insertOne({
      _id: new Types.ObjectId(), event: 'reconciliation.completed', actorId,
      targetId: result._id.toString(), createdAt: new Date(), metadata: result.summary,
    });
    return result;
  }

  async backfillLegacyLedger(actorId: string) {
    const migrations = this.col('financial_migrations');
    const migrationId = 'legacy-karsha-ledger-v1';
    const state = await migrations.findOne({ _id: migrationId });
    const filter = state?.lastId ? { _id: { $gt: state.lastId } } : {};
    const batch = await this.legacyLedger.find(filter).sort({ _id: 1 }).limit(100).toArray();
    if (!batch.length) {
      await migrations.updateOne({ _id: migrationId }, {
        $set: { status: 'completed', completedAt: new Date(), updatedAt: new Date() },
        $setOnInsert: { processed: 0, skipped: 0, startedAt: new Date() },
      }, { upsert: true });
      return { migrationId, done: true, processed: Number(state?.processed || 0), skipped: Number(state?.skipped || 0) };
    }
    let processed = 0;
    let skipped = 0;
    await this.inTransaction(async session => {
      for (const legacy of batch) {
        const memberId = legacy.memberId?.toString?.() || String(legacy.memberId || '');
        const amount = Number(legacy.amount || 0);
        if (!Types.ObjectId.isValid(memberId) || !Number.isFinite(amount) || Math.abs(amount) <= 0) {
          skipped += 1;
          continue;
        }
        const atoms = BigInt(Math.round(Math.abs(amount) * Number(KARSA_SCALE)));
        if (atoms <= 0n) { skipped += 1; continue; }
        const key = legacy.idempotencyKey
          ? 'legacy-karsha:' + String(legacy.idempotencyKey)
          : 'legacy-karsha-history:' + String(legacy._id);
        const positive = amount > 0;
        await this.postJournal(session, {
          idempotencyKey: key,
          sourceType: 'legacy_backfill:' + String(legacy.type || 'unknown'),
          sourceId: legacy._id,
          description: String(legacy.reason || 'انتقال سابقه قدیمی کارسا').slice(0, 300),
          actorId: 'legacy-backfill',
          entries: positive ? [
            { accountCode: 'karsa_issuance_control', currency: 'KARSA', debitMinor: atoms.toString(), creditMinor: '0' },
            { accountCode: 'member_wallet:' + memberId, currency: 'KARSA', debitMinor: '0', creditMinor: atoms.toString(), memberId },
          ] : [
            { accountCode: 'member_wallet:' + memberId, currency: 'KARSA', debitMinor: atoms.toString(), creditMinor: '0', memberId },
            { accountCode: 'karsa_redemption_control', currency: 'KARSA', debitMinor: '0', creditMinor: atoms.toString() },
          ],
          metadata: { legacyLedgerId: String(legacy._id), legacyType: legacy.type || null, legacyBalanceAfter: legacy.balanceAfter ?? null },
        });
        processed += 1;
      }
      await migrations.updateOne({ _id: migrationId }, {
        $set: { lastId: batch[batch.length - 1]._id, status: 'running', updatedAt: new Date(), startedBy: actorId },
        $setOnInsert: { startedAt: new Date() },
        $inc: { processed, skipped },
      }, { upsert: true, session });
      await this.auditEvent(session, 'migration.legacy_karsha_batch', actorId, migrationId, { processed, skipped, lastId: String(batch[batch.length - 1]._id) });
    });
    const latest = await migrations.findOne({ _id: migrationId });
    const remaining = await this.legacyLedger.countDocuments({ _id: { $gt: latest.lastId } });
    if (remaining === 0) {
      await migrations.updateOne({ _id: migrationId }, { $set: { status: 'completed', completedAt: new Date(), updatedAt: new Date() } });
    }
    return { migrationId, done: remaining === 0, batchProcessed: processed, batchSkipped: skipped,
      processed: Number(latest.processed || 0), skipped: Number(latest.skipped || 0), remaining };
  }
}
