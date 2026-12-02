import { ConflictException, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';
import { createHash, randomUUID } from 'node:crypto';

export type LogisticsVehicleType = 'motorcycle' | 'car' | 'pickup' | 'van' | 'truckette' | 'truck';
type VehicleRule = {
  allowSingleOrder: boolean;
  allowConsolidated: boolean;
  supportsRefrigeration: boolean;
  supportsFragile: boolean;
  minBillableWeightKg: number;
  minFillRatio: number;
  maxStops: number;
  defaultCapacityM3: number;
  singleFallbackAfterMinutes: number;
};
export type LogisticsPolicy = {
  _id: 'default';
  enabled: boolean;
  version: number;
  vehicleRules: Record<LogisticsVehicleType, VehicleRule>;
  interprovincial: { enabled: boolean; minOrders: number; minWeightKg: number; minVolumeM3: number; maxWaitHours: number };
  aggregation: {
    enabled: boolean;
    scanIntervalSeconds: number;
    minOrders: number;
    maxOrders: number;
    pickupRadiusKm: number;
    destinationRadiusKm: number;
    maxOfferMinutes: number;
    minSavingsKar: number;
    driverCostRatio: number;
    maxPickupStops: number;
    maxDropoffStops: number;
  };
  financial: {
    currency: 'KAR';
    precision: number;
    savingsRecipient: 'platform';
    allocationBasis: 'chargeable_weight';
  };
  updatedAt?: Date;
};

type Point = { latitude: number; longitude: number; label?: string; title?: string; address?: string; province?: string; city?: string };
type Cargo = {
  orderId: string;
  orderNumber: string;
  weightKg: number;
  volumeM3: number;
  billableWeightKg: number;
  refrigerated: boolean;
  fragile: boolean;
  temperatureBand: string;
  pickups: Point[];
  destination: Point;
  dropoffCount?: number;
  deliveryFeeKar: number;
  createdAt: Date;
  deadline?: Date;
  pickupText: string;
  destinationText: string;
  originProvince: string;
  destinationProvince: string;
};
type VehicleMatch = {
  vehicleType: LogisticsVehicleType;
  model: string;
  capacityKg: number;
  capacityM3: number;
  plate?: string;
};

const DEFAULT_POLICY: LogisticsPolicy = {
  _id: 'default',
  enabled: true,
  version: 1,
  vehicleRules: {
    motorcycle: { allowSingleOrder: true, allowConsolidated: false, supportsRefrigeration: false, supportsFragile: false, minBillableWeightKg: 0, minFillRatio: 0, maxStops: 2, defaultCapacityM3: 0.08, singleFallbackAfterMinutes: 0 },
    car: { allowSingleOrder: true, allowConsolidated: false, supportsRefrigeration: false, supportsFragile: true, minBillableWeightKg: 0, minFillRatio: 0, maxStops: 2, defaultCapacityM3: 0.6, singleFallbackAfterMinutes: 0 },
    pickup: { allowSingleOrder: true, allowConsolidated: true, supportsRefrigeration: false, supportsFragile: true, minBillableWeightKg: 0, minFillRatio: 0, maxStops: 12, defaultCapacityM3: 3, singleFallbackAfterMinutes: 30 },
    van: { allowSingleOrder: true, allowConsolidated: true, supportsRefrigeration: true, supportsFragile: true, minBillableWeightKg: 0, minFillRatio: 0, maxStops: 14, defaultCapacityM3: 6, singleFallbackAfterMinutes: 30 },
    truckette: { allowSingleOrder: true, allowConsolidated: true, supportsRefrigeration: true, supportsFragile: true, minBillableWeightKg: 250, minFillRatio: 0.15, maxStops: 20, defaultCapacityM3: 12, singleFallbackAfterMinutes: 60 },
    truck: { allowSingleOrder: true, allowConsolidated: true, supportsRefrigeration: true, supportsFragile: true, minBillableWeightKg: 1000, minFillRatio: 0.2, maxStops: 30, defaultCapacityM3: 30, singleFallbackAfterMinutes: 60 },
  },
  interprovincial: { enabled: true, minOrders: 2, minWeightKg: 500, minVolumeM3: 2, maxWaitHours: 24 },
  aggregation: {
    enabled: true, scanIntervalSeconds: 60, minOrders: 2, maxOrders: 10,
    pickupRadiusKm: 15, destinationRadiusKm: 30, maxOfferMinutes: 20,
    minSavingsKar: 0.1, driverCostRatio: 0.8, maxPickupStops: 10, maxDropoffStops: 10,
  },
  financial: { currency: 'KAR', precision: 6, savingsRecipient: 'platform', allocationBasis: 'chargeable_weight' },
};

const roundKar = (value: number) => Math.round(value * 1_000_000) / 1_000_000;
const toMinor = (value: number) => Math.round(value * 1_000_000);
const fromMinor = (value: number) => value / 1_000_000;
const validPoint = (value: any): value is Point =>
  Number.isFinite(value?.latitude) && Math.abs(value.latitude) <= 90 &&
  Number.isFinite(value?.longitude) && Math.abs(value.longitude) <= 180;
const distanceKm = (a: Point, b: Point) => {
  const rad = (v: number) => v * Math.PI / 180;
  const dLat = rad(b.latitude - a.latitude), dLon = rad(b.longitude - a.longitude);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
};
const textOf = (value: unknown) => typeof value === 'string' ? value.trim().toLocaleLowerCase('fa-IR') : '';
const normalizeCargoText = (value: string) => value.replace(/^(?:استان|شهرستان|شهر)\s+/, '').replace(/\s+/g, ' ');

@Injectable()
export class LogisticsEngineService implements OnModuleInit {
  private readonly logger = new Logger(LogisticsEngineService.name);
  private readonly workerId = randomUUID();

  constructor(@InjectConnection() private readonly connection: Connection) {}

  private get db() { return this.connection.db!; }
  private get orders() { return this.db.collection<any>('orders'); }
  private get shipments() { return this.db.collection<any>('logistics_shipments'); }
  private get members() { return this.db.collection<any>('members'); }
  private get vehicles() { return this.db.collection<any>('member_vehicles'); }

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

  async getPolicy(): Promise<LogisticsPolicy> {
    await this.db.collection<LogisticsPolicy>('logistics_policies').updateOne(
      { _id: 'default' }, { $setOnInsert: { ...DEFAULT_POLICY, createdAt: new Date() } }, { upsert: true },
    );
    const stored = await this.db.collection<any>('logistics_policies').findOne({ _id: 'default' });
    return {
      ...DEFAULT_POLICY,
      ...stored,
      vehicleRules: Object.fromEntries(Object.entries(DEFAULT_POLICY.vehicleRules).map(([type, rule]) => [
        type, { ...rule, ...(stored?.vehicleRules?.[type] ?? {}) },
      ])) as LogisticsPolicy['vehicleRules'],
      aggregation: { ...DEFAULT_POLICY.aggregation, ...(stored?.aggregation ?? {}) },
      interprovincial: { ...DEFAULT_POLICY.interprovincial, ...(stored?.interprovincial ?? {}) },
      financial: { ...DEFAULT_POLICY.financial, ...(stored?.financial ?? {}) },
    };
  }

  async updatePolicy(input: Record<string, any>) {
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

  private async cargoForOrder(order: any): Promise<Cargo | null> {
    if (order.delivery?.method === 'pickup_at_farm') return null;
    const orderId = String(order._id);
    const lines = await this.db.collection<any>('orderItems').find({ orderId }).sort({ lineNumber: 1 }).toArray();
    if (!lines.length) return null;
    const productIds = [...new Set(lines.map(line => String(line.productId ?? '')).filter(Types.ObjectId.isValid))];
    const products = productIds.length ? await this.db.collection<any>('products').find(
      { _id: { $in: productIds.map(id => new Types.ObjectId(id)) } },
      { projection: { name: 1, physical: 1 } },
    ).toArray() : [];
    const productById = new Map(products.map(product => [String(product._id), product]));
    const pickups = new Map<string, Point>();
    let weightKg = 0, volumeM3 = 0, refrigerated = false, fragile = false;
    const temperatureBands = new Set<string>();
    for (const line of lines) {
      const product = productById.get(String(line.productId));
      const physical = product?.physical ?? {};
      const quantity = Number(line.baseQuantity ?? line.quantity ?? 0);
      if (!Number.isFinite(quantity) || quantity <= 0) return null;
      const unitWeightKg = typeof physical.shippingWeightG === 'number' && physical.shippingWeightG > 0
        ? physical.shippingWeightG / 1000 : 1;
      const dimensions = physical.shippingDimensions;
      const unitVolumeM3 = dimensions && [dimensions.lengthMm, dimensions.widthMm, dimensions.heightMm].every((v: unknown) => typeof v === 'number' && v > 0)
        ? dimensions.lengthMm * dimensions.widthMm * dimensions.heightMm / 1_000_000_000
        : unitWeightKg / (Number(physical.standardDensityKgM3) > 0 ? Number(physical.standardDensityKgM3) : 250);
      weightKg += unitWeightKg * quantity;
      volumeM3 += unitVolumeM3 * quantity;
      const cold = Boolean(physical.requiresRefrigeration);
      refrigerated ||= cold;
      fragile ||= Boolean(physical.fragile);
      if (cold) temperatureBands.add('cold:' + String(physical.temperatureMinC ?? '*') + ':' + String(physical.temperatureMaxC ?? '*'));
      const location = line.pickupLocation;
      if (!location?.id || !Number.isFinite(location.latitude) || !Number.isFinite(location.longitude)) return null;
      const key = String(location.id);
      if (!pickups.has(key)) pickups.set(key, {
        latitude: Number(location.latitude), longitude: Number(location.longitude),
        label: [location.title ?? product?.name ?? 'محل بارگیری', location.city, location.province].filter(Boolean).join(' · '), province: location.province, city: location.city,
      });
    }
    const destination = order.delivery?.destination ?? order.delivery?.addressSnapshot;
    if (!validPoint(destination) || pickups.size === 0) return null;
    if (temperatureBands.size > 1) return null;
    const density = 250;
    const billableWeightKg = Math.max(weightKg, volumeM3 * density);
    const destinationProvince = normalizeCargoText(String(destination.province ?? ''));
    const originProvince = [...new Set([...pickups.values()]
      .map(point => normalizeCargoText(String(point.province ?? '')))
      .filter(Boolean))].sort().join('|');
    const destinationText = normalizeCargoText([destination.city, destination.province].filter(Boolean).join(' '));
    const pickupText = normalizeCargoText([...pickups.values()].map(point => point.label ?? '').join(' '));
    const deliveryFeeKar = Number(order.delivery?.fee ?? 0);
    if (!Number.isFinite(deliveryFeeKar) || deliveryFeeKar < 0) return null;
    return {
      orderId, orderNumber: String(order.orderNumber ?? orderId),
      weightKg: roundKar(weightKg), volumeM3: roundKar(volumeM3), billableWeightKg: roundKar(billableWeightKg),
      refrigerated, fragile, temperatureBand: [...temperatureBands][0] ?? 'ambient',
      pickups: [...pickups.values()], destination: {
        latitude: destination.latitude, longitude: destination.longitude,
        city: destination.city, province: destination.province, label: destination.label ?? destination.title ?? destination.address,
      },
      deliveryFeeKar, createdAt: order.readyForPickupAt ? new Date(order.readyForPickupAt)
        : order.updatedAt ? new Date(order.updatedAt) : order.createdAt ? new Date(order.createdAt) : new Date(),
      deadline: order.delivery?.date ? new Date(order.delivery.date) : undefined,
      pickupText, destinationText, originProvince, destinationProvince,
    };
  }

  private async vehicleFor(driverId: Types.ObjectId, cargo: Pick<Cargo, 'billableWeightKg' | 'volumeM3' | 'pickups' | 'destination' | 'destinationText' | 'pickupText'> & { dropoffCount?: number; refrigerated?: boolean; fragile?: boolean },
    policy: LogisticsPolicy, mode: 'single' | 'consolidated'): Promise<VehicleMatch | null> {
    const member = await this.members.findOne({ _id: driverId, serviceTypes: 'driver', 'driverReview.status': 'approved', isActive: { $ne: false } },
      { projection: { serviceArea: 1, vehicle: 1, fullName: 1, organization: 1 } });
    if (!member) return null;
    const vehicle = await this.vehicles.findOne({ memberId: driverId });
    const profile = vehicle ?? member.vehicle;
    if (!profile || !policy.vehicleRules[profile.type as LogisticsVehicleType]) return null;
    const type = profile.type as LogisticsVehicleType;
    const rule = policy.vehicleRules[type];
    if (mode === 'single' && !rule.allowSingleOrder) return null;
    if (mode === 'consolidated' && !rule.allowConsolidated) return null;
    if (cargo.refrigerated && (!rule.supportsRefrigeration ||
        !/(یخچال|سردخانه|refrigerat|cold)/i.test(String(profile.bodyType ?? '')))) return null;
    if (cargo.fragile && !rule.supportsFragile) return null;
    const capacityKg = Number(profile.capacityKg);
    const capacityM3 = Number(profile.capacityM3 ?? rule.defaultCapacityM3);
    if (!Number.isFinite(capacityKg) || capacityKg <= 0 || !Number.isFinite(capacityM3) || capacityM3 <= 0) return null;
    if (cargo.billableWeightKg > capacityKg || cargo.volumeM3 > capacityM3 ||
        cargo.billableWeightKg < rule.minBillableWeightKg ||
        cargo.billableWeightKg / capacityKg < rule.minFillRatio ||
        cargo.pickups.length + (cargo.dropoffCount ?? 1) > rule.maxStops) return null;
    const serviceArea = textOf(member.serviceArea);
    if (serviceArea && !/کل کشور|سراسری|ایران|همه|تمام/.test(serviceArea)) {
      const routeText = textOf(cargo.destinationText + ' ' + cargo.pickupText);
      const tokens = serviceArea.split(/[،,؛;\s]+/).filter((part: string) => part.length > 2 && !['استان', 'شهرستان', 'شهر'].includes(part));
      if (tokens.length && !tokens.some((part: string) => routeText.includes(part))) return null;
    }
    return {
      vehicleType: type, model: String(profile.model ?? profile.bodyType ?? type),
      capacityKg, capacityM3, plate: profile.plate,
    };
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
    const cargo = await this.cargoForOrder(order);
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
    const match = await this.vehicleFor(driverId, cargo, policy, 'single');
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
      const cargo = await this.cargoForOrder(order);
      if (!cargo) continue;
      const ageMinutes = Math.max(0, (Date.now() - cargo.createdAt.getTime()) / 60000);
      const interprovincial = Boolean(cargo.originProvince && cargo.destinationProvince && cargo.originProvince !== cargo.destinationProvince);
      const fallbackMinutes = interprovincial && policy.interprovincial.enabled && policy.aggregation.enabled
      ? policy.interprovincial.maxWaitHours * 60 : rule.singleFallbackAfterMinutes;
      if (ageMinutes < fallbackMinutes) continue;
      if (batchedOrderIds.has(String(order._id))) continue;
      if (await this.vehicleFor(driverId, cargo, policy, 'single')) output.push(order);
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
      const cargo = await this.cargoForOrder(order);
      if (!cargo) continue;
      const vehicle = await this.vehicleFor(driverId, cargo, policy, 'single');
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
      const match = await this.vehicleFor(driverId, {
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

  private allocateDriverCost(items: Array<{ orderId: string; feeKar: number; weightKg: number }>, totalCostKar: number) {
    let remaining = toMinor(totalCostKar);
    const allocations = new Map<string, number>();
    let active = [...items];
    while (active.length && remaining > 0) {
      const totalWeight = active.reduce((sum, item) => sum + Math.max(item.weightKg, 0.000001), 0);
      const capped = active.filter(item => Math.floor(remaining * item.weightKg / totalWeight) >= toMinor(item.feeKar));
      if (capped.length) {
        for (const item of capped) {
          const cap = toMinor(item.feeKar);
          allocations.set(item.orderId, cap);
          remaining -= cap;
        }
        const ids = new Set(capped.map(item => item.orderId));
        active = active.filter(item => !ids.has(item.orderId));
        continue;
      }
      let assigned = 0;
      active.forEach((item, index) => {
        const amount = index === active.length - 1
          ? remaining - assigned
          : Math.floor(remaining * Math.max(item.weightKg, 0.000001) / totalWeight);
        allocations.set(item.orderId, amount);
        assigned += amount;
      });
      remaining = 0;
    }
    if (remaining > 0) throw new ConflictException('هزینه حمل تجمیعی قابل تخصیص نیست.');
    return items.map(item => {
      const driverCostKar = fromMinor(allocations.get(item.orderId) ?? 0);
      return {
        orderId: item.orderId, customerFreightKar: item.feeKar,
        driverCostShareKar: driverCostKar, platformLogisticsMarginKar: roundKar(item.feeKar - driverCostKar),
      };
    });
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

  private async createBatch(group: Cargo[], policy: LogisticsPolicy) {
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
    const allocations = this.allocateDriverCost(selected.map(item => ({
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
        const cargo = await this.cargoForOrder(order);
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
        if (group.length >= policy.aggregation.minOrders && await this.createBatch(group, policy)) created++;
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
    const match = await this.vehicleFor(driver._id, {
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
