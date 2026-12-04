import { Injectable, Logger } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection } from 'mongoose';
import { randomUUID } from 'node:crypto';
import { LogisticsBatchService } from './logistics-batch.service';
import { LogisticsCargoService } from './logistics-cargo.service';
import { LogisticsPolicyService } from './logistics-policy.service';
import { distanceKm } from './calculations/logistics-calculations';
import { Cargo } from './logistics.types';

@Injectable()
export class LogisticsBatchingService {
  private readonly logger = new Logger(LogisticsBatchingService.name);
  private readonly workerId = randomUUID();

  constructor(
    @InjectConnection() private readonly connection: Connection,
    private readonly policyService: LogisticsPolicyService,
    private readonly cargoService: LogisticsCargoService,
    private readonly batchService: LogisticsBatchService,
  ) {}

  private get db() { return this.connection.db!; }
  private get orders() { return this.db.collection<any>('orders'); }
  private get shipments() { return this.db.collection<any>('logistics_shipments'); }

  private async acquireWorkerLease() {
    const now = new Date();
    try {
      const result = await this.db.collection<any>('logistics_worker_leases').updateOne(
        { _id: 'batching', $or: [{ leaseUntil: { $lte: now } }, { ownerId: this.workerId }] },
        { $set: { ownerId: this.workerId, leaseUntil: new Date(now.getTime() + 55_000), updatedAt: now } },
        { upsert: true },
      );
      return result.matchedCount === 1 || result.upsertedCount === 1;
    } catch { return false; }
  }

  private async recoverStaleAcceptances() {
    const cutoff = new Date(Date.now() - 120_000);
    const stale = await this.shipments.find({ status: 'accepting', acceptingAt: { $lte: cutoff } }).limit(50).toArray();
    for (const shipment of stale) {
      const orderIds = (shipment.orderIds ?? []) as string[];
      const rows = await this.orders.find({ _id: { $in: orderIds } }).toArray();
      const allAssigned = rows.length === orderIds.length && rows.every(order =>
        order.status === 'driver_assigned' &&
        String(order.delivery?.driverId) === String(shipment.assignedDriverId) &&
        String(order.logistics?.shipmentId) === String(shipment._id));
      if (allAssigned) {
        await this.shipments.updateOne({ _id: shipment._id, status: 'accepting' },
          { $set: { status: 'assigned', acceptedAt: shipment.acceptingAt ?? new Date(), recoveredAt: new Date(), updatedAt: new Date() } });
        continue;
      }
      const rollback = rows.filter(order =>
        order.status === 'driver_assigned' &&
        String(order.delivery?.driverId) === String(shipment.assignedDriverId) &&
        String(order.logistics?.shipmentId) === String(shipment._id));
      for (const order of rollback) {
        const orderId = String(order._id);
        await this.orders.updateOne({ _id: order._id, status: 'driver_assigned', 'logistics.shipmentId': shipment._id },
          { $set: { status: 'ready_for_pickup', updatedAt: new Date() },
            $unset: { 'delivery.driverId': '', 'delivery.driverName': '', 'delivery.loadingDate': '',
              'delivery.loadingSlot': '', 'delivery.driverAcceptedAt': '', logistics: '' } });
        await this.db.collection<any>('orderMeta').updateOne({ _id: orderId },
          { $set: { 'shipping.status': 'pending', updatedAt: new Date() }, $unset: { 'shipping.driverId': '' } });
        await this.db.collection<any>('orderEvents').deleteOne({ _id: orderId + ':driver-assigned' });
      }
      await this.db.collection<any>('logistics_order_locks').deleteMany({ shipmentId: shipment._id });
      await this.shipments.updateOne({ _id: shipment._id, status: 'accepting' },
        { $set: { status: 'offered', recoveredAt: new Date(), lastAcceptanceError: 'Recovered incomplete acceptance after worker restart', updatedAt: new Date() },
          $unset: { assignedDriverId: '', driverName: '', vehicleType: '', vehicleModel: '',
            vehicleCapacityKg: '', vehicleCapacityM3: '', loadingDate: '', loadingSlot: '', acceptingAt: '' } });
      this.logger.warn('Recovered incomplete consolidated shipment acceptance: ' + String(shipment._id));
    }
  }

  async runBatching() {
    const policy = await this.policyService.getPolicy();
    if (!policy.enabled || !policy.aggregation.enabled || !(await this.acquireWorkerLease())) return { created: 0 };
    let created = 0;
    try {
      await this.recoverStaleAcceptances();
      const now = new Date();
      await this.shipments.updateMany({ status: 'offered', expiresAt: { $lte: now } },
        { $set: { status: 'expired', expiredAt: now, updatedAt: now } });
      const [orders, activeShipments, locks] = await Promise.all([
        this.orders.find({ status: 'ready_for_pickup', 'delivery.driverId': { $exists: false },
          'delivery.method': { $ne: 'pickup_at_farm' } })
          .sort({ logisticsBatchScanAt: 1, createdAt: 1 }).limit(200).toArray(),
        this.shipments.find({ status: 'offered', expiresAt: { $gt: now } }, { projection: { orderIds: 1 } }).toArray(),
        this.db.collection<any>('logistics_order_locks').find({}, { projection: { _id: 1 } }).toArray(),
      ]);
      if (orders.length) {
        await this.orders.updateMany(
          { _id: { $in: orders.map(order => order._id) }, status: 'ready_for_pickup' },
          { $set: { logisticsBatchScanAt: now } },
        );
      }
      const occupied = new Set([...activeShipments.flatMap(shipment => shipment.orderIds ?? []), ...locks.map(lock => String(lock._id))]);
      const ids = orders.map(order => String(order._id)).filter(id => !occupied.has(id));
      if (!ids.length) return { created };
      const paid = await this.db.collection<any>('orderMeta').find({
        _id: { $in: ids }, 'payment.status': 'paid', 'payment.settlementStatus': 'held',
        'payment.escrowAccountCode': { $type: 'string' },
      }, { projection: { _id: 1 } }).toArray();
      const paidIds = new Set(paid.map(row => String(row._id)));
      const candidates: Cargo[] = [];
      for (const order of orders) {
        if (!paidIds.has(String(order._id)) || occupied.has(String(order._id))) continue;
        const cargo = await this.cargoService.cargoForOrder(order);
        if (cargo) candidates.push(cargo);
      }
      const remaining = new Set(candidates.map(item => item.orderId));
      while (remaining.size >= policy.aggregation.minOrders) {
        const firstId = remaining.values().next().value as string;
        const anchor = candidates.find(item => item.orderId === firstId)!;
        const group: Cargo[] = [anchor];
        remaining.delete(firstId);
        for (const candidate of candidates) {
          if (!remaining.has(candidate.orderId) || group.length >= policy.aggregation.maxOrders) continue;
          if (candidate.refrigerated !== anchor.refrigerated || candidate.temperatureBand !== anchor.temperatureBand) continue;
          if (candidate.originProvince !== anchor.originProvince || candidate.destinationProvince !== anchor.destinationProvince) continue;
          if (distanceKm(anchor.pickups[0], candidate.pickups[0]) > policy.aggregation.pickupRadiusKm) continue;
          if (distanceKm(anchor.destination, candidate.destination) > policy.aggregation.destinationRadiusKm) continue;
          group.push(candidate);
          remaining.delete(candidate.orderId);
        }
        if (group.length >= policy.aggregation.minOrders && await this.batchService.createBatch(group, policy)) created++;
      }
      return { created };
    } catch (error) {
      this.logger.error('Logistics batching worker failed', error instanceof Error ? error.stack : String(error));
      throw error;
    } finally {
      await this.db.collection<any>('logistics_worker_leases').updateOne(
        { _id: 'batching', ownerId: this.workerId }, { $set: { leaseUntil: new Date(0), updatedAt: new Date() } },
      ).catch(() => undefined);
    }
  }
}
