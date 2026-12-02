import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';
import { FinancialCoreBaseService } from './financial-core.base';
import { ProposeKarshaRateDto } from './dto/propose-karsha-rate.dto';

@Injectable()
export class FinancialRateService extends FinancialCoreBaseService {
  constructor(@InjectConnection() connection: Connection) { super(connection); }

  async proposeRate(actorId: string, input: ProposeKarshaRateDto) {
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
}
