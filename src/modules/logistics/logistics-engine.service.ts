import { ConflictException, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';
import { randomUUID } from 'node:crypto';
import { LogisticsBatchService } from './logistics-batch.service';
import { LogisticsCargoService } from './logistics-cargo.service';
import { LogisticsPolicyService } from './logistics-policy.service';
import { LogisticsVehicleMatcherService } from './logistics-vehicle-matcher.service';
import { distanceKm, roundKar } from './calculations/logistics-calculations';
import { UpdateLogisticsPolicyDto } from './dto/update-logistics-policy.dto';
import { Cargo, LogisticsPolicy, LogisticsVehicleType } from './logistics.types';

@Injectable()
export class LogisticsEngineService implements OnModuleInit {
  private readonly logger = new Logger(LogisticsEngineService.name);
  private readonly workerId = randomUUID();

  constructor(
    @InjectConnection() private readonly connection: Connection,
    private readonly policyService: LogisticsPolicyService,
    private readonly cargoService: LogisticsCargoService,
    private readonly vehicleMatcher: LogisticsVehicleMatcherService,
    private readonly batchService: LogisticsBatchService,
  ) {}

  async getPolicy(): Promise<LogisticsPolicy> {
    return this.policyService.getPolicy();
  }

  async updatePolicy(input: UpdateLogisticsPolicyDto): Promise<LogisticsPolicy> {
    return this.policyService.updatePolicy(input);
  }

  private get db() { return this.connection.db!; }
  private get orders() { return this.db.collection<any>('orders'); }
  private get shipments() { return this.db.collection<any>('logistics_shipments'); }

  async onModuleInit() {
    await this.ensureIndexes();
    await this.getPolicy();
  }

  async ensureIndexes() {
    await Promise.all([
      this.shipments.createIndex({ batchKey: 1 }, { unique: true, name: 'uq_logistics_shipment_batch' }),
      this.shipments.createIndex({ batchBaseKey: 1, attempt: -1 }, { name: 'ix_logistics_shipments_batch_attempt' }),
      this.shipments.createIndex({ status: 1, createdAt: -1 }, { name: 'ix_logistics_shipments_status_created' }),
      this.shipments.createIndex({ assignedDriverId: 1, status: 1 }, { name: 'ix_logistics_shipments_driver_status' }),
      this.shipments.createIndex({ orderIds: 1, status: 1 }, { name: 'ix_logistics_shipments_orders' }),
      this.orders.createIndex({ status: 1, logisticsBatchScanAt: 1, createdAt: 1 }, { name: 'ix_logistics_batch_scan_rotation' }),
      this.db.collection<any>('logistics_order_locks').createIndex({ shipmentId: 1 }, { name: 'ix_logistics_order_locks_shipment' }),
      this.db.collection<any>('logistics_events').createIndex({ shipmentId: 1, occurredAt: 1 }, { name: 'ix_logistics_events_timeline' }),
    ]);
  }

  async assertSingleOrderEligible(driverId: Types.ObjectId, orderId: string) {
    const policy = await this.getPolicy();
    const order = await this.orders.findOne({
      _id: orderId,
      $or: [
        { status: 'ready_for_pickup', 'delivery.driverId': { $exists: false } },
        { status: 'driver_assigned', 'delivery.driverId': driverId, 'logistics.mode': 'single' },
      ],
    });
    if (!order) throw new ConflictException('این سفارش دیگر برای پذیرش در دسترس نیست.');
    if (order.delivery?.method === 'pickup_at_farm') {
      throw new ConflictException('این سفارش برای دریافت حضوری از محل تولیدکننده است و به راننده واگذار نمی‌شود.');
    }
    const alreadyAssigned = order.status === 'driver_assigned' && String(order.delivery?.driverId) === String(driverId);
    if (!policy.enabled && !alreadyAssigned) throw new ConflictException('موتور لجستیک موقتاً غیرفعال است.');
    if (!alreadyAssigned) {
      const activeBatch = await this.shipments.findOne({
        status: 'offered', expiresAt: { $gt: new Date() }, orderIds: orderId,
      }, { projection: { _id: 1 } });
      if (activeBatch) throw new ConflictException('این سفارش در یک محموله تجمیعی فعال قرار دارد و به‌صورت تکی قابل پذیرش نیست.');
    }
    const cargo = await this.cargoService.cargoForOrder(order);
    if (!cargo) throw new ConflictException('اطلاعات وزن، حجم یا موقعیت سفارش برای تخصیص حمل کامل نیست.');
    const member = await this.members.findOne({ _id: driverId }, { projection: { vehicle: 1 } });
    const vehicle = await this.vehicles.findOne({ memberId: driverId });
    const type = String((vehicle ?? member?.vehicle)?.type ?? '') as LogisticsVehicleType;
    const rule = policy.vehicleRules[type];
    if (!rule) throw new ConflictException('نوع وسیله نقلیه شما در سیاست لجستیک تعریف نشده است.');
    const ageMinutes = Math.max(0, (Date.now() - cargo.createdAt.getTime()) / 60000);
    const interprovincial = Boolean(cargo.originProvince && cargo.destinationProvince && cargo.originProvince !== cargo.destinationProvince);
    const fallbackMinutes = interprovincial && policy.interprovincial.enabled && policy.aggregation.enabled
      ? policy.interprovincial.maxWaitHours * 60 : rule.singleFallbackAfterMinutes;
    if (!alreadyAssigned && ageMinutes < fallbackMinutes) {
      throw new ConflictException('این سفارش در حال بررسی برای تجمیع است و هنوز نوبت پیشنهاد تکی آن نرسیده است.');
    }
    const match = await this.vehicleMatcher.vehicleFor(driverId, cargo, policy, 'single');
    if (!match) throw new ConflictException('نوع وسیله، ظرفیت یا محدوده فعالیت شما برای این سفارش مناسب نیست.');
    return { ...match, cargo };
  }

  async filterSingleOrderOffers(driverId: Types.ObjectId, rows: any[]) {
    const policy = await this.getPolicy();
    if (!policy.enabled) return [];
    const output: any[] = [];
    const activeShipments = await this.shipments.find(
      { status: 'offered', expiresAt: { $gt: new Date() } }, { projection: { orderIds: 1 } },
    ).toArray();
    const batchedOrderIds = new Set(activeShipments.flatMap(shipment => shipment.orderIds ?? []));
    const member = await this.members.findOne({ _id: driverId }, { projection: { vehicle: 1 } });
    const vehicle = await this.vehicles.findOne({ memberId: driverId });
    const type = String((vehicle ?? member?.vehicle)?.type ?? '') as LogisticsVehicleType;
    const rule = policy.vehicleRules[type];
    if (!rule?.allowSingleOrder) return output;
    for (const order of rows) {
      const cargo = await this.cargoService.cargoForOrder(order);
      if (!cargo) continue;
      const ageMinutes = Math.max(0, (Date.now() - cargo.createdAt.getTime()) / 60000);
      const interprovincial = Boolean(cargo.originProvince && cargo.destinationProvince && cargo.originProvince !== cargo.destinationProvince);
      const fallbackMinutes = interprovincial && policy.interprovincial.enabled && policy.aggregation.enabled
      ? policy.interprovincial.maxWaitHours * 60 : rule.singleFallbackAfterMinutes;
      if (ageMinutes < fallbackMinutes) continue;
      if (batchedOrderIds.has(String(order._id))) continue;
      if (await this.vehicleMatcher.vehicleFor(driverId, cargo, policy, 'single')) output.push(order);
    }
    return output;
  }

  async listDriverOffers(driverId: Types.ObjectId) {
    const policy = await this.getPolicy();
    if (!policy.enabled) return { singleOrders: [], consolidatedShipments: [] };
    const now = new Date();
    const [orders, metadata, shipments, assignedShipments] = await Promise.all([
      this.orders.find({ status: 'ready_for_pickup', 'delivery.driverId': { $exists: false },
        'delivery.method': { $ne: 'pickup_at_farm' } })
        .sort({ createdAt: 1 }).limit(100).toArray(),
      this.db.collection<any>('orderMeta').find({ 'payment.status': 'paid', 'payment.settlementStatus': 'held',
        'payment.escrowAccountCode': { $type: 'string' } }, { projection: { _id: 1 } }).toArray(),
      this.shipments.find({ status: 'offered', expiresAt: { $gt: now } }).sort({ createdAt: 1 }).limit(50).toArray(),
      this.shipments.find({ status: 'assigned', assignedDriverId: driverId }).sort({ acceptedAt: -1 }).limit(50).toArray(),
    ]);
    const paid = new Set(metadata.map(row => String(row._id)));
    const batchedOrderIds = new Set(shipments.flatMap(shipment => shipment.orderIds ?? []));
    const singleOrders = [];
    for (const order of orders) {
      if (!paid.has(String(order._id))) continue;
      const cargo = await this.cargoService.cargoForOrder(order);
      if (!cargo) continue;
      const vehicle = await this.vehicleMatcher.vehicleFor(driverId, cargo, policy, 'single');
      if (!vehicle) continue;
      const rule = policy.vehicleRules[vehicle.vehicleType];
      const interprovincial = Boolean(cargo.originProvince && cargo.destinationProvince && cargo.originProvince !== cargo.destinationProvince);
      const fallbackMinutes = interprovincial && policy.interprovincial.enabled && policy.aggregation.enabled
      ? policy.interprovincial.maxWaitHours * 60 : rule.singleFallbackAfterMinutes;
      if ((Date.now() - cargo.createdAt.getTime()) / 60000 < fallbackMinutes) continue;
      if (batchedOrderIds.has(String(order._id))) continue;
      singleOrders.push({
        orderId: cargo.orderId, orderNumber: cargo.orderNumber, weightKg: cargo.weightKg,
        volumeM3: cargo.volumeM3, billableWeightKg: cargo.billableWeightKg,
        refrigerated: cargo.refrigerated, fragile: cargo.fragile,
        pickupCount: cargo.pickups.length, destination: cargo.destination,
        customerFreightKar: cargo.deliveryFeeKar, vehicleType: vehicle.vehicleType,
      });
    }
    const consolidatedShipments = [];
    for (const shipment of shipments) {
      const match = await this.vehicleMatcher.vehicleFor(driverId, {
        billableWeightKg: Number(shipment.totalBillableWeightKg),
        volumeM3: Number(shipment.totalVolumeM3),
        pickups: shipment.pickups ?? [],
        destination: shipment.destination,
        dropoffCount: (shipment.destinations ?? []).length || 1,
        refrigerated: Boolean(shipment.refrigerated), fragile: Boolean(shipment.fragile),
        destinationText: shipment.destinationText ?? '',
        pickupText: shipment.pickupText ?? '',
      }, policy, 'consolidated');
      if (!match) continue;
      consolidatedShipments.push({
        id: String(shipment._id), orderCount: shipment.orderIds.length,
        totalWeightKg: shipment.totalWeightKg, totalVolumeM3: shipment.totalVolumeM3,
        totalBillableWeightKg: shipment.totalBillableWeightKg,
        pickupCount: (shipment.pickups ?? []).length, destinationCount: (shipment.destinations ?? []).length,
        customerFreightTotalKar: shipment.financials.customerFreightTotalKar,
        driverPayoutTotalKar: shipment.financials.driverPayoutTotalKar,
        vehicleType: match.vehicleType, expiresAt: shipment.expiresAt,
      });
    }
    const activeConsolidatedShipments = assignedShipments.map(shipment => ({
      id: String(shipment._id), orderCount: shipment.orderIds?.length ?? 0,
      totalWeightKg: shipment.totalWeightKg, totalVolumeM3: shipment.totalVolumeM3,
      totalBillableWeightKg: shipment.totalBillableWeightKg,
      pickupCount: (shipment.pickups ?? []).length, destinationCount: (shipment.destinations ?? []).length,
      customerFreightTotalKar: shipment.financials?.customerFreightTotalKar ?? 0,
      driverPayoutTotalKar: shipment.financials?.driverPayoutTotalKar ?? 0,
      vehicleType: shipment.vehicleType, loadingDate: shipment.loadingDate,
      loadingSlot: shipment.loadingSlot, orderIds: shipment.orderIds ?? [],
      acceptedAt: shipment.acceptedAt, status: shipment.status,
    }));
    return { singleOrders, consolidatedShipments, activeConsolidatedShipments };
  }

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
          $unset: { assignedDriverId: '', driverName: '', vehicleType: '', loadingDate: '', loadingSlot: '', acceptingAt: '' } });
      this.logger.warn('Recovered incomplete consolidated shipment acceptance: ' + String(shipment._id));
    }
  }

  async runBatching() {
    const policy = await this.getPolicy();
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

  async acceptShipment(driver: any, shipmentId: string, loadingDate: string, loadingSlot: string) {
    if (!/^[a-f0-9]{24}$/i.test(shipmentId)) throw new ConflictException('محموله پیدا نشد.');
    const parsedDate = new Date(loadingDate + 'T00:00:00Z');
    const tehranDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tehran', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    if (Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== loadingDate || loadingDate < tehranDate) {
      throw new ConflictException('تاریخ بارگیری معتبر نیست.');
    }
    if (!['morning', 'afternoon', 'evening'].includes(loadingSlot)) throw new ConflictException('بازه بارگیری معتبر نیست.');
    const policy = await this.getPolicy();
    const id = new Types.ObjectId(shipmentId);
    const shipment = await this.shipments.findOne({ _id: id, status: 'offered', expiresAt: { $gt: new Date() } });
    if (!shipment) throw new ConflictException('این محموله دیگر برای پذیرش در دسترس نیست.');
    const match = await this.vehicleMatcher.vehicleFor(driver._id, {
      billableWeightKg: shipment.totalBillableWeightKg, volumeM3: shipment.totalVolumeM3,
      pickups: shipment.pickups ?? [], destination: shipment.destination,
      dropoffCount: (shipment.destinations ?? []).length || 1,
      refrigerated: Boolean(shipment.refrigerated), fragile: Boolean(shipment.fragile),
      pickupText: shipment.pickupText ?? '', destinationText: shipment.destinationText ?? '',
    }, policy, 'consolidated');
    if (!match) throw new ConflictException('ظرفیت یا نوع وسیله شما برای این محموله مناسب نیست.');
    const paymentRows = await this.db.collection<any>('orderMeta').find({
      _id: { $in: shipment.orderIds }, 'payment.status': 'paid', 'payment.settlementStatus': 'held',
      'payment.escrowAccountCode': { $type: 'string' },
    }, { projection: { _id: 1 } }).toArray();
    if (paymentRows.length !== shipment.orderIds.length) throw new ConflictException('اعتبار امانی یکی از سفارش‌های محموله آماده واگذاری نیست.');
    const now = new Date();
    const claimResult = await this.shipments.updateOne(
      { _id: id, status: 'offered', expiresAt: { $gt: now } },
      { $set: { status: 'accepting', assignedDriverId: driver._id, driverName: driver.organization || driver.fullName,
        vehicleType: match.vehicleType, loadingDate, loadingSlot, acceptingAt: now, updatedAt: now } },
    );
    if (!claimResult.modifiedCount) throw new ConflictException('این محموله هم‌زمان توسط راننده دیگری پذیرفته شده است.');
    const allocations = new Map((shipment.orderAllocations ?? []).map((item: any) => [String(item.orderId), item]));
    const locked: string[] = [];
    const assigned: string[] = [];
    try {
      for (const orderId of shipment.orderIds as string[]) {
        await this.db.collection<any>('logistics_order_locks').insertOne({
          _id: orderId, shipmentId: id, driverId: driver._id, createdAt: now,
        });
        locked.push(orderId);
        const allocation: any = allocations.get(orderId);
        if (!allocation) throw new ConflictException('تخصیص مالی یکی از سفارش‌های محموله موجود نیست.');
        const changed = await this.orders.updateOne(
          { _id: orderId, status: 'ready_for_pickup', 'delivery.driverId': { $exists: false } },
          { $set: {
            status: 'driver_assigned',
            'delivery.driverId': driver._id,
            'delivery.driverName': driver.organization || driver.fullName,
            'delivery.loadingDate': loadingDate,
            'delivery.loadingSlot': loadingSlot,
            'delivery.driverAcceptedAt': now,
            logistics: {
              mode: 'consolidated', shipmentId: id, vehicleType: match.vehicleType,
              customerFreightKar: allocation.customerFreightKar,
              driverCostShareKar: allocation.driverCostShareKar,
              platformLogisticsMarginKar: allocation.platformLogisticsMarginKar,
              chargeableWeightKg: (shipment.orderWeights ?? {})[orderId] ?? 0,
              allocatedAt: now, policyVersion: policy.version,
            },
            updatedAt: now,
          } },
        );
        if (!changed.modifiedCount) throw new ConflictException('یکی از سفارش‌های محموله دیگر آماده تخصیص نیست.');
        assigned.push(orderId);
        await this.db.collection<any>('orderMeta').updateOne({ _id: orderId }, {
          $set: { 'shipping.status': 'driver_assigned', 'shipping.driverId': String(driver._id), updatedAt: now },
        });
        await this.db.collection<any>('orderEvents').updateOne(
          { _id: orderId + ':driver-assigned' },
          { $setOnInsert: { orderId, type: 'delivery.driver_assigned', fromStatus: 'ready_for_pickup',
            toStatus: 'driver_assigned', actorId: driver._id, actorType: 'driver', occurredAt: now,
            payload: { shipmentId: String(id), loadingDate, loadingSlot }, schemaVersion: 1 } }, { upsert: true },
        );
      }
      await this.shipments.updateOne({ _id: id, status: 'accepting', assignedDriverId: driver._id },
        { $set: { status: 'assigned', acceptedAt: now, updatedAt: now } });
      await this.db.collection<any>('logistics_events').updateOne(
        { _id: String(id) + ':accepted' },
        { $setOnInsert: { shipmentId: id, type: 'shipment.accepted', actorId: driver._id,
          occurredAt: now, payload: { orderIds: shipment.orderIds, vehicleType: match.vehicleType }, schemaVersion: 1 } }, { upsert: true },
      );
      return { shipmentId: String(id), status: 'assigned', orderIds: shipment.orderIds, orderCount: shipment.orderIds.length };
    } catch (error) {
      for (const orderId of assigned) {
        await this.orders.updateOne({ _id: orderId, status: 'driver_assigned', 'delivery.driverId': driver._id, 'logistics.shipmentId': id },
          { $set: { status: 'ready_for_pickup', updatedAt: new Date() },
            $unset: { 'delivery.driverId': '', 'delivery.driverName': '', 'delivery.loadingDate': '', 'delivery.loadingSlot': '',
              'delivery.driverAcceptedAt': '', logistics: '' } }).catch(() => undefined);
        await this.db.collection<any>('orderMeta').updateOne({ _id: orderId },
          { $set: { 'shipping.status': 'pending', updatedAt: new Date() }, $unset: { 'shipping.driverId': '' } }).catch(() => undefined);
        await this.db.collection<any>('orderEvents').deleteOne({ _id: orderId + ':driver-assigned' }).catch(() => undefined);
      }
      if (locked.length) await this.db.collection<any>('logistics_order_locks').deleteMany({ _id: { $in: locked }, shipmentId: id });
      await this.shipments.updateOne({ _id: id, status: 'accepting', assignedDriverId: driver._id },
        { $set: { status: 'offered', lastAcceptanceError: error instanceof Error ? error.message : String(error), updatedAt: new Date() },
          $unset: { assignedDriverId: '', driverName: '', vehicleType: '', loadingDate: '', loadingSlot: '', acceptingAt: '' } });
      throw error;
    }
  }

  async completeShipmentForOrder(orderId: string) {
    const order = await this.orders.findOne({ _id: orderId }, { projection: { logistics: 1, status: 1 } });
    const shipmentId = order?.logistics?.shipmentId;
    if (!shipmentId || order.status !== 'completed') return { completed: false };
    const shipment = await this.shipments.findOne({ _id: shipmentId, status: 'assigned' });
    if (!shipment) return { completed: false };
    const remaining = await this.orders.countDocuments({
      _id: { $in: shipment.orderIds ?? [] }, status: { $ne: 'completed' },
    });
    if (remaining > 0) return { completed: false, remaining };
    const now = new Date();
    const result = await this.shipments.updateOne({ _id: shipmentId, status: 'assigned' },
      { $set: { status: 'completed', completedAt: now, updatedAt: now } });
    if (result.modifiedCount) {
      await this.db.collection<any>('logistics_events').updateOne(
        { _id: String(shipmentId) + ':completed' },
        { $setOnInsert: { shipmentId, type: 'shipment.completed', occurredAt: now,
          payload: { orderIds: shipment.orderIds }, schemaVersion: 1 } }, { upsert: true },
      );
    }
    return { completed: Boolean(result.modifiedCount), remaining: 0 };
  }

  async listAdminShipments(status?: string) {
    const filter = status ? { status } : {};
    return this.shipments.find(filter).sort({ createdAt: -1 }).limit(200).toArray();
  }
}
