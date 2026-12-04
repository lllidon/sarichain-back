import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';
import { KarshaLedgerBaseService } from './karsha-ledger.base';
import { KarshaLedgerPolicyService } from './karsha-ledger-policy.service';
import { KarshaWalletDecayService } from './karsha-wallet-decay.service';
import { addMonthiversary, duplicateKey, PRECISION, roundKarsha } from './karsha-ledger.constants';
import { KarshaCreditOptions, KarshaDebitOptions, KarshaEscrowTransferOptions } from './karsha-ledger.types';

@Injectable()
export class KarshaWalletMutationService extends KarshaLedgerBaseService {
  constructor(
    @InjectConnection() connection: Connection,
    private readonly policyService: KarshaLedgerPolicyService,
    private readonly decayService: KarshaWalletDecayService,
  ) { super(connection); }

  async credit(memberId: string, amount: number, options: KarshaCreditOptions) {
    this.validateAmount(amount);
    if (!options.reason?.trim() || options.reason.length > 300 || !options.idempotencyKey?.trim() || options.idempotencyKey.length > 180) {
      throw new BadRequestException('علت یا شناسه یکتای تراکنش معتبر نیست.');
    }
    const memberObjectId = new Types.ObjectId(memberId);
    await this.decayService.ensureLegacyLot(memberObjectId);
    await this.decayService.applyDueForMember(memberObjectId);
    const policy = await this.policyService.readPolicy();
    try {
      return await this.inTransaction(async session => {
      const existing = await this.ledger.findOne({ idempotencyKey: options.idempotencyKey }, { session });
      if (existing) {
        await this.postFinancialJournal(session, memberObjectId, amount, 'credit', options.idempotencyKey, options.reason.trim(), options.kind || 'credit', options.counterAccountCode);
        return { duplicate: true, transaction: existing };
      }
      const member = await this.members.findOne({ _id: memberObjectId }, { session });
      if (!member) throw new NotFoundException('عضو پیدا نشد.');
      if (member.currencyChangeLock) throw new ConflictException('کیف پول در حال تغییر واحد حساب است؛ کمی بعد دوباره تلاش کنید.');
      if (options.markOnboarding && member.onboardingKarshaAwardedAt) {
        return { duplicate: true, alreadyAwarded: true, balance: Number(member.karshaBalance ?? 0) };
      }
      const now = new Date();
      const lotId = new Types.ObjectId();
      const balance = roundKarsha(Number(member.karshaBalance ?? 0) + amount);
      const decayExempt = member.currencyPreference === 'IRR';
      const update: Record<string, unknown> = { $inc: { karshaBalance: amount }, $set: { updatedAt: now } };
      if (options.markOnboarding) update.$set = { updatedAt: now, onboardingKarshaAwardedAt: now };
      const credited = await this.members.updateOne({ _id: memberObjectId, currencyChangeLock: { $ne: true } }, update, { session });
      if (!credited.modifiedCount) throw new ConflictException('کیف پول در حال تغییر واحد حساب است؛ تراکنش دوباره تلاش شود.');
      try {
        await this.lots.insertOne({ _id: lotId, memberId: memberObjectId, source: options.kind || 'credit',
          originalAmount: amount, remainingAmount: amount, createdAt: now, anchorAt: now, decayPeriods: 0,
          decayExempt, nextDecayAt: decayExempt ? null : addMonthiversary(now, 1),
          status: 'active', createdBy: options.actor || null }, { session });
      } catch (error) {
        await this.members.updateOne({ _id: memberObjectId }, { $inc: { karshaBalance: -amount }, $set: { updatedAt: new Date() } }, { session });
        throw error;
      }
      const transaction = { _id: new Types.ObjectId(), memberId: memberObjectId, lotId, type: options.kind || 'credit',
        amount, balanceAfter: balance, reason: options.reason.trim(), actor: options.actor || null,
        idempotencyKey: options.idempotencyKey, createdAt: now, rateTomanPerKarsha: policy.rateTomanPerKarsha ?? null };
      await this.ledger.insertOne(transaction, { session });
      await this.postFinancialJournal(session, memberObjectId, amount, 'credit', options.idempotencyKey, options.reason.trim(), options.kind || 'credit', options.counterAccountCode);
      return { duplicate: false, transaction, balance };
      });
    } catch (error) {
      if (duplicateKey(error)) {
        const existing = await this.ledger.findOne({ idempotencyKey: options.idempotencyKey });
        if (existing) {
          await this.postFinancialJournal(undefined, memberObjectId, amount, 'credit', options.idempotencyKey, options.reason.trim(), options.kind || 'credit', options.counterAccountCode);
          return { duplicate: true, transaction: existing };
        }
      }
      throw error;
    }
  }

  async debit(memberId: string, amount: number, options: KarshaDebitOptions) {
    this.validateAmount(amount);
    if (!options.reason?.trim() || options.reason.length > 300 || !options.idempotencyKey?.trim() || options.idempotencyKey.length > 180) {
      throw new BadRequestException('علت یا شناسه یکتای تراکنش معتبر نیست.');
    }
    const memberObjectId = new Types.ObjectId(memberId);
    await this.decayService.ensureLegacyLot(memberObjectId);
    await this.decayService.applyDueForMember(memberObjectId);
    const policy = await this.policyService.readPolicy();
    try {
      return await this.inTransaction(async session => {
      const existing = await this.ledger.findOne({ idempotencyKey: options.idempotencyKey }, { session });
      if (existing) {
        await this.postFinancialJournal(session, memberObjectId, amount, 'debit', options.idempotencyKey, options.reason.trim(), options.type || 'debit', options.counterAccountCode);
        return { duplicate: true, transaction: existing };
      }
      const member = await this.members.findOne({ _id: memberObjectId }, { session });
      if (!member) throw new NotFoundException('عضو پیدا نشد.');
      if (member.currencyChangeLock) throw new ConflictException('کیف پول در حال تغییر واحد حساب است؛ کمی بعد دوباره تلاش کنید.');
      const balanceBefore = roundKarsha(Number(member.karshaBalance ?? 0));
      if (balanceBefore + 1 / PRECISION < amount) throw new BadRequestException('موجودی کارسا کافی نیست.');
      let lots = await this.lots.find({ memberId: memberObjectId, remainingAmount: { $gt: 0 } }, { session }).sort({ createdAt: 1, _id: 1 }).toArray();
      const lotBalance = roundKarsha(lots.reduce((sum, lot) => sum + Number(lot.remainingAmount || 0), 0));
      if (Math.abs(lotBalance - balanceBefore) > 1 / PRECISION) {
        throw new ConflictException('موجودی و سهمیه‌های دفتر کل هم‌خوان نیستند؛ ابتدا تطبیق کیف پول انجام دهید.');
      }
      let remaining = amount;
      const allocations: Array<{ lotId: Types.ObjectId; amount: number }> = [];
      for (const lot of lots) {
        if (remaining <= 1 / PRECISION) break;
        const available = Number(lot.remainingAmount || 0);
        const used = roundKarsha(Math.min(available, remaining));
        if (used <= 0) continue;
        const result = await this.lots.updateOne({ _id: lot._id, remainingAmount: available },
          { $set: { remainingAmount: roundKarsha(available - used), status: available - used <= 1 / PRECISION ? 'consumed' : 'active', updatedAt: new Date() } }, { session });
        if (!result.modifiedCount) throw new ConflictException('سهمیه کارسا هم‌زمان تغییر کرده است؛ دوباره تلاش کنید.');
        allocations.push({ lotId: lot._id, amount: used });
        remaining = roundKarsha(remaining - used);
      }
      if (remaining > 1 / PRECISION) throw new ConflictException('تخصیص FIFO کامل نشد؛ موجودی و سهمیه‌ها نیازمند تطبیق هستند.');
      const balanceAfter = roundKarsha(balanceBefore - amount);
      const changed = await this.members.updateOne({ _id: memberObjectId, currencyChangeLock: { $ne: true }, karshaBalance: { $gte: amount } },
        { $inc: { karshaBalance: -amount }, $set: { updatedAt: new Date() } }, { session });
      if (!changed.modifiedCount) throw new ConflictException('موجودی هم‌زمان تغییر کرده است؛ دوباره تلاش کنید.');
      const transaction = { _id: new Types.ObjectId(), memberId: memberObjectId, type: options.type || 'debit',
        amount: -amount, balanceAfter, reason: options.reason.trim(), actor: options.actor || null,
        allocations, idempotencyKey: options.idempotencyKey, createdAt: new Date(),
        rateTomanPerKarsha: policy.rateTomanPerKarsha ?? null };
      await this.ledger.insertOne(transaction, { session });
      await this.postFinancialJournal(session, memberObjectId, amount, 'debit', options.idempotencyKey, options.reason.trim(), options.type || 'debit', options.counterAccountCode);
      return { duplicate: false, transaction, balance: balanceAfter };
      });
    } catch (error) {
      if (duplicateKey(error)) {
        const existing = await this.ledger.findOne({ idempotencyKey: options.idempotencyKey });
        if (existing) {
          await this.postFinancialJournal(undefined, memberObjectId, amount, 'debit', options.idempotencyKey, options.reason.trim(), options.type || 'debit', options.counterAccountCode);
          return { duplicate: true, transaction: existing };
        }
      }
      throw error;
    }
  }

  async transferEscrowToAccount(amount: number, options: KarshaEscrowTransferOptions) {
    this.validateAmount(amount);
    if (!options.fromAccountCode?.trim() || !options.toAccountCode?.trim() ||
        options.fromAccountCode === options.toAccountCode || !options.reason?.trim() ||
        options.reason.length > 300 || !options.idempotencyKey?.trim() || options.idempotencyKey.length > 180) {
      throw new BadRequestException('اطلاعات انتقال حسابداری کارسا معتبر نیست.');
    }
    const journals = this.db.collection<any>('financial_journals');
    const journalEntries = this.db.collection<any>('financial_entries');
    const idempotencyKey = 'legacy-karsha:' + options.idempotencyKey;
    try {
      return await this.inTransaction(async session => {
        const existing = await journals.findOne({ idempotencyKey }, { session });
        if (existing) {
          await this.ensureJournalEntries(existing, session);
          return { duplicate: true, journalId: existing._id };
        }
        const atoms = BigInt(Math.round(amount * PRECISION));
        const now = new Date();
        const journalId = new Types.ObjectId();
        const entries = [
          { _id: new Types.ObjectId(), journalId, lineNo: 1, accountCode: options.fromAccountCode, currency: 'KARSA', debitMinor: atoms.toString(), creditMinor: '0', createdAt: now },
          { _id: new Types.ObjectId(), journalId, lineNo: 2, accountCode: options.toAccountCode, currency: 'KARSA', debitMinor: '0', creditMinor: atoms.toString(), createdAt: now },
        ];
        await journals.insertOne({
          _id: journalId, journalNumber: 'FIN-' + now.getTime() + '-' + journalId.toString().slice(-6),
          idempotencyKey, sourceType: 'marketplace_settlement', sourceId: options.idempotencyKey,
          description: options.reason.trim(), status: 'posted', entries,
          actorId: options.actor || 'system', createdAt: now, postedAt: now,
        }, { session });
        await journalEntries.insertMany(entries, { session, ordered: true });
        return { duplicate: false, journalId };
      });
    } catch (error) {
      if (duplicateKey(error)) {
        const existing = await journals.findOne({ idempotencyKey });
        if (existing) return { duplicate: true, journalId: existing._id };
      }
      throw error;
    }
  }
}
