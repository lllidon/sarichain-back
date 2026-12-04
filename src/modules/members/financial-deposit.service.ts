import { BadRequestException, ConflictException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';
import { FinancialCoreBaseService, KARSA_SCALE, MAX_TOMAN } from './financial-core.base';
import { DepositMethod } from './financial-core.types';
import { CreateFinancialDepositDto } from './dto/create-financial-deposit.dto';

@Injectable()
export class FinancialDepositService extends FinancialCoreBaseService {
  constructor(@InjectConnection() connection: Connection) { super(connection); }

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
    const member = await this.members.findOne({ _id: id }, { projection: { karshaBalance: 1, currencyPreference: 1 } });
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
      equivalentRial: rate ? Math.ceil(balance * Number(rate.rateTomanPerKarsha) * 10) : null,
      currencyPreference: member.currencyPreference || 'KARSA',
      pendingWithdrawalKarsa: Number(pending[0]?.amount || 0), currency: 'TOMAN',
    };
  }

  async createDeposit(memberId: string, input: CreateFinancialDepositDto, idempotencyKey: string) {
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
}
