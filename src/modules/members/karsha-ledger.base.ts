import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { ClientSession, Connection, Types } from 'mongoose';
import { runWithOptionalTransaction } from '../../database/transactions';
import { PRECISION, roundKarsha } from './karsha-ledger.constants';

export abstract class KarshaLedgerBaseService {
  constructor(protected readonly connection: Connection) {}

  protected get db() { if (!this.connection.db) throw new Error('MongoDB is not connected.'); return this.connection.db; }
  protected get members() { return this.db.collection<any>('members'); }
  protected get lots() { return this.db.collection<any>('karsha_wallet_lots'); }
  protected get ledger() { return this.db.collection<any>('karsha_ledger'); }
  protected get policies() { return this.db.collection<any>('karsha_policy'); }

  protected async ensureJournalEntries(journal: any, session?: ClientSession) {
    const entries = Array.isArray(journal?.entries) ? journal.entries : [];
    if (!entries.length) return;
    const journalEntries = this.db.collection<any>('financial_entries');
    const count = await journalEntries.countDocuments({ journalId: journal._id }, { session });
    if (count === entries.length) return;
    await journalEntries.deleteMany({ journalId: journal._id }, { session });
    await journalEntries.insertMany(entries, { session, ordered: true });
  }

  protected async postFinancialJournal(session: ClientSession | undefined, memberId: Types.ObjectId, amount: number, direction: 'credit' | 'debit', key: string, reason: string, type: string, counterAccountCode?: string) {
    const journals = this.db.collection<any>('financial_journals');
    const journalEntries = this.db.collection<any>('financial_entries');
    const idempotencyKey = 'legacy-karsha:' + key;
    const existing = await journals.findOne({ idempotencyKey }, { session });
    if (existing) {
      await this.ensureJournalEntries(existing, session);
      return;
    }
    const atoms = BigInt(Math.round(amount * PRECISION));
    const wallet = 'member_wallet:' + memberId.toString();
    const counter = counterAccountCode || (direction === 'credit' ? 'karsa_issuance_control' : 'karsa_redemption_control');
    const lines = direction === 'credit'
      ? [{ accountCode: counter, currency: 'KARSA', debitMinor: atoms.toString(), creditMinor: '0' }, { accountCode: wallet, currency: 'KARSA', debitMinor: '0', creditMinor: atoms.toString(), memberId: memberId.toString() }]
      : [{ accountCode: wallet, currency: 'KARSA', debitMinor: atoms.toString(), creditMinor: '0', memberId: memberId.toString() }, { accountCode: counter, currency: 'KARSA', debitMinor: '0', creditMinor: atoms.toString() }];
    const now = new Date();
    const journalId = new Types.ObjectId();
    const entries = lines.map((line, index) => ({ _id: new Types.ObjectId(), journalId, lineNo: index + 1, ...line, createdAt: now }));
    await journals.insertOne({ _id: journalId, journalNumber: 'FIN-' + now.getTime() + '-' + journalId.toString().slice(-6), idempotencyKey, sourceType: type, sourceId: key, description: reason, status: 'posted', entries, actorId: 'legacy-karsha', createdAt: now, postedAt: now }, { session });
    await journalEntries.insertMany(entries, { session, ordered: true });
  }

  protected async inTransaction<T>(work: (session?: ClientSession) => Promise<T>): Promise<T> {
    return runWithOptionalTransaction(this.connection, work);
  }

  protected validateAmount(amount: number) {
    if (!Number.isFinite(amount) || amount <= 0 || amount > 1_000_000_000 || roundKarsha(amount) !== amount) {
      throw new BadRequestException('مقدار کارسا باید مثبت و حداکثر با ۸ رقم اعشار باشد.');
    }
  }
}
