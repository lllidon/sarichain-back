import { ConflictException, Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';
import { LogisticsCargoService } from './logistics-cargo.service';
import { LogisticsPolicyService } from './logistics-policy.service';
import { LogisticsVehicleMatcherService } from './logistics-vehicle-matcher.service';
import { LogisticsVehicleType } from './logistics.types';

@Injectable()
export class LogisticsDriverOffersService {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    private readonly policyService: LogisticsPolicyService,
    private readonly cargoService: LogisticsCargoService,
    private readonly vehicleMatcher: LogisticsVehicleMatcherService,
  ) {}

  private get db() { return this.connection.db!; }
  private get orders() { return this.db.collection<any>('orders'); }
  private get shipments() { return this.db.collection<any>('logistics_shipments'); }

  async assertSingleOrderEligible(driverId: Types.ObjectId, orderId: string) {
    const policy = await this.policyService.getPolicy();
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
    const type = await this.vehicleMatcher.getDriverVehicleType(driverId) as LogisticsVehicleType;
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
    const policy = await this.policyService.getPolicy();
    if (!policy.enabled) return [];
    const output: any[] = [];
    const activeShipments = await this.shipments.find(
      { status: 'offered', expiresAt: { $gt: new Date() } }, { projection: { orderIds: 1 } },
    ).toArray();
    const batchedOrderIds = new Set(activeShipments.flatMap(shipment => shipment.orderIds ?? []));
    const type = await this.vehicleMatcher.getDriverVehicleType(driverId) as LogisticsVehicleType;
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
    const policy = await this.policyService.getPolicy();
    if (!policy.enabled) {
      return {
        singleOrders: [], pendingSingleOrders: [], consolidatedShipments: [], activeConsolidatedShipments: [],
        diagnostics: { policyEnabled: false },
      };
    }

    const now = new Date();
    const [orders, shipments, assignedShipments] = await Promise.all([
      this.orders.find({ status: 'ready_for_pickup', 'delivery.driverId': { $exists: false },
        'delivery.method': { $ne: 'pickup_at_farm' } })
        .sort({ createdAt: 1 }).limit(100).toArray(),
      this.shipments.find({ status: 'offered', expiresAt: { $gt: now } }).sort({ createdAt: 1 }).limit(50).toArray(),
      this.shipments.find({ status: 'assigned', assignedDriverId: driverId }).sort({ acceptedAt: -1 }).limit(50).toArray(),
    ]);

    // Enrich shipment summaries with safe route labels and order numbers for the driver UI.
    const shipmentOrderIds = [...new Set(
      [...shipments, ...assignedShipments].flatMap(shipment => shipment.orderIds ?? []).map(String),
    )];
    const shipmentOrderRows = shipmentOrderIds.length
      ? await this.orders.find({ _id: { $in: shipmentOrderIds } }, {
          projection: { _id: 1, orderNumber: 1 },
        }).toArray()
      : [];
    const shipmentOrderNumbers = new Map(
      shipmentOrderRows.map(order => [String(order._id), String(order.orderNumber ?? order._id)]),
    );
    const publicPoint = (point: any) => ({
      label: String(point?.label ?? point?.title ?? ''),
      city: String(point?.city ?? ''),
      province: String(point?.province ?? ''),
      latitude: Number.isFinite(Number(point?.latitude)) ? Number(point.latitude) : null,
      longitude: Number.isFinite(Number(point?.longitude)) ? Number(point.longitude) : null,
    });
    const publicPoints = (points: any[]) => (Array.isArray(points) ? points : []).map(publicPoint);
    const shipmentOrderLabels = (shipment: any) => (shipment.orderIds ?? []).map((id: string) =>
      shipmentOrderNumbers.get(String(id)) ?? String(id).slice(-8),
    );
    const vehicleRecommendation = (match: any, weightKg: number, volumeM3: number) => ({
      vehicleType: match.vehicleType,
      model: match.model,
      capacityKg: match.capacityKg,
      capacityM3: match.capacityM3,
      weightUtilizationPercent: Math.round(weightKg / match.capacityKg * 1000) / 10,
      volumeUtilizationPercent: Math.round(volumeM3 / match.capacityM3 * 1000) / 10,
      utilizationPercent: Math.round(Math.max(
        weightKg / match.capacityKg, volumeM3 / match.capacityM3,
      ) * 1000) / 10,
      remainingWeightKg: Math.max(0, Math.round((match.capacityKg - weightKg) * 10) / 10),
      remainingVolumeM3: Math.max(0, Math.round((match.capacityM3 - volumeM3) * 1000) / 1000),
    });
    const cargoSummary = (cargo: any) => ({
      weightKg: cargo.weightKg,
      volumeM3: cargo.volumeM3,
      billableWeightKg: cargo.billableWeightKg,
      weightEstimated: Boolean(cargo.weightEstimated),
      volumeEstimated: Boolean(cargo.volumeEstimated),
      refrigerated: Boolean(cargo.refrigerated),
      fragile: Boolean(cargo.fragile),
      temperatureBand: cargo.temperatureBand,
      pickups: publicPoints(cargo.pickups),
      destinations: [publicPoint(cargo.destination)],
      pickupCount: cargo.pickups.length,
      destinationCount: 1,
      originProvince: cargo.originProvince,
      destinationProvince: cargo.destinationProvince,
      pickupText: cargo.pickupText,
      destinationText: cargo.destinationText,
    });

    // Query payment eligibility only for the current page of ready orders.
    const readyOrderIds = orders.map(order => String(order._id));
    const eligibleMetadata = readyOrderIds.length
      ? await this.db.collection<any>('orderMeta').find({
          _id: { $in: readyOrderIds },
          'payment.status': 'paid',
          'payment.settlementStatus': 'held',
          'payment.escrowAccountCode': { $type: 'string' },
        }, { projection: { _id: 1 } }).toArray()
      : [];
    const paid = new Set(eligibleMetadata.map(row => String(row._id)));
    const batchedOrderIds = new Set(shipments.flatMap(shipment => shipment.orderIds ?? []));
    const singleOrders: any[] = [];
    const pendingSingleOrders: any[] = [];
    const diagnostics = {
      policyEnabled: true,
      readyOrdersScanned: orders.length,
      paymentEligible: 0,
      paymentBlocked: 0,
      cargoReady: 0,
      cargoIncomplete: 0,
      singleVehicleMatched: 0,
      singleVehicleMismatch: 0,
      waitingForAggregation: 0,
      offeredAsSingle: 0,
      includedInActiveShipment: 0,
    };

    for (const order of orders) {
      const orderId = String(order._id);
      if (batchedOrderIds.has(orderId)) {
        diagnostics.includedInActiveShipment++;
        continue;
      }
      if (!paid.has(orderId)) {
        diagnostics.paymentBlocked++;
        continue;
      }
      diagnostics.paymentEligible++;

      const cargo = await this.cargoService.cargoForOrder(order);
      if (!cargo) {
        diagnostics.cargoIncomplete++;
        continue;
      }
      diagnostics.cargoReady++;

      const vehicle = await this.vehicleMatcher.vehicleFor(driverId, cargo, policy, 'single');
      if (!vehicle) {
        diagnostics.singleVehicleMismatch++;
        continue;
      }
      diagnostics.singleVehicleMatched++;

      const rule = policy.vehicleRules[vehicle.vehicleType];
      const interprovincial = Boolean(
        cargo.originProvince && cargo.destinationProvince && cargo.originProvince !== cargo.destinationProvince,
      );
      const aggregationWindowApplies = interprovincial && policy.interprovincial.enabled && policy.aggregation.enabled;
      const fallbackMinutes = aggregationWindowApplies
        ? policy.interprovincial.maxWaitHours * 60
        : rule.singleFallbackAfterMinutes;
      const ageMinutes = Math.max(0, (now.getTime() - cargo.createdAt.getTime()) / 60000);

      if (ageMinutes < fallbackMinutes) {
        const waitMinutesRemaining = Math.ceil(fallbackMinutes - ageMinutes);
        diagnostics.waitingForAggregation++;
        pendingSingleOrders.push({
          orderId: cargo.orderId,
          orderNumber: cargo.orderNumber,
          ...cargoSummary(cargo),
          customerFreightKar: cargo.deliveryFeeKar,
          vehicleType: vehicle.vehicleType,
          vehicleRecommendation: vehicleRecommendation(vehicle, cargo.billableWeightKg, cargo.volumeM3),
          consolidationStatus: 'waiting_for_aggregation',
          reason: aggregationWindowApplies ? 'interprovincial_aggregation_window' : 'single_fallback_window',
          waitMinutesRemaining,
          availableAt: new Date(cargo.createdAt.getTime() + fallbackMinutes * 60000),
        });
        continue;
      }

      singleOrders.push({
        orderId: cargo.orderId,
        orderNumber: cargo.orderNumber,
        ...cargoSummary(cargo),
        customerFreightKar: cargo.deliveryFeeKar,
        vehicleType: vehicle.vehicleType,
        vehicleRecommendation: vehicleRecommendation(vehicle, cargo.billableWeightKg, cargo.volumeM3),
        consolidationStatus: 'single_available',
      });
      diagnostics.offeredAsSingle++;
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
        pickups: publicPoints(shipment.pickups),
        destinations: publicPoints(shipment.destinations),
        orderNumbers: shipmentOrderLabels(shipment),
        customerFreightTotalKar: shipment.financials.customerFreightTotalKar,
        driverPayoutTotalKar: shipment.financials.driverPayoutTotalKar,
        vehicleType: match.vehicleType,
        vehicleRecommendation: vehicleRecommendation(match, Number(shipment.totalBillableWeightKg), Number(shipment.totalVolumeM3)),
        expiresAt: shipment.expiresAt,
      });
    }
    const activeConsolidatedShipments = assignedShipments.map(shipment => ({
      id: String(shipment._id), orderCount: shipment.orderIds?.length ?? 0,
      totalWeightKg: shipment.totalWeightKg, totalVolumeM3: shipment.totalVolumeM3,
      totalBillableWeightKg: shipment.totalBillableWeightKg,
      pickupCount: (shipment.pickups ?? []).length, destinationCount: (shipment.destinations ?? []).length,
      pickups: publicPoints(shipment.pickups),
      destinations: publicPoints(shipment.destinations),
      orderNumbers: shipmentOrderLabels(shipment),
      customerFreightTotalKar: shipment.financials?.customerFreightTotalKar ?? 0,
      driverPayoutTotalKar: shipment.financials?.driverPayoutTotalKar ?? 0,
      vehicleType: shipment.vehicleType,
      vehicleRecommendation: shipment.vehicleCapacityKg && shipment.vehicleCapacityM3 ? vehicleRecommendation({
        vehicleType: shipment.vehicleType,
        model: shipment.vehicleModel ?? shipment.vehicleType,
        capacityKg: Number(shipment.vehicleCapacityKg),
        capacityM3: Number(shipment.vehicleCapacityM3),
      }, Number(shipment.totalBillableWeightKg), Number(shipment.totalVolumeM3)) : null,
      loadingDate: shipment.loadingDate,
      loadingSlot: shipment.loadingSlot, orderIds: shipment.orderIds ?? [],
      acceptedAt: shipment.acceptedAt, status: shipment.status,
    }));
    return { singleOrders, pendingSingleOrders, consolidatedShipments, activeConsolidatedShipments, diagnostics };
  }
}
