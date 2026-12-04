import { Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';
import { normalizeCargoText, roundKar, validPoint } from './calculations/logistics-calculations';
import { Cargo, Point } from './logistics.types';

@Injectable()
export class LogisticsCargoService {
  constructor(@InjectConnection() private readonly connection: Connection) {}

  private get db() { return this.connection.db!; }

  async cargoForOrder(order: any): Promise<Cargo | null> {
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
    let weightEstimated = false, volumeEstimated = false;
    const temperatureBands = new Set<string>();
    for (const line of lines) {
      const product = productById.get(String(line.productId));
      const physical = product?.physical ?? {};
      const quantity = Number(line.baseQuantity ?? line.quantity ?? 0);
      if (!Number.isFinite(quantity) || quantity <= 0) return null;
      const hasShippingWeight = typeof physical.shippingWeightG === 'number' && physical.shippingWeightG > 0;
      const unitWeightKg = hasShippingWeight ? physical.shippingWeightG / 1000 : 1;
      if (!hasShippingWeight) weightEstimated = true;
      const dimensions = physical.shippingDimensions;
      const hasShippingDimensions = Boolean(dimensions &&
        [dimensions.lengthMm, dimensions.widthMm, dimensions.heightMm].every((v: unknown) => typeof v === 'number' && v > 0));
      const unitVolumeM3 = hasShippingDimensions
        ? dimensions.lengthMm * dimensions.widthMm * dimensions.heightMm / 1_000_000_000
        : unitWeightKg / (Number(physical.standardDensityKgM3) > 0 ? Number(physical.standardDensityKgM3) : 250);
      if (!hasShippingDimensions) volumeEstimated = true;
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
      weightEstimated, volumeEstimated,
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
}
