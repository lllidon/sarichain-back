import { Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';
import { FinancialCoreBaseService } from './financial-core.base';

@Injectable()
export class FinancialAdminService extends FinancialCoreBaseService {
  constructor(@InjectConnection() connection: Connection) { super(connection); }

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
}
