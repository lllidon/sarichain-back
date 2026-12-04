import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';
import { KarshaLedgerBaseService } from './karsha-ledger.base';
import { KarshaLedgerPolicyService } from './karsha-ledger-policy.service';
import { ANNUAL_DECAY_RATE, addMonthiversary, duplicateKey, monthlyRate, PRECISION, roundKarsha } from './karsha-ledger.constants';

@Injectable()
export class KarshaWalletDecayService extends KarshaLedgerBaseService {
  constructor(
    @InjectConnection() connection: Connection,
    private readonly policyService: KarshaLedgerPolicyService,
  ) { super(connection); }

  async applyDueForMember(memberId: Types.ObjectId) {
    const account = await this.members.findOne({ _id: memberId }, { projection: { currencyPreference: 1, currencyChangeLock: 1 } });
    if (!account || account.currencyPreference === 'IRR' || account.currencyChangeLock) return;
    const now = new Date();
    while (true) {
      const due = await this.lots.findOne({ memberId, status: 'active', remainingAmount: { $gt: 0 }, nextDecayAt: { $lte: now } },
        { sort: { nextDecayAt: 1, createdAt: 1 } });
      if (!due) break;
      const policy = await this.policyService.readPolicy();
      await this.inTransaction(async session => {
        const lot = await this.lots.findOne({ _id: due._id, status: 'active', nextDecayAt: { $lte: now } }, { session });
        if (!lot) return;
        const nextPeriods = Number(lot.decayPeriods || 0) + 1;
        const nextDate = addMonthiversary(new Date(lot.anchorAt || lot.createdAt), nextPeriods);
        const before = roundKarsha(Number(lot.remainingAmount || 0));
        const charge = roundKarsha(before * monthlyRate);
        const after = Math.max(0, roundKarsha(before - charge));
        await this.lots.updateOne({ _id: lot._id, nextDecayAt: lot.nextDecayAt },
          { $set: { remainingAmount: after, decayPeriods: nextPeriods, nextDecayAt: nextDate,
            status: after <= 0 ? 'consumed' : 'active', updatedAt: now } }, { session });
        if (charge > 0) {
          const member = await this.members.findOne({ _id: memberId }, { session });
          if (!member) throw new NotFoundException('عضو پیدا نشد.');
          const memberBalance = roundKarsha(Number(member.karshaBalance || 0));
          if (memberBalance + 1 / PRECISION < charge) throw new ConflictException('موجودی کیف پول با سهمیه کارسا هم‌خوان نیست؛ کاهش ماهانه متوقف شد.');
          const balanceAfter = Math.max(0, roundKarsha(memberBalance - charge));
          await this.members.updateOne({ _id: memberId }, { $set: { karshaBalance: balanceAfter, updatedAt: now } }, { session });
          const idempotencyKey = 'decay:' + lot._id.toString() + ':' + nextPeriods;
          await this.ledger.updateOne({ idempotencyKey }, { $setOnInsert: {
            _id: new Types.ObjectId(), memberId, lotId: lot._id, type: 'decay', amount: -charge,
            balanceAfter, reason: 'کاهش ماهانه کارسا طبق سیاست ۰٫۲ درصد سالانه', actor: 'system',
            idempotencyKey, createdAt: now, rateTomanPerKarsha: policy.rateTomanPerKarsha ?? null,
          } }, { upsert: true, session });
          await this.postFinancialJournal(session, memberId, charge, 'debit', idempotencyKey, 'کاهش ماهانه کارسا طبق سیاست ۰٫۲ درصد سالانه', 'decay');
        }
      });
    }
  }

  async ensureLegacyLot(memberId: Types.ObjectId) {
    const current = await this.members.findOne({ _id: memberId }, { projection: { karshaBalance: 1, currencyPreference: 1 } });
    if (!current || Number(current.karshaBalance ?? 0) <= 0) return;
    const policy = await this.policyService.readPolicy();
    try {
      await this.inTransaction(async session => {
      const member = await this.members.findOne({ _id: memberId }, { session });
      if (!member) return;
      const sum = await this.lots.aggregate(
        [{ $match: { memberId } }, { $group: { _id: null, total: { $sum: '$remainingAmount' } } }],
        { session },
      ).toArray();
      const existing = await this.lots.findOne({ legacyMigrationKey: memberId.toString() }, { session });
      const balance = roundKarsha(Number(member.karshaBalance ?? 0));
      const tracked = roundKarsha(Number(sum[0]?.total ?? 0));
      const difference = roundKarsha(balance - tracked);
      if (difference < -1 / PRECISION) throw new ConflictException('مجموع سهمیه‌های کارسا از موجودی کیف پول بیشتر است؛ تطبیق مدیریتی لازم است.');
      if (difference <= 1 / PRECISION) return;
      const now = new Date();
      const lotId = existing?._id ?? new Types.ObjectId();
      if (existing) {
        await this.lots.updateOne({ _id: existing._id }, { $inc: { originalAmount: difference, remainingAmount: difference },
          $set: { updatedAt: now, status: 'active', ...(member.currencyPreference === 'IRR' ? { decayExempt: true, nextDecayAt: null } : {}) } }, { session });
      } else {
        await this.lots.insertOne({ _id: lotId, memberId, source: 'legacy_migration',
          legacyMigrationKey: memberId.toString(), originalAmount: difference, remainingAmount: difference,
          createdAt: now, anchorAt: now, decayPeriods: 0, decayExempt: member.currencyPreference === 'IRR',
          nextDecayAt: member.currencyPreference === 'IRR' ? null : addMonthiversary(now, 1),
          status: 'active', createdBy: 'system' }, { session });
      }
      await this.ledger.insertOne({ _id: new Types.ObjectId(), memberId, lotId, type: 'migration',
        amount: difference, balanceAfter: balance, reason: 'انتقال موجودی قبلی به دفتر کل کارسا',
        actor: 'system', idempotencyKey: 'legacy-migration:' + memberId.toString() + ':' + now.getTime(),
        createdAt: now, rateTomanPerKarsha: policy.rateTomanPerKarsha ?? null }, { session });
      await this.postFinancialJournal(session, memberId, difference, 'credit', 'legacy-migration:' + memberId.toString(), 'انتقال موجودی قبلی به دفتر کل کارسا', 'migration');
      });
    } catch (error) {
      if (!duplicateKey(error)) throw error;
    }
  }

  async sweepDueLots() {
    const members = await this.members.find({ karshaBalance: { $gt: 0 } }, { projection: { _id: 1 } }).toArray();
    for (const member of members) await this.ensureLegacyLot(member._id);
    const dueMembers = await this.lots.distinct('memberId', { status: 'active', remainingAmount: { $gt: 0 }, nextDecayAt: { $lte: new Date() } });
    for (const memberId of dueMembers) await this.applyDueForMember(memberId);
    return { processedMembers: dueMembers.length };
  }
}
