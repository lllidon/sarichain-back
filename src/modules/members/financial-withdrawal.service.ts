import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';
import { FinancialCoreBaseService, KARSA_SCALE } from './financial-core.base';
import { CreateFinancialWithdrawalDto } from './dto/create-financial-withdrawal.dto';

@Injectable()
export class FinancialWithdrawalService extends FinancialCoreBaseService {
  constructor(@InjectConnection() connection: Connection) { super(connection); }

  async createWithdrawal(memberId: string, input: CreateFinancialWithdrawalDto, idempotencyKey: string) {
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
      if (member.currencyChangeLock) throw new ConflictException('کیف پول در حال تغییر واحد حساب است؛ کمی بعد دوباره تلاش کنید.');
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
      const debited = await this.members.updateOne({ _id: memberObjectId, currencyChangeLock: { $ne: true }, karshaBalance: { $gte: amount } }, {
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

  async reviewWithdrawal(id: string, actorId: string, status: 'approved' | 'rejected', note = '') {
    if (!Types.ObjectId.isValid(id)) throw new BadRequestException('شناسه درخواست معتبر نیست.');
    return this.inTransaction(async session => {
      const request = await this.withdrawals.findOne({ _id: new Types.ObjectId(id), status: 'pending' }, { session });
      if (!request) throw new ConflictException('درخواست برداشت در انتظار بررسی پیدا نشد.');
      const now = new Date();
      if (status === 'rejected') {
        const memberId = request.memberId as Types.ObjectId;
        const amount = Number(request.amountKarsa);
        const memberBeforeRelease = await this.members.findOne({ _id: memberId }, { session });
        if (!memberBeforeRelease) throw new ConflictException('کیف پول مشتری پیدا نشد.');
        if (memberBeforeRelease.currencyChangeLock) throw new ConflictException('کیف پول در حال تغییر واحد حساب است؛ بررسی برداشت را دوباره تلاش کنید.');
        const released = await this.members.updateOne({ _id: memberId, currencyChangeLock: { $ne: true } }, { $inc: { karshaBalance: amount }, $set: { updatedAt: now } }, { session });
        if (!released.modifiedCount) throw new ConflictException('کیف پول هم‌زمان در حال تغییر است؛ بررسی برداشت را دوباره تلاش کنید.');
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
}
