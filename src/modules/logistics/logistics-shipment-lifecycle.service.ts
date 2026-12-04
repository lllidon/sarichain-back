import { ConflictException, Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';
import { LogisticsPolicyService } from './logistics-policy.service';
import { LogisticsVehicleMatcherService } from './logistics-vehicle-matcher.service';

@Injectable()
export class LogisticsShipmentLifecycleService {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    private readonly policyService: LogisticsPolicyService,
    private readonly vehicleMatcher: LogisticsVehicleMatcherService,
  ) {}

  private get db() { return this.connection.db!; }
  private get orders() { return this.db.collection<any>('orders'); }
  private get shipments() { return this.db.collection<any>('logistics_shipments'); }

  async acceptShipment(driver: any, shipmentId: string, loadingDate: string, loadingSlot: string) {
    if (!/^[a-f0-9]{24}$/i.test(shipmentId)) throw new ConflictException('محموله پیدا نشد.');
    const parsedDate = new Date(loadingDate + 'T00:00:00Z');
    const tehranDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tehran', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    if (Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== loadingDate || loadingDate < tehranDate) {
      throw new ConflictException('تاریخ بارگیری معتبر نیست.');
    }
    if (!['morning', 'afternoon', 'evening'].includes(loadingSlot)) throw new ConflictException('بازه بارگیری معتبر نیست.');
    const policy = await this.policyService.getPolicy();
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
        vehicleType: match.vehicleType, vehicleModel: match.model,
        vehicleCapacityKg: match.capacityKg, vehicleCapacityM3: match.capacityM3,
        loadingDate, loadingSlot, acceptingAt: now, updatedAt: now } },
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
          $unset: { assignedDriverId: '', driverName: '', vehicleType: '', vehicleModel: '',
            vehicleCapacityKg: '', vehicleCapacityM3: '', loadingDate: '', loadingSlot: '', acceptingAt: '' } });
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
}
