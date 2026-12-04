import { BadRequestException, ConflictException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { ClientSession, Connection, Types } from 'mongoose';
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { Entry } from './financial-core.types';

export const KARSA_SCALE = 100_000_000n;
export const MAX_TOMAN = 10_000_000_000_000;

export abstract class FinancialCoreBaseService {
  constructor(protected readonly connection: Connection) {}

  protected get db() {
    if (!this.connection.db) throw new ServiceUnavailableException('اتصال دیتابیس مالی برقرار نیست.');
    return this.connection.db;
  }
  protected col(name: string) { return this.db.collection<any>(name); }
  protected get members() { return this.col('members'); }
  protected get journals() { return this.col('financial_journals'); }
  protected get entries() { return this.col('financial_entries'); }
  protected get deposits() { return this.col('financial_deposit_requests'); }
  protected get withdrawals() { return this.col('financial_withdrawal_requests'); }
  protected get payments() { return this.col('financial_test_payments'); }
  protected get rates() { return this.col('financial_rate_versions'); }
  protected get audit() { return this.col('financial_audit_logs'); }
  protected get reconciliations() { return this.col('financial_reconciliations'); }
  protected get wallets() { return this.col('financial_wallets'); }
  protected get legacyLedger() { return this.col('karsha_ledger'); }
  protected get lots() { return this.col('karsha_wallet_lots'); }

  protected async inTransaction<T>(work: (session: ClientSession) => Promise<T>): Promise<T> {
    const hello = await this.db.admin().command({ hello: 1 });
    if (typeof hello.setName !== 'string' && hello.msg !== 'isdbgrid') {
      throw new ServiceUnavailableException('عملیات مالی تا زمان فعال‌سازی MongoDB Replica Set غیرفعال است.');
    }
    const session = await this.connection.startSession();
    try {
      let result!: T;
      await session.withTransaction(async () => {
        result = await work(session);
      }, {
        readConcern: { level: 'snapshot' },
        writeConcern: { w: 'majority' },
        readPreference: 'primary',
      });
      return result;
    } finally {
      await session.endSession();
    }
  }

  protected toKarsaAtoms(value: unknown): bigint {
    const n = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(n) || n <= 0 || n > 1_000_000_000 || Math.round(n * Number(KARSA_SCALE)) / Number(KARSA_SCALE) !== n) {
      throw new BadRequestException('مقدار کارسا باید مثبت و حداکثر با ۸ رقم اعشار باشد.');
    }
    return BigInt(Math.round(n * Number(KARSA_SCALE)));
  }

  protected toToman(value: unknown): number {
    const n = Number(value);
    if (!Number.isSafeInteger(n) || n <= 0 || n > MAX_TOMAN) {
      throw new BadRequestException('مبلغ باید عدد صحیح و معتبر به تومان باشد.');
    }
    return n;
  }

  protected karsaNumber(atoms: bigint) { return Number(atoms) / Number(KARSA_SCALE); }
  protected hash(value: string) { return createHash('sha256').update(value).digest('hex'); }
  protected paymentToken(depositId: string, idempotencyKey: string) {
    const secret = process.env.FINANCIAL_TEST_GATEWAY_SECRET || process.env.JWT_SECRET || '';
    if (secret.length < 32) throw new ServiceUnavailableException('کلید امن درگاه آزمایشی باید حداقل ۳۲ نویسه باشد.');
    return createHmac('sha256', secret).update('test-gateway:' + depositId + ':' + idempotencyKey).digest('hex');
  }

  protected testGatewayBaseUrl() {
    const configured = (process.env.PAYMENT_GATEWAY_BASE_URL || process.env.API_PUBLIC_URL || '').trim();
    if (configured) return configured.replace(/\/+$/, '');
    return 'http://localhost:' + (process.env.PORT || '3001');
  }

  protected financialEncryptionKey() {
    const value = process.env.FINANCIAL_DATA_ENCRYPTION_KEY || '';
    if (!/^[a-f0-9]{64}$/i.test(value)) throw new ServiceUnavailableException('کلید رمزنگاری اطلاعات بانکی تنظیم نشده است.');
    return Buffer.from(value, 'hex');
  }

  protected encryptBankDetails(value: { iban: string; accountHolder: string }) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.financialEncryptionKey(), iv);
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
    return { bankDetailsEncrypted: encrypted.toString('base64'), bankDetailsIv: iv.toString('base64'), bankDetailsTag: cipher.getAuthTag().toString('base64') };
  }

  protected decryptBankDetails(value: any): { iban: string; accountHolder: string } {
    const decipher = createDecipheriv('aes-256-gcm', this.financialEncryptionKey(), Buffer.from(value.bankDetailsIv, 'base64'));
    decipher.setAuthTag(Buffer.from(value.bankDetailsTag, 'base64'));
    return JSON.parse(Buffer.concat([decipher.update(Buffer.from(value.bankDetailsEncrypted, 'base64')), decipher.final()]).toString('utf8'));
  }

  protected async currentRate() {
    const active = await this.rates.findOne({ status: 'active' }, { sort: { effectiveFrom: -1 } });
    if (active && Number(active.rateTomanPerKarsha) > 0) return active;
    throw new ConflictException('نرخ معتبر و تأییدشده کارسا هنوز توسط مدیریت منتشر نشده است.');
  }

  protected makeEntries(entries: Entry[]) {
    const totals = new Map<string, { debit: bigint; credit: bigint }>();
    for (const entry of entries) {
      const debit = BigInt(entry.debitMinor);
      const credit = BigInt(entry.creditMinor);
      if (debit < 0n || credit < 0n || (debit === 0n && credit === 0n) || (debit > 0n && credit > 0n)) {
        throw new ConflictException('سطر دفتر کل معتبر نیست.');
      }
      const total = totals.get(entry.currency) ?? { debit: 0n, credit: 0n };
      total.debit += debit;
      total.credit += credit;
      totals.set(entry.currency, total);
    }
    for (const [currency, total] of totals) {
      if (total.debit !== total.credit) throw new ConflictException('سند مالی تراز نیست: ' + currency);
    }
    return entries;
  }

  protected async postJournal(session: ClientSession, input: {
    idempotencyKey: string; sourceType: string; sourceId: Types.ObjectId | string;
    description: string; actorId?: string; entries: Entry[]; metadata?: Record<string, unknown>;
  }) {
    const existing = await this.journals.findOne({ idempotencyKey: input.idempotencyKey }, { session });
    if (existing) return existing;
    const now = new Date();
    const journalId = new Types.ObjectId();
    const rows = this.makeEntries(input.entries).map((entry, index) => ({
      _id: new Types.ObjectId(), journalId, lineNo: index + 1, ...entry, createdAt: now,
    }));
    const journal = {
      _id: journalId, journalNumber: 'FIN-' + now.toISOString().replace(/[-:.TZ]/g, '').slice(0, 14) + '-' + randomUUID().slice(0, 8),
      idempotencyKey: input.idempotencyKey, sourceType: input.sourceType, sourceId: input.sourceId,
      description: input.description, status: 'posted', entries: rows, metadata: input.metadata || {},
      actorId: input.actorId || 'system', createdAt: now, postedAt: now,
    };
    await this.journals.insertOne(journal, { session });
    if (rows.length) await this.entries.insertMany(rows, { session, ordered: true });
    return journal;
  }

  protected async auditEvent(session: ClientSession, event: string, actorId: string, targetId: string, metadata: Record<string, unknown> = {}) {
    await this.audit.insertOne({ _id: new Types.ObjectId(), event, actorId, targetId, metadata, createdAt: new Date() }, { session });
  }

  protected async ensureWallet(session: ClientSession, memberId: Types.ObjectId) {
    const member = await this.members.findOne({ _id: memberId }, { session, projection: { _id: 1, karshaBalance: 1, currencyPreference: 1, currencyChangeLock: 1 } });
    if (!member) throw new NotFoundException('مشتری پیدا نشد.');
    await this.wallets.updateOne({ memberId }, {
      $setOnInsert: { memberId, reservedKarsa: 0, currency: 'KARSA', createdAt: new Date() },
      $set: { updatedAt: new Date() },
    }, { upsert: true, session });
    return member;
  }

  protected async addKarsaLot(session: ClientSession, memberId: Types.ObjectId, amount: number, source: string, sourceId: string, decayExempt = false) {
    const now = new Date();
    await this.lots.insertOne({
      _id: new Types.ObjectId(), memberId, source, sourceRef: sourceId,
      originalAmount: amount, remainingAmount: amount, createdAt: now, anchorAt: now,
      decayPeriods: 0, decayExempt, nextDecayAt: decayExempt ? null : new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000),
      status: 'active', createdBy: 'financial_core',
    }, { session });
  }

  protected async issueKarsa(session: ClientSession, memberId: Types.ObjectId, atoms: bigint, source: string, sourceId: string, reason: string) {
    const amount = this.karsaNumber(atoms);
    const member = await this.ensureWallet(session, memberId);
    if (member.currencyChangeLock) throw new ConflictException('کیف پول در حال تغییر واحد حساب است؛ کمی بعد دوباره تلاش کنید.');
    const before = Number(member.karshaBalance || 0);
    const after = before + amount;
    if (!Number.isFinite(after)) throw new ConflictException('موجودی قابل محاسبه نیست.');
    const issued = await this.members.updateOne({ _id: memberId, currencyChangeLock: { $ne: true } }, { $inc: { karshaBalance: amount }, $set: { updatedAt: new Date() } }, { session });
    if (!issued.modifiedCount) throw new ConflictException('کیف پول در حال تغییر واحد حساب است؛ شارژ دوباره تلاش شود.');
    await this.addKarsaLot(session, memberId, amount, source, sourceId, member.currencyPreference === 'IRR');
    await this.legacyLedger.insertOne({
      _id: new Types.ObjectId(), memberId, type: source, amount, balanceAfter: after,
      reason, actor: 'financial_core', idempotencyKey: 'financial:' + sourceId,
      createdAt: new Date(),
    }, { session });
    await this.postJournal(session, {
      idempotencyKey: 'financial:karsa:issue:' + sourceId, sourceType: source, sourceId,
      description: reason, entries: [
        { accountCode: 'karsa_issuance_control', currency: 'KARSA', debitMinor: atoms.toString(), creditMinor: '0' },
        { accountCode: 'member_wallet:' + memberId.toString(), currency: 'KARSA', debitMinor: '0', creditMinor: atoms.toString(), memberId: memberId.toString() },
      ],
    });
    return after;
  }
}
