import { ConflictException, Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection } from 'mongoose';
import { DEFAULT_LOGISTICS_POLICY } from './logistics.constants';
import { UpdateLogisticsPolicyDto } from './dto/update-logistics-policy.dto';
import { LogisticsPolicy, VehicleRule } from './logistics.types';

@Injectable()
export class LogisticsPolicyService {
  constructor(@InjectConnection() private readonly connection: Connection) {}

  private get db() { return this.connection.db!; }

  async getPolicy(): Promise<LogisticsPolicy> {
    await this.db.collection<LogisticsPolicy>('logistics_policies').updateOne(
      { _id: 'default' }, { $setOnInsert: { ...DEFAULT_LOGISTICS_POLICY, createdAt: new Date() } }, { upsert: true },
    );
    const stored = await this.db.collection<any>('logistics_policies').findOne({ _id: 'default' });
    return {
      ...DEFAULT_LOGISTICS_POLICY,
      ...stored,
      vehicleRules: Object.fromEntries(Object.entries(DEFAULT_LOGISTICS_POLICY.vehicleRules).map(([type, rule]) => [
        type, { ...rule, ...(stored?.vehicleRules?.[type] ?? {}) },
      ])) as LogisticsPolicy['vehicleRules'],
      aggregation: { ...DEFAULT_LOGISTICS_POLICY.aggregation, ...(stored?.aggregation ?? {}) },
      interprovincial: { ...DEFAULT_LOGISTICS_POLICY.interprovincial, ...(stored?.interprovincial ?? {}) },
      financial: { ...DEFAULT_LOGISTICS_POLICY.financial, ...(stored?.financial ?? {}) },
    };
  }

  async updatePolicy(input: UpdateLogisticsPolicyDto): Promise<LogisticsPolicy> {
    const current = await this.getPolicy();
    const next = structuredClone(current);
    if (typeof input.enabled === 'boolean') next.enabled = input.enabled;
    if (input.aggregation !== undefined) {
      if (!input.aggregation || typeof input.aggregation !== 'object' || Array.isArray(input.aggregation)) {
        throw new ConflictException('تنظیمات تجمیع معتبر نیست.');
      }
      const numericRanges: Record<string, [number, number]> = {
        scanIntervalSeconds: [15, 3600], minOrders: [2, 100], maxOrders: [2, 100],
        pickupRadiusKm: [0.1, 200], destinationRadiusKm: [0.1, 500],
        maxOfferMinutes: [1, 1440], minSavingsKar: [0, 1000000],
        driverCostRatio: [0.01, 1], maxPickupStops: [1, 100], maxDropoffStops: [1, 100],
      };
      for (const [key, value] of Object.entries(input.aggregation)) {
        if (key === 'enabled') {
          if (typeof value !== 'boolean') throw new ConflictException('وضعیت تجمیع باید روشن یا خاموش باشد.');
          next.aggregation.enabled = value;
          continue;
        }
        const range = numericRanges[key];
        if (!range || typeof value !== 'number' || !Number.isFinite(value) || value < range[0] || value > range[1]) {
          throw new ConflictException('مقدار تنظیم تجمیع معتبر نیست: ' + key);
        }
        (next.aggregation as any)[key] = value;
      }
      if (next.aggregation.minOrders > next.aggregation.maxOrders) {
        throw new ConflictException('حداقل تعداد سفارش نمی‌تواند از حداکثر بیشتر باشد.');
      }
    }
    if (input.interprovincial !== undefined) {
      if (!input.interprovincial || typeof input.interprovincial !== 'object' || Array.isArray(input.interprovincial)) {
        throw new ConflictException('تنظیمات حمل بین‌استانی معتبر نیست.');
      }
      for (const [key, value] of Object.entries(input.interprovincial)) {
        if (key === 'enabled') {
          if (typeof value !== 'boolean') throw new ConflictException('وضعیت حمل بین‌استانی معتبر نیست.');
          next.interprovincial.enabled = value;
          continue;
        }
        const ranges: Record<string, [number, number]> = {
          minOrders: [2, 100], minWeightKg: [0, 1000000], minVolumeM3: [0, 10000], maxWaitHours: [1, 720],
        };
        const range = ranges[key];
        if (!range || typeof value !== 'number' || !Number.isFinite(value) || value < range[0] || value > range[1]) {
          throw new ConflictException('مقدار تنظیم حمل بین‌استانی معتبر نیست: ' + key);
        }
        (next.interprovincial as any)[key] = value;
      }
    }
    if (next.interprovincial.minOrders < next.aggregation.minOrders ||
        next.interprovincial.minOrders > next.aggregation.maxOrders) {
      throw new ConflictException('حداقل سفارش حمل بین‌استانی باید بین حداقل و حداکثر تعداد سفارش در تجمیع باشد.');
    }
    if (input.vehicleRules !== undefined) {
      if (!input.vehicleRules || typeof input.vehicleRules !== 'object' || Array.isArray(input.vehicleRules)) {
        throw new ConflictException('قواعد ناوگان معتبر نیست.');
      }
      for (const [type, values] of Object.entries(input.vehicleRules)) {
        if (!(type in next.vehicleRules) || !values || typeof values !== 'object' || Array.isArray(values)) {
          throw new ConflictException('نوع وسیله یا قواعد آن معتبر نیست.');
        }
        const rule = (next.vehicleRules as any)[type] as VehicleRule;
        for (const [key, value] of Object.entries(values as Record<string, unknown>)) {
          if (['allowSingleOrder', 'allowConsolidated', 'supportsRefrigeration', 'supportsFragile'].includes(key)) {
            if (typeof value !== 'boolean') throw new ConflictException('مقدار قاعده ناوگان معتبر نیست.');
            (rule as any)[key] = value;
          } else if (['minBillableWeightKg', 'minFillRatio', 'maxStops', 'defaultCapacityM3', 'singleFallbackAfterMinutes'].includes(key)) {
            const ranges: Record<string, [number, number]> = {
              minBillableWeightKg: [0, 1_000_000], minFillRatio: [0, 1],
              maxStops: [1, 100], defaultCapacityM3: [0.01, 10_000],
              singleFallbackAfterMinutes: [0, 10_080],
            };
            const range = ranges[key];
            if (typeof value !== 'number' || !Number.isFinite(value) || value < range[0] || value > range[1] ||
                (['maxStops', 'singleFallbackAfterMinutes'].includes(key) && !Number.isInteger(value))) {
              throw new ConflictException('مقدار قاعده ناوگان معتبر نیست: ' + key);
            }
            (rule as any)[key] = value;
          } else {
            throw new ConflictException('فیلد ناشناخته در قواعد ناوگان: ' + key);
          }
        }
      }
    }
    next.version = current.version + 1;
    next.updatedAt = new Date();
    await this.db.collection<any>('logistics_policies').updateOne(
      { _id: 'default', version: current.version },
      { $set: { enabled: next.enabled, version: next.version, vehicleRules: next.vehicleRules,
        aggregation: next.aggregation, financial: next.financial, updatedAt: next.updatedAt } },
    );
    return this.getPolicy();
  }
}
