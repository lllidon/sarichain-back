import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection } from 'mongoose';
import { KarshaLedgerBaseService } from './karsha-ledger.base';
import { ANNUAL_DECAY_RATE, monthlyRate } from './karsha-ledger.constants';
import { UpdateKarshaPolicyDto } from './dto/update-karsha-policy.dto';

@Injectable()
export class KarshaLedgerPolicyService extends KarshaLedgerBaseService {
  constructor(@InjectConnection() connection: Connection) { super(connection); }

  async readPolicy() {
    await this.policies.updateOne({ _id: 'default' }, { $setOnInsert: {
      _id: 'default', annualDecayRate: ANNUAL_DECAY_RATE, monthlyDecayRate: monthlyRate,
      rateTomanPerKarsha: 100_000, currency: 'TOMAN', createdAt: new Date(),
    } }, { upsert: true });
    // Establish the agreed default conversion without overwriting an explicitly configured rate.
    await this.policies.updateOne(
      { _id: 'default', $or: [{ rateTomanPerKarsha: null }, { rateTomanPerKarsha: { $exists: false } }] },
      { $set: { rateTomanPerKarsha: 100_000, currency: 'TOMAN', updatedAt: new Date() } },
    );
    const policy = await this.policies.findOne({ _id: 'default' });
    return { ...policy, annualDecayRate: ANNUAL_DECAY_RATE, monthlyDecayRate: monthlyRate };
  }

  async savePolicy(input: UpdateKarshaPolicyDto) {
    if (input.rateTomanPerKarsha !== undefined &&
      input.rateTomanPerKarsha !== null &&
      (!Number.isFinite(input.rateTomanPerKarsha) || input.rateTomanPerKarsha <= 0 || input.rateTomanPerKarsha > 1_000_000_000_000)) {
      throw new BadRequestException('نرخ هر کارسا باید عددی مثبت و معتبر به تومان باشد.');
    }
    const now = new Date();
    const fields: Record<string, unknown> = { annualDecayRate: ANNUAL_DECAY_RATE, monthlyDecayRate: monthlyRate, updatedAt: now };
    if (input.rateTomanPerKarsha !== undefined) fields.rateTomanPerKarsha = input.rateTomanPerKarsha;
    await this.policies.updateOne({ _id: 'default' }, { $set: fields, $setOnInsert: { createdAt: now, currency: 'TOMAN' } }, { upsert: true });
    return this.readPolicy();
  }
}
