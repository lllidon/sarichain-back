import { Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';
import { KarshaLedgerBaseService } from './karsha-ledger.base';
import { KarshaLedgerPolicyService } from './karsha-ledger-policy.service';
import { KarshaWalletDecayService } from './karsha-wallet-decay.service';
import { ANNUAL_DECAY_RATE, monthlyRate, roundKarsha } from './karsha-ledger.constants';
import { KarshaLedgerQuery } from './karsha-ledger.types';

@Injectable()
export class KarshaLedgerQueryService extends KarshaLedgerBaseService {
  constructor(
    @InjectConnection() connection: Connection,
    private readonly policyService: KarshaLedgerPolicyService,
    private readonly decayService: KarshaWalletDecayService,
  ) { super(connection); }

  async summary(memberId: string) {
    const id = new Types.ObjectId(memberId);
    await this.decayService.ensureLegacyLot(id);
    await this.decayService.applyDueForMember(id);
    const [member, policy, lots, transactions] = await Promise.all([
      this.members.findOne({ _id: id }, { projection: { karshaBalance: 1, currencyPreference: 1, onboardingKarshaAwardedAt: 1 } }),
      this.policyService.readPolicy(),
      this.lots.find({ memberId: id, remainingAmount: { $gt: 0 } }).sort({ createdAt: 1 }).toArray(),
      this.ledger.find({ memberId: id }).sort({ createdAt: -1, _id: -1 }).limit(20).toArray(),
    ]);
    const decayLots = lots.filter(lot => lot.nextDecayAt);
    const balance = Number(member?.karshaBalance ?? 0);
    const rateTomanPerKarsha = policy.rateTomanPerKarsha ?? null;
    const currencyPreference = member?.currencyPreference || 'KARSA';
    return { balance, currencyPreference, rateTomanPerKarsha,
      equivalentToman: rateTomanPerKarsha == null ? null : roundKarsha(balance * rateTomanPerKarsha),
      equivalentRial: rateTomanPerKarsha == null ? null : Math.ceil(balance * rateTomanPerKarsha * 10),
      annualDecayRate: currencyPreference === 'IRR' ? 0 : ANNUAL_DECAY_RATE,
      monthlyDecayRate: currencyPreference === 'IRR' ? 0 : monthlyRate, nextDecayAt: decayLots.length ? decayLots.reduce((min, lot) =>
        !min || new Date(lot.nextDecayAt) < new Date(min) ? lot.nextDecayAt : min, null as Date | null) : null,
      lots: lots.map(lot => ({ id: lot._id, source: lot.source, originalAmount: lot.originalAmount,
        remainingAmount: lot.remainingAmount, createdAt: lot.createdAt, nextDecayAt: lot.nextDecayAt })),
      transactions, onboardingKarshaAwarded: Boolean(member?.onboardingKarshaAwardedAt) };
  }

  async listTransactions(memberId: string, page = 1, limit = 20) {
    const id = new Types.ObjectId(memberId);
    await this.decayService.ensureLegacyLot(id);
    await this.decayService.applyDueForMember(id);
    const [items, total] = await Promise.all([
      this.ledger.find({ memberId: id }).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).toArray(),
      this.ledger.countDocuments({ memberId: id }),
    ]);
    return { items, total, page, limit };
  }

  async adminLedger(query: KarshaLedgerQuery) {
    await this.decayService.sweepDueLots();
    const filter = query.memberId && Types.ObjectId.isValid(query.memberId) ? { memberId: new Types.ObjectId(query.memberId) } : {};
    const page = query.page ?? 1, limit = query.limit ?? 20;
    const [items, total] = await Promise.all([
      this.ledger.aggregate([{ $match: filter }, { $sort: { createdAt: -1, _id: -1 } },
        { $skip: (page - 1) * limit }, { $limit: limit },
        { $lookup: { from: 'members', localField: 'memberId', foreignField: '_id', as: 'member' } },
        { $unwind: { path: '$member', preserveNullAndEmptyArrays: true } },
        { $project: { memberId: 1, type: 1, amount: 1, balanceAfter: 1, reason: 1, actor: 1, createdAt: 1,
          allocations: 1, rateTomanPerKarsha: 1, 'member.fullName': 1, 'member.phone': 1, 'member.organization': 1 } },
      ]).toArray(),
      this.ledger.countDocuments(filter),
    ]);
    return { items, total, page, limit };
  }
}
