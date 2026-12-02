import { Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';
import { createHash } from 'node:crypto';
import { allocateDriverCost } from './calculations/driver-cost-allocation';
import { roundKar } from './calculations/logistics-calculations';
import { Cargo, LogisticsPolicy, Point } from './logistics.types';

@Injectable()
export class LogisticsBatchService {
  constructor(@InjectConnection() private readonly connection: Connection) {}

  private get db() { return this.connection.db!; }
  private get shipments() { return this.db.collection<any>('logistics_shipments'); }

  async createBatch(group: Cargo[], policy: LogisticsPolicy): Promise<boolean> {
    const selected = group.slice(0, policy.aggregation.maxOrders);
    if (selected.length < policy.aggregation.minOrders) return false;
    // Do not consolidate a route whose province pair is unknown; otherwise a cross-province
    // shipment could accidentally bypass the interprovincial minimums.
    if (selected.some(item => !item.originProvince || !item.destinationProvince)) return false;
    const interprovincial = selected.some(item => item.originProvince !== item.destinationProvince);
    if (interprovincial) {
      if (!policy.interprovincial.enabled || selected.length < policy.interprovincial.minOrders) return false;
      const weight = selected.reduce((sum, item) => sum + item.weightKg, 0);
      const volume = selected.reduce((sum, item) => sum + item.volumeM3, 0);
      if (weight < policy.interprovincial.minWeightKg || volume < policy.interprovincial.minVolumeM3) return false;
      if (selected.some(item => item.originProvince !== selected[0].originProvince ||
          item.destinationProvince !== selected[0].destinationProvince)) return false;
    }
    const orderIds = selected.map(item => item.orderId).sort();
    const batchBaseKey = createHash('sha256').update(orderIds.join(':') + ':v' + policy.version).digest('hex');
    const previousAttempt = await this.shipments.find({ batchBaseKey }).sort({ attempt: -1 }).limit(1).next();
    if (previousAttempt && ['offered', 'accepting', 'assigned'].includes(previousAttempt.status)) return false;
    const attempt = Number(previousAttempt?.attempt ?? 0) + 1;
    const batchKey = createHash('sha256').update(batchBaseKey + ':attempt:' + attempt).digest('hex');
    const totalFee = roundKar(selected.reduce((sum, item) => sum + item.deliveryFeeKar, 0));
    const driverCost = roundKar(totalFee * policy.aggregation.driverCostRatio);
    const savings = roundKar(totalFee - driverCost);
    if (driverCost <= 0 || savings < policy.aggregation.minSavingsKar) return false;
    const allocations = allocateDriverCost(selected.map(item => ({
      orderId: item.orderId, feeKar: item.deliveryFeeKar, weightKg: item.billableWeightKg,
    })), driverCost);
    const pickupMap = new Map<string, Point>();
    const destinationMap = new Map<string, Point>();
    for (const item of selected) {
      for (const point of item.pickups) pickupMap.set([point.latitude, point.longitude].join(':'), point);
      destinationMap.set([item.destination.latitude, item.destination.longitude].join(':'), item.destination);
    }
    const totalWeightKg = roundKar(selected.reduce((sum, item) => sum + item.weightKg, 0));
    const totalVolumeM3 = roundKar(selected.reduce((sum, item) => sum + item.volumeM3, 0));
    const totalBillableWeightKg = roundKar(selected.reduce((sum, item) => sum + item.billableWeightKg, 0));
    const orderWeights = Object.fromEntries(selected.map(item => [item.orderId, item.billableWeightKg]));
    if (pickupMap.size > policy.aggregation.maxPickupStops || destinationMap.size > policy.aggregation.maxDropoffStops) return false;
    const now = new Date();
    const shipmentId = new Types.ObjectId();
    const document = {
      _id: shipmentId, batchKey, batchBaseKey, attempt, status: 'offered', orderIds,
      orderAllocations: allocations, orderWeights,
      totalWeightKg, totalVolumeM3, totalBillableWeightKg,
      pickups: [...pickupMap.values()], destinations: [...destinationMap.values()],
      destination: selected[0].destination,
      pickupText: selected.map(item => item.pickupText).join(' '),
      destinationText: selected.map(item => item.destinationText).join(' '),
      refrigerated: selected.some(item => item.refrigerated),
      fragile: selected.some(item => item.fragile),
      temperatureBand: selected[0].temperatureBand,
      financials: {
        currency: 'KAR', customerFreightTotalKar: totalFee,
        driverPayoutTotalKar: driverCost, platformLogisticsMarginKar: savings,
        driverCostRatio: policy.aggregation.driverCostRatio,
        allocationBasis: 'chargeable_weight', savingsRecipient: 'platform',
      },
      policyVersion: policy.version, createdAt: now,
      expiresAt: new Date(now.getTime() + policy.aggregation.maxOfferMinutes * 60_000),
      schemaVersion: 1,
    };
    try {
      await this.shipments.insertOne(document);
    } catch (error: any) {
      if (error?.code === 11000) return false;
      throw error;
    }
    await this.db.collection<any>('logistics_events').updateOne(
      { _id: String(shipmentId) + ':created' },
      { $setOnInsert: { shipmentId, type: 'shipment.created', occurredAt: now,
        payload: { orderIds, orderCount: orderIds.length, batchKey }, schemaVersion: 1 } }, { upsert: true },
    );
    return true;
  }
}
