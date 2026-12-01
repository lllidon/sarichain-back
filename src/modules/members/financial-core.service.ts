import {
  BadRequestException, ConflictException, Injectable, NotFoundException,
  OnModuleInit, ServiceUnavailableException,
} from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { ClientSession, Connection, Types } from 'mongoose';
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';

const KARSA_SCALE = 100_000_000n;
const MAX_TOMAN = 10_000_000_000_000;

type Entry = { accountCode: string; currency: 'TOMAN' | 'KARSA'; debitMinor: string; creditMinor: string; memberId?: string };
type DepositMethod = 'test_gateway' | 'bank_transfer';

@Injectable()
export class FinancialCoreService implements OnModuleInit {
  constructor(@InjectConnection() private readonly connection: Connection) {}

  private get db() {
    if (!this.connection.db) throw new ServiceUnavailableException('اتصال دیتابیس مالی برقرار نیست.');
    return this.connection.db;
  }
  private col(name: string) { return this.db.collection<any>(name); }
  private get members() { return this.col('members'); }
  private get journals() { return this.col('financial_journals'); }
  private get entries() { return this.col('financial_entries'); }
  private get deposits() { return this.col('financial_deposit_requests'); }
  private get withdrawals() { return this.col('financial_withdrawal_requests'); }
  private get payments() { return this.col('financial_test_payments'); }
  private get rates() { return this.col('financial_rate_versions'); }
  private get audit() { return this.col('financial_audit_logs'); }
  private get reconciliations() { return this.col('financial_reconciliations'); }
  private get wallets() { return this.col('financial_wallets'); }
  private get legacyLedger() { return this.col('karsha_ledger'); }
  private get lots() { return this.col('karsha_wallet_lots'); }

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

  private async inTransaction<T>(work: (session: ClientSession) => Promise<T>): Promise<T> {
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

  private toKarsaAtoms(value: unknown): bigint {
    const n = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(n) || n <= 0 || n > 1_000_000_000 || Math.round(n * Number(KARSA_SCALE)) / Number(KARSA_SCALE) !== n) {
      throw new BadRequestException('مقدار کارسا باید مثبت و حداکثر با ۸ رقم اعشار باشد.');
    }
    return BigInt(Math.round(n * Number(KARSA_SCALE)));
  }

  private toToman(value: unknown): number {
    const n = Number(value);
    if (!Number.isSafeInteger(n) || n <= 0 || n > MAX_TOMAN) {
      throw new BadRequestException('مبلغ باید عدد صحیح و معتبر به تومان باشد.');
    }
    return n;
  }

  private karsaNumber(atoms: bigint) { return Number(atoms) / Number(KARSA_SCALE); }
  private hash(value: string) { return createHash('sha256').update(value).digest('hex'); }
  private paymentToken(depositId: string, idempotencyKey: string) {
    const secret = process.env.FINANCIAL_TEST_GATEWAY_SECRET || process.env.JWT_SECRET || '';
    if (secret.length < 32) throw new ServiceUnavailableException('کلید امن درگاه آزمایشی باید حداقل ۳۲ نویسه باشد.');
    return createHmac('sha256', secret).update('test-gateway:' + depositId + ':' + idempotencyKey).digest('hex');
  }

  private testGatewayBaseUrl() {
    const configured = (process.env.PAYMENT_GATEWAY_BASE_URL || process.env.API_PUBLIC_URL || '').trim();
    if (configured) return configured.replace(/\/+$/, '');
    return 'http://localhost:' + (process.env.PORT || '3001');
  }

  private financialEncryptionKey() {
    const value = process.env.FINANCIAL_DATA_ENCRYPTION_KEY || '';
    if (!/^[a-f0-9]{64}$/i.test(value)) throw new ServiceUnavailableException('کلید رمزنگاری اطلاعات بانکی تنظیم نشده است.');
    return Buffer.from(value, 'hex');
  }

  private encryptBankDetails(value: { iban: string; accountHolder: string }) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.financialEncryptionKey(), iv);
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
    return { bankDetailsEncrypted: encrypted.toString('base64'), bankDetailsIv: iv.toString('base64'), bankDetailsTag: cipher.getAuthTag().toString('base64') };
  }

  private decryptBankDetails(value: any): { iban: string; accountHolder: string } {
    const decipher = createDecipheriv('aes-256-gcm', this.financialEncryptionKey(), Buffer.from(value.bankDetailsIv, 'base64'));
    decipher.setAuthTag(Buffer.from(value.bankDetailsTag, 'base64'));
    return JSON.parse(Buffer.concat([decipher.update(Buffer.from(value.bankDetailsEncrypted, 'base64')), decipher.final()]).toString('utf8'));
  }

  private async currentRate() {
    const active = await this.rates.findOne({ status: 'active' }, { sort: { effectiveFrom: -1 } });
    if (active && Number(active.rateTomanPerKarsha) > 0) return active;
    throw new ConflictException('نرخ معتبر و تأییدشده کارسا هنوز توسط مدیریت منتشر نشده است.');
  }

  private makeEntries(entries: Entry[]) {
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

  private async postJournal(session: ClientSession, input: {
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

  private async auditEvent(session: ClientSession, event: string, actorId: string, targetId: string, metadata: Record<string, unknown> = {}) {
    await this.audit.insertOne({ _id: new Types.ObjectId(), event, actorId, targetId, metadata, createdAt: new Date() }, { session });
  }

  private async ensureWallet(session: ClientSession, memberId: Types.ObjectId) {
    const member = await this.members.findOne({ _id: memberId }, { session, projection: { _id: 1, karshaBalance: 1 } });
    if (!member) throw new NotFoundException('مشتری پیدا نشد.');
    await this.wallets.updateOne({ memberId }, {
      $setOnInsert: { memberId, reservedKarsa: 0, currency: 'KARSA', createdAt: new Date() },
      $set: { updatedAt: new Date() },
    }, { upsert: true, session });
    return member;
  }

  private async addKarsaLot(session: ClientSession, memberId: Types.ObjectId, amount: number, source: string, sourceId: string) {
    const now = new Date();
    await this.lots.insertOne({
      _id: new Types.ObjectId(), memberId, source, sourceRef: sourceId,
      originalAmount: amount, remainingAmount: amount, createdAt: now, anchorAt: now,
      decayPeriods: 0, nextDecayAt: new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000),
      status: 'active', createdBy: 'financial_core',
    }, { session });
  }

  private async issueKarsa(session: ClientSession, memberId: Types.ObjectId, atoms: bigint, source: string, sourceId: string, reason: string) {
    const amount = this.karsaNumber(atoms);
    const member = await this.ensureWallet(session, memberId);
    const before = Number(member.karshaBalance || 0);
    const after = before + amount;
    if (!Number.isFinite(after)) throw new ConflictException('موجودی قابل محاسبه نیست.');
    await this.members.updateOne({ _id: memberId }, { $inc: { karshaBalance: amount }, $set: { updatedAt: new Date() } }, { session });
    await this.addKarsaLot(session, memberId, amount, source, sourceId);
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

  depositInstructions() {
    const instructions = {
      bankName: process.env.FINANCIAL_DEPOSIT_BANK_NAME || '',
      accountHolder: process.env.FINANCIAL_DEPOSIT_ACCOUNT_HOLDER || '',
      cardNumber: process.env.FINANCIAL_DEPOSIT_CARD_NUMBER || '',
      iban: process.env.FINANCIAL_DEPOSIT_IBAN || '',
      accountNumber: process.env.FINANCIAL_DEPOSIT_ACCOUNT_NUMBER || '',
    };
    return { configured: Boolean(instructions.bankName && instructions.accountHolder && (instructions.cardNumber || instructions.iban || instructions.accountNumber)), ...instructions };
  }

  async summary(memberId: string) {
    const id = new Types.ObjectId(memberId);
    const member = await this.members.findOne({ _id: id }, { projection: { karshaBalance: 1 } });
    if (!member) throw new NotFoundException('مشتری پیدا نشد.');
    const wallet = await this.wallets.findOne({ memberId: id });
    const pending = await this.withdrawals.aggregate([
      { $match: { memberId: id, status: { $in: ['pending', 'approved', 'payout_pending'] } } },
      { $group: { _id: null, amount: { $sum: '$amountKarsa' } } },
    ]).toArray();
    const rate = await this.currentRate().catch(() => null);
    const balance = Number(member.karshaBalance || 0);
    return {
      availableKarsa: balance, reservedKarsa: Number(wallet?.reservedKarsa || 0),
      totalKarsa: balance + Number(wallet?.reservedKarsa || 0),
      rateTomanPerKarsha: rate ? Number(rate.rateTomanPerKarsha) : null,
      equivalentToman: rate ? Math.floor(balance * Number(rate.rateTomanPerKarsha)) : null,
      pendingWithdrawalKarsa: Number(pending[0]?.amount || 0), currency: 'TOMAN',
    };
  }

  async createDeposit(memberId: string, input: any, idempotencyKey: string) {
    const scopedIdempotencyKey = memberId + ':' + idempotencyKey;
    const method = input.method as DepositMethod;
    const amountUnit = String(input.amountUnit || 'TOMAN').toUpperCase();
    if (!['test_gateway', 'bank_transfer'].includes(method)) throw new BadRequestException('روش شارژ معتبر نیست.');
    if (!['TOMAN', 'KARSA'].includes(amountUnit)) throw new BadRequestException('واحد مبلغ شارژ معتبر نیست.');
    if (!scopedIdempotencyKey || scopedIdempotencyKey.length > 180) throw new BadRequestException('شناسه یکتای درخواست معتبر نیست.');
    if (method === 'test_gateway' && process.env.FINANCIAL_TEST_GATEWAY_ENABLED !== 'true') throw new ServiceUnavailableException('درگاه آزمایشی هنوز توسط مدیر سامانه فعال نشده است.');

    const rate = await this.currentRate();
    const rateMinor = BigInt(Math.round(Number(rate.rateTomanPerKarsha) * 100));
    if (rateMinor <= 0n) throw new ConflictException('نرخ کارسا معتبر نیست.');

    let amountToman: number;
    let atoms: bigint;
    let conversionRemainder: string;
    let roundingMode: string;
    if (amountUnit === 'TOMAN') {
      amountToman = this.toToman(input.amountToman);
      const conversionNumerator = BigInt(amountToman) * KARSA_SCALE * 100n;
      atoms = conversionNumerator / rateMinor;
      conversionRemainder = (conversionNumerator % rateMinor).toString();
      roundingMode = 'FLOOR_TO_1E-8_KARSA';
      if (atoms <= 0n) throw new BadRequestException('مبلغ شارژ برای نرخ فعلی کافی نیست.');
    } else {
      atoms = this.toKarsaAtoms(input.amountKarsa);
      const conversionNumerator = atoms * rateMinor;
      const conversionDenominator = KARSA_SCALE * 100n;
      const roundedToman = (conversionNumerator + conversionDenominator / 2n) / conversionDenominator;
      if (roundedToman <= 0n || roundedToman > BigInt(MAX_TOMAN)) {
        throw new BadRequestException('معادل تومانی کارسا خارج از محدوده مجاز است.');
      }
      amountToman = this.toToman(Number(roundedToman));
      conversionRemainder = (conversionNumerator % conversionDenominator).toString();
      roundingMode = 'HALF_UP_TO_TOMAN';
    }

    const id = new Types.ObjectId();
    const memberObjectId = new Types.ObjectId(memberId);
    let paymentUrl: string | undefined;
    await this.inTransaction(async session => {
      const existing = await this.deposits.findOne({ idempotencyKey: scopedIdempotencyKey }, { session });
      if (existing) {
        if (existing.method === 'test_gateway' && existing.status === 'pending') {
          const token = this.paymentToken(existing._id.toString(), scopedIdempotencyKey);
          paymentUrl = this.testGatewayBaseUrl() + '/payment/test-gateway/' + token;
        }
        return;
      }
      await this.ensureWallet(session, memberObjectId);
      const now = new Date();
      const request = {
        _id: id, memberId: memberObjectId, method, status: 'pending', amountToman,
        amountKarsa: this.karsaNumber(atoms), amountKarsaAtoms: atoms.toString(),
        amountInputUnit: amountUnit,
        amountInputValue: amountUnit === 'TOMAN' ? String(amountToman) : String(input.amountKarsa),
        conversionRemainder, roundingMode,
        rateTomanPerKarsha: Number(rate.rateTomanPerKarsha), rateVersionId: rate._id,
        idempotencyKey: scopedIdempotencyKey, bankTransfer: method === 'bank_transfer' ? {
          trackingCode: String(input.trackingCode || '').trim().slice(0, 100),
          payerName: String(input.payerName || '').trim().slice(0, 120),
          paidAt: input.paidAt ? new Date(input.paidAt) : null,
          receiptNote: String(input.receiptNote || '').trim().slice(0, 500),
        } : undefined,
        createdAt: now, updatedAt: now,
      };
      if (method === 'bank_transfer' && (!request.bankTransfer?.trackingCode || !request.bankTransfer?.payerName)) {
        throw new BadRequestException('کد پیگیری و نام واریزکننده الزامی است.');
      }
      await this.deposits.insertOne(request, { session });
      if (method === 'test_gateway') {
        const token = this.paymentToken(id.toString(), scopedIdempotencyKey);
        const expiresAt = new Date(now.getTime() + 15 * 60 * 1000);
        await this.payments.insertOne({
          _id: new Types.ObjectId(), depositId: id, memberId: memberObjectId,
          tokenHash: this.hash(token), status: 'pending', amountToman,
          expiresAt, createdAt: now,
        }, { session });
        paymentUrl = this.testGatewayBaseUrl() + '/payment/test-gateway/' + token;
      }
      await this.auditEvent(session, 'deposit.created', memberId, id.toString(), {
        method, amountToman, amountKarsa: this.karsaNumber(atoms), amountUnit,
        rateTomanPerKarsha: Number(rate.rateTomanPerKarsha),
      });
    });
    const deposit = await this.deposits.findOne({ idempotencyKey: scopedIdempotencyKey });
    if (!deposit) throw new ConflictException('درخواست شارژ ثبت نشد.');
    return { deposit, paymentUrl };
  }

  async getTestPayment(token: string) {
    if (process.env.FINANCIAL_TEST_GATEWAY_ENABLED !== 'true') throw new ServiceUnavailableException('درگاه آزمایشی غیرفعال است.');
    if (!/^[a-f0-9]{64}$/i.test(token)) throw new NotFoundException('نشانی پرداخت معتبر نیست.');
    const payment = await this.payments.findOne({ tokenHash: this.hash(token) });
    if (!payment) throw new NotFoundException('درخواست پرداخت پیدا نشد.');
    const deposit = await this.deposits.findOne({ _id: payment.depositId });
    if (!deposit) throw new NotFoundException('درخواست شارژ پیدا نشد.');
    return {
      status: payment.status, expiresAt: payment.expiresAt,
      amountToman: payment.amountToman, amountKarsa: deposit.amountKarsa,
      rateTomanPerKarsha: deposit.rateTomanPerKarsha,
      merchant: 'دهات | کیف پول کارسا', description: 'شارژ کیف پول مشتری',
      testMode: true,
    };
  }

  async resolveTestPayment(token: string, action: 'confirm' | 'cancel') {
    if (process.env.FINANCIAL_TEST_GATEWAY_ENABLED !== 'true') throw new ServiceUnavailableException('درگاه آزمایشی غیرفعال است.');
    if (!/^[a-f0-9]{64}$/i.test(token)) throw new NotFoundException('نشانی پرداخت معتبر نیست.');
    const tokenHash = this.hash(token);
    return this.inTransaction(async session => {
      const payment = await this.payments.findOne({ tokenHash }, { session });
      if (!payment) throw new NotFoundException('درخواست پرداخت پیدا نشد.');
      if (payment.status === 'confirmed') return { status: 'confirmed', duplicate: true, depositId: payment.depositId };
      if (payment.status === 'cancelled') return { status: 'cancelled', duplicate: true, depositId: payment.depositId };
      if (new Date(payment.expiresAt).getTime() <= Date.now()) {
        await this.payments.updateOne({ _id: payment._id, status: 'pending' }, { $set: { status: 'expired', updatedAt: new Date() } }, { session });
        await this.deposits.updateOne({ _id: payment.depositId, status: 'pending' }, { $set: { status: 'expired', updatedAt: new Date() } }, { session });
        return { status: 'expired', duplicate: false };
      }
      if (action === 'cancel') {
        await this.payments.updateOne({ _id: payment._id, status: 'pending' }, { $set: { status: 'cancelled', updatedAt: new Date() } }, { session });
        await this.deposits.updateOne({ _id: payment.depositId, status: 'pending' }, { $set: { status: 'cancelled', updatedAt: new Date() } }, { session });
        await this.auditEvent(session, 'test_payment.cancelled', 'customer', payment.depositId.toString());
        return { status: 'cancelled', duplicate: false };
      }
      const deposit = await this.deposits.findOne({ _id: payment.depositId, status: 'pending' }, { session });
      if (!deposit) throw new ConflictException('درخواست شارژ دیگر قابل پرداخت نیست.');
      const memberId = deposit.memberId as Types.ObjectId;
      await this.postJournal(session, {
        idempotencyKey: 'deposit:toman:' + deposit._id.toString(), sourceType: 'test_gateway_deposit',
        sourceId: deposit._id, description: 'پرداخت آزمایشی شارژ کیف پول',
        entries: [
          { accountCode: 'test_gateway_clearing', currency: 'TOMAN', debitMinor: String(deposit.amountToman), creditMinor: '0' },
          { accountCode: 'customer_prepay_liability', currency: 'TOMAN', debitMinor: '0', creditMinor: String(deposit.amountToman) },
        ],
        metadata: { testMode: true },
      });
      await this.issueKarsa(session, memberId, BigInt(deposit.amountKarsaAtoms), 'deposit', deposit._id.toString(), 'شارژ آزمایشی کیف پول');
      await this.deposits.updateOne({ _id: deposit._id, status: 'pending' }, { $set: { status: 'paid', paidAt: new Date(), updatedAt: new Date(), testMode: true } }, { session });
      await this.payments.updateOne({ _id: payment._id, status: 'pending' }, { $set: { status: 'confirmed', confirmedAt: new Date(), updatedAt: new Date() } }, { session });
      await this.auditEvent(session, 'test_payment.confirmed', 'customer', deposit._id.toString(), { testMode: true });
      return { status: 'confirmed', duplicate: false, depositId: deposit._id };
    });
  }

  async listMemberDeposits(memberId: string) {
    const items = await this.deposits.find({ memberId: new Types.ObjectId(memberId) }).sort({ createdAt: -1 }).limit(50).toArray();
    return { items };
  }

  async createWithdrawal(memberId: string, input: any, idempotencyKey: string) {
    const scopedIdempotencyKey = memberId + ':' + idempotencyKey;
    const atoms = this.toKarsaAtoms(input.amountKarsa);
    if (atoms < KARSA_SCALE) throw new BadRequestException('حداقل مقدار نقد کردن ۱ کارسا است.');
    if (!scopedIdempotencyKey || scopedIdempotencyKey.length > 180) throw new BadRequestException('شناسه یکتای درخواست معتبر نیست.');
    const rate = await this.currentRate();
    const rateMinor = BigInt(Math.round(Number(rate.rateTomanPerKarsha) * 100));
    const amountToman = Number((atoms * rateMinor + (KARSA_SCALE * 100n) / 2n) / (KARSA_SCALE * 100n));
    if (!Number.isSafeInteger(amountToman) || amountToman <= 0) throw new BadRequestException('معادل تومانی معتبر نیست.');
    if (typeof input.accountHolder !== 'string' || !input.accountHolder.trim() || input.accountHolder.trim().length > 120) throw new BadRequestException('نام صاحب حساب معتبر نیست.');
    if (typeof input.iban !== 'string' || !/^IR[0-9]{24}$/i.test(input.iban.replace(/\s/g, ''))) {
      throw new BadRequestException('شماره شبای معتبر حساب مقصد الزامی است.');
    }
    const memberObjectId = new Types.ObjectId(memberId);
    const id = new Types.ObjectId();
    await this.inTransaction(async session => {
      const existing = await this.withdrawals.findOne({ idempotencyKey: scopedIdempotencyKey }, { session });
      if (existing) return;
      const member = await this.ensureWallet(session, memberObjectId);
      const available = BigInt(Math.max(0, Math.round(Number(member.karshaBalance || 0) * Number(KARSA_SCALE))));
      if (available < atoms) throw new BadRequestException('موجودی آزاد کارسا کافی نیست.');
      const amount = this.karsaNumber(atoms);
      const lots = await this.lots.find({ memberId: memberObjectId, remainingAmount: { $gt: 0 } }, { session }).sort({ createdAt: 1, _id: 1 }).toArray();
      let remaining = amount;
      const allocations: Array<{ lotId: Types.ObjectId; amount: number }> = [];
      for (const lot of lots) {
        if (remaining <= 0.00000001) break;
        const before = Number(lot.remainingAmount || 0);
        const used = Math.min(before, remaining);
        if (used <= 0) continue;
        const result = await this.lots.updateOne({ _id: lot._id, remainingAmount: before }, {
          $set: { remainingAmount: Number((before - used).toFixed(8)), status: before - used <= 0.00000001 ? 'consumed' : 'active', updatedAt: new Date() },
        }, { session });
        if (!result.modifiedCount) throw new ConflictException('موجودی هم‌زمان تغییر کرده است.');
        allocations.push({ lotId: lot._id, amount: used });
        remaining = Number((remaining - used).toFixed(8));
      }
      if (remaining > 0.00000001) throw new ConflictException('سهمیه‌های کارسا با موجودی کیف پول تطابق ندارد.');
      const balanceAfter = Number((Number(member.karshaBalance || 0) - amount).toFixed(8));
      const debited = await this.members.updateOne({ _id: memberObjectId, karshaBalance: { $gte: amount } }, {
        $inc: { karshaBalance: -amount }, $set: { updatedAt: new Date() },
      }, { session });
      if (!debited.modifiedCount) throw new ConflictException('موجودی کیف پول هم‌زمان تغییر کرده است؛ دوباره تلاش کنید.');
      await this.wallets.updateOne({ memberId: memberObjectId }, { $inc: { reservedKarsa: amount }, $set: { updatedAt: new Date() } }, { session });
      await this.withdrawals.insertOne({
        _id: id, memberId: memberObjectId, status: 'pending', amountKarsa: amount,
        amountKarsaAtoms: atoms.toString(), amountToman, roundingMode: 'HALF_UP_TO_TOMAN', rateTomanPerKarsha: Number(rate.rateTomanPerKarsha),
        rateVersionId: rate._id,
        ...this.encryptBankDetails({ iban: input.iban.replace(/\s/g, '').toUpperCase(), accountHolder: String(input.accountHolder || '').trim().slice(0, 120) }),
        allocations, idempotencyKey: scopedIdempotencyKey, createdAt: new Date(), updatedAt: new Date(),
      }, { session });
      await this.legacyLedger.insertOne({
        _id: new Types.ObjectId(), memberId: memberObjectId, type: 'withdrawal_reserved',
        amount: -amount, balanceAfter, reason: 'رزرو کارسا برای درخواست نقد کردن',
        actor: 'customer', idempotencyKey: 'withdrawal-reserve:' + id.toString(), createdAt: new Date(),
      }, { session });
      await this.postJournal(session, {
        idempotencyKey: 'withdrawal:reserve:' + id.toString(), sourceType: 'withdrawal_reserved',
        sourceId: id, description: 'رزرو کارسا برای درخواست نقد کردن',
        entries: [
          { accountCode: 'member_wallet:' + memberId, currency: 'KARSA', debitMinor: atoms.toString(), creditMinor: '0', memberId },
          { accountCode: 'withdrawal_hold:' + memberId, currency: 'KARSA', debitMinor: '0', creditMinor: atoms.toString(), memberId },
        ],
      });
      await this.auditEvent(session, 'withdrawal.created', memberId, id.toString(), { amountKarsa: amount, amountToman });
    });
    return this.withdrawals.findOne({ idempotencyKey: scopedIdempotencyKey });
  }

  async listMemberWithdrawals(memberId: string) {
    const items = await this.withdrawals.find({ memberId: new Types.ObjectId(memberId) }).sort({ createdAt: -1 }).limit(50).toArray();
    return { items: items.map(item => { const { bankDetailsEncrypted, bankDetailsIv, bankDetailsTag, ...safe } = item; return safe; }) };
  }

  async adminDashboard() {
    const [deposits, withdrawals, members, reserved, rate] = await Promise.all([
      this.deposits.aggregate([{ $group: { _id: '$status', count: { $sum: 1 }, amountToman: { $sum: '$amountToman' } } }]).toArray(),
      this.withdrawals.aggregate([{ $group: { _id: '$status', count: { $sum: 1 }, amountToman: { $sum: '$amountToman' }, amountKarsa: { $sum: '$amountKarsa' } } }]).toArray(),
      this.members.aggregate([{ $group: { _id: null, totalKarsa: { $sum: { $ifNull: ['$karshaBalance', 0] } }, customers: { $sum: 1 } } }]).toArray(),
      this.wallets.aggregate([{ $group: { _id: null, reservedKarsa: { $sum: '$reservedKarsa' } } }]).toArray(),
      this.currentRate().catch(() => null),
    ]);
    const availableKarsa = Number(members[0]?.totalKarsa || 0);
    const reservedKarsa = Number(reserved[0]?.reservedKarsa || 0);
    return { deposits, withdrawals, wallets: { availableKarsa, reservedKarsa, totalKarsa: availableKarsa + reservedKarsa, customers: members[0]?.customers || 0 },
      currentRate: rate ? { rateTomanPerKarsha: rate.rateTomanPerKarsha, effectiveFrom: rate.effectiveFrom, version: rate.version } : null };
  }

  async adminList(kind: 'deposits' | 'withdrawals', status = 'pending', page = 1) {
    const collection = kind === 'deposits' ? this.deposits : this.withdrawals;
    const filter = status === 'all' ? {} : status.includes(',') ? { status: { $in: status.split(',').map(value => value.trim()).filter(Boolean) } } : { status };
    const [items, total] = await Promise.all([
      collection.find(filter).sort({ createdAt: -1 }).skip((page - 1) * 50).limit(50).toArray(),
      collection.countDocuments(filter),
    ]);
    const ids = [...new Set(items.map(item => item.memberId.toString()))].map(id => new Types.ObjectId(id));
    const members = await this.members.find({ _id: { $in: ids } }, { projection: { fullName: 1, phone: 1, organization: 1 } }).toArray();
    const map = new Map(members.map(member => [member._id.toString(), member]));
    return { items: items.map(item => {
      const bankDetails = kind === 'withdrawals' ? this.decryptBankDetails(item) : null;
      const { bankDetailsEncrypted, bankDetailsIv, bankDetailsTag, ...safe } = item;
      return { ...safe, ...(bankDetails || {}), member: map.get(item.memberId.toString()) || null };
    }), total, page, limit: 50 };
  }

  async reviewDeposit(id: string, actorId: string, status: 'approved' | 'rejected', note = '') {
    if (!Types.ObjectId.isValid(id)) throw new BadRequestException('شناسه درخواست معتبر نیست.');
    return this.inTransaction(async session => {
      const request = await this.deposits.findOne({ _id: new Types.ObjectId(id), method: 'bank_transfer', status: 'pending' }, { session });
      if (!request) throw new ConflictException('درخواست شارژ در انتظار بررسی پیدا نشد.');
      const now = new Date();
      if (status === 'approved') {
        const trackingCode = String(request.bankTransfer?.trackingCode || '');
        const duplicate = await this.deposits.findOne({ 'bankTransfer.trackingCode': trackingCode, status: 'paid', _id: { $ne: request._id } }, { session });
        if (duplicate) throw new ConflictException('این کد پیگیری قبلاً برای شارژ دیگری استفاده شده است.');
        await this.postJournal(session, {
          idempotencyKey: 'deposit:toman:' + request._id.toString(), sourceType: 'bank_transfer_deposit',
          sourceId: request._id, description: 'تأیید واریز بانکی مشتری',
          entries: [
            { accountCode: 'bank_cash', currency: 'TOMAN', debitMinor: String(request.amountToman), creditMinor: '0' },
            { accountCode: 'customer_prepay_liability', currency: 'TOMAN', debitMinor: '0', creditMinor: String(request.amountToman) },
          ],
        });
        await this.issueKarsa(session, request.memberId, BigInt(request.amountKarsaAtoms), 'deposit', request._id.toString(), 'شارژ کیف پول از طریق انتقال بانکی');
      }
      await this.deposits.updateOne({ _id: request._id, status: 'pending' }, {
        $set: { status, reviewNote: note.slice(0, 500), reviewedBy: actorId, reviewedAt: now, updatedAt: now, ...(status === 'approved' ? { paidAt: now } : {}) },
      }, { session });
      await this.auditEvent(session, 'deposit.' + status, actorId, request._id.toString(), { note });
      return { id: request._id, status };
    });
  }

  async reviewWithdrawal(id: string, actorId: string, status: 'approved' | 'rejected', note = '') {
    if (!Types.ObjectId.isValid(id)) throw new BadRequestException('شناسه درخواست معتبر نیست.');
    return this.inTransaction(async session => {
      const request = await this.withdrawals.findOne({ _id: new Types.ObjectId(id), status: 'pending' }, { session });
      if (!request) throw new ConflictException('درخواست برداشت در انتظار بررسی پیدا نشد.');
      const now = new Date();
      if (status === 'rejected') {
        const memberId = request.memberId as Types.ObjectId;
        const amount = Number(request.amountKarsa);
        await this.members.updateOne({ _id: memberId }, { $inc: { karshaBalance: amount }, $set: { updatedAt: now } }, { session });
        await this.wallets.updateOne({ memberId }, { $inc: { reservedKarsa: -amount }, $set: { updatedAt: now } }, { session });
        for (const allocation of (request.allocations || [])) {
          await this.lots.updateOne({ _id: allocation.lotId, memberId }, {
            $inc: { remainingAmount: Number(allocation.amount) },
            $set: { status: 'active', updatedAt: now },
          }, { session });
        }
        const member = await this.members.findOne({ _id: memberId }, { session, projection: { karshaBalance: 1 } });
        await this.legacyLedger.insertOne({ _id: new Types.ObjectId(), memberId, type: 'withdrawal_released',
          amount, balanceAfter: Number(member?.karshaBalance || 0), reason: 'آزادسازی کارسا پس از رد درخواست نقد کردن',
          actor: actorId, idempotencyKey: 'withdrawal-release:' + request._id.toString(), createdAt: now }, { session });
        const atoms = BigInt(request.amountKarsaAtoms);
        await this.postJournal(session, {
          idempotencyKey: 'withdrawal:release:' + request._id.toString(), sourceType: 'withdrawal_released',
          sourceId: request._id, description: 'آزادسازی کارسا پس از رد درخواست نقد کردن', actorId,
          entries: [
            { accountCode: 'withdrawal_hold:' + memberId.toString(), currency: 'KARSA', debitMinor: atoms.toString(), creditMinor: '0', memberId: memberId.toString() },
            { accountCode: 'member_wallet:' + memberId.toString(), currency: 'KARSA', debitMinor: '0', creditMinor: atoms.toString(), memberId: memberId.toString() },
          ],
        });
      }
      await this.withdrawals.updateOne({ _id: request._id, status: 'pending' }, {
        $set: { status, reviewNote: note.slice(0, 500), reviewedBy: actorId, reviewedAt: now, updatedAt: now,
          ...(status === 'approved' ? { payoutStatus: 'payout_pending' } : { releasedAt: now }) },
      }, { session });
      await this.auditEvent(session, 'withdrawal.' + status, actorId, request._id.toString(), { note });
      return { id: request._id, status };
    });
  }

  async settleWithdrawal(id: string, actorId: string, trackingCode: string) {
    if (!Types.ObjectId.isValid(id) || !trackingCode.trim() || trackingCode.length > 120) {
      throw new BadRequestException('شناسه درخواست یا کد پیگیری بانکی معتبر نیست.');
    }
    return this.inTransaction(async session => {
      const request = await this.withdrawals.findOne({ _id: new Types.ObjectId(id), status: 'approved', payoutStatus: 'payout_pending' }, { session });
      if (!request) throw new ConflictException('درخواست آماده تسویه پیدا نشد.');
      const memberId = request.memberId as Types.ObjectId;
      const atoms = BigInt(request.amountKarsaAtoms);
      await this.postJournal(session, {
        idempotencyKey: 'withdrawal:redeem:' + request._id.toString(), sourceType: 'withdrawal_settlement',
        sourceId: request._id, description: 'تسویه نقدی کارسا به حساب بانکی مشتری', actorId,
        entries: [
          { accountCode: 'withdrawal_hold:' + memberId.toString(), currency: 'KARSA', debitMinor: atoms.toString(), creditMinor: '0', memberId: memberId.toString() },
          { accountCode: 'karsa_redemption_control', currency: 'KARSA', debitMinor: '0', creditMinor: atoms.toString() },
          { accountCode: 'customer_prepay_liability', currency: 'TOMAN', debitMinor: String(request.amountToman), creditMinor: '0' },
          { accountCode: 'bank_cash', currency: 'TOMAN', debitMinor: '0', creditMinor: String(request.amountToman) },
        ],
      });
      await this.wallets.updateOne({ memberId }, { $inc: { reservedKarsa: -Number(request.amountKarsa) }, $set: { updatedAt: new Date() } }, { session });
      await this.withdrawals.updateOne({ _id: request._id, payoutStatus: 'payout_pending' }, {
        $set: { status: 'paid', payoutStatus: 'paid', bankTrackingCode: trackingCode.trim(), settledBy: actorId, settledAt: new Date(), updatedAt: new Date() },
      }, { session });
      await this.auditEvent(session, 'withdrawal.paid', actorId, request._id.toString(), { trackingCode });
      return { id: request._id, status: 'paid' };
    });
  }

  async proposeRate(actorId: string, input: any) {
    const active = await this.currentRate().catch(() => null);
    const baseRate = active ? Number(active.rateTomanPerKarsha) : Number(input.baseRateToman);
    const adjustmentPercent = input.adjustmentPercent === undefined ? 0 : Number(input.adjustmentPercent);
    if (!Number.isFinite(baseRate) || baseRate <= 0 || !Number.isFinite(adjustmentPercent) || adjustmentPercent < -90 || adjustmentPercent > 500) {
      throw new BadRequestException('مبنای نرخ یا درصد تعدیل معتبر نیست.');
    }
    const suggestedRate = Math.round(baseRate * (1 + adjustmentPercent / 100) * 100) / 100;
    const manualRate = input.rateTomanPerKarsha === undefined ? suggestedRate : Number(input.rateTomanPerKarsha);
    if (!Number.isFinite(manualRate) || manualRate <= 0 || manualRate > 1_000_000_000_000 || Math.round(manualRate * 100) !== manualRate * 100) {
      throw new BadRequestException('نرخ پیشنهادی معتبر نیست.');
    }
    const record = {
      _id: new Types.ObjectId(), version: await this.rates.countDocuments({}) + 1,
      baseRateToman: baseRate, adjustmentPercent, suggestedRateToman: suggestedRate,
      rateTomanPerKarsha: manualRate, currency: 'TOMAN', status: 'proposed',
      formulaVersion: 'carry-forward-adjustment-v1', createdBy: actorId,
      note: String(input.note || '').slice(0, 500), createdAt: new Date(),
    };
    await this.rates.insertOne(record);
    await this.audit.insertOne({ _id: new Types.ObjectId(), event: 'rate.proposed', actorId, targetId: record._id.toString(), createdAt: new Date(), metadata: record });
    return record;
  }

  async approveRate(id: string, actorId: string) {
    if (!Types.ObjectId.isValid(id)) throw new BadRequestException('شناسه نرخ معتبر نیست.');
    return this.inTransaction(async session => {
      const proposed = await this.rates.findOne({ _id: new Types.ObjectId(id), status: 'proposed' }, { session });
      if (!proposed) throw new ConflictException('نرخ پیشنهادی پیدا نشد.');
      await this.rates.updateMany({ status: 'active' }, { $set: { status: 'superseded', supersededAt: new Date() } }, { session });
      await this.rates.updateOne({ _id: proposed._id, status: 'proposed' }, {
        $set: { status: 'active', effectiveFrom: new Date(), approvedBy: actorId, approvedAt: new Date() },
      }, { session });
      await this.auditEvent(session, 'rate.approved', actorId, id, { rateTomanPerKarsha: proposed.rateTomanPerKarsha });
      return this.rates.findOne({ _id: proposed._id }, { session });
    });
  }

  async listRates() { return { items: await this.rates.find({}).sort({ createdAt: -1 }).limit(100).toArray() }; }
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
