import { Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';
import { MarketplaceAccounts } from './marketplace-account.service';
import { LogisticsEngineService } from '../logistics/logistics-engine.service';
import { DriverOrderBaseService } from './driver-order.base';

@Injectable()
export class DriverOrderQueryService extends DriverOrderBaseService {
  constructor(
    @InjectConnection() connection: Connection,
    accounts: MarketplaceAccounts,
    private readonly logistics: LogisticsEngineService,
  ) { super(connection, accounts); }

  async list(authorization?: string) {
    const driver = await this.requireDriver(authorization);
    const rows = await this.orders.find({
      status: { $in: ['ready_for_pickup', 'driver_assigned', 'in_transit'] },
      $or: [
        { status: 'ready_for_pickup', 'delivery.driverId': { $exists: false } },
        { 'delivery.driverId': driver._id },
      ],
    }).sort({ updatedAt: -1, createdAt: -1 }).limit(50).toArray();
    if (!rows.length) return { items: [], total: 0, page: 1, limit: 50 };
    const rowIds = rows.map(order => String(order._id));
    const paidMeta = await this.db.collection<any>('orderMeta').find({
      _id: { $in: rowIds }, 'payment.status': 'paid', 'payment.settlementStatus': { $in: ['held', 'settled'] },
      'payment.escrowAccountCode': { $type: 'string' },
    }, { projection: { _id: 1 } }).toArray();
    const eligibleIds = new Set(paidMeta.map(row => String(row._id)));
    const eligibleRows = rows.filter(order => eligibleIds.has(String(order._id)));
    const assignedRows = eligibleRows.filter(order => order.status !== 'ready_for_pickup');
    const readyRows = eligibleRows.filter(order => order.status === 'ready_for_pickup');
    const visibleRows = [...assignedRows, ...await this.logistics.filterSingleOrderOffers(driver._id, readyRows)];
    if (!visibleRows.length) return { items: [], total: 0, page: 1, limit: 50 };

    const orderIds = visibleRows.map(order => String(order._id));
    const lines = await this.db.collection<any>('orderItems').find({ orderId: { $in: orderIds } })
      .sort({ orderId: 1, lineNumber: 1 }).toArray();
    const customerIds = [...new Set(visibleRows.map(order => String(order.memberId)).filter(Types.ObjectId.isValid))]
      .map(id => new Types.ObjectId(id));
    const customers = customerIds.length ? await this.db.collection<any>('members').find(
      { _id: { $in: customerIds } }, { projection: { fullName: 1, organization: 1, phone: 1 } },
    ).toArray() : [];
    const customerById = new Map(customers.map(customer => [String(customer._id), customer]));
    const linesByOrder = new Map<string, any[]>();
    for (const line of lines) {
      const bucket = linesByOrder.get(String(line.orderId)) ?? [];
      bucket.push(line);
      linesByOrder.set(String(line.orderId), bucket);
    }

    const items = visibleRows.map(order => {
      const orderLines = linesByOrder.get(String(order._id)) ?? [];
      const pickupById = new Map<string, any>();
      for (const line of orderLines) {
        const pickup = line.pickupLocation;
        if (pickup?.id && Number.isFinite(pickup.latitude) && Number.isFinite(pickup.longitude)) {
          pickupById.set(String(pickup.id), pickup);
        }
      }
      const destination = order.delivery?.destination ?? {
        latitude: order.delivery?.addressSnapshot?.latitude,
        longitude: order.delivery?.addressSnapshot?.longitude,
      };
      const stops = [
        ...[...pickupById.values()].map((pickup: any) => ({
          kind: 'pickup', label: pickup.title || 'محل بارگیری تولیدکننده',
          province: pickup.province || '', city: pickup.city || '',
          address: pickup.details || pickup.title || 'محل بارگیری تولیدکننده',
          latitude: pickup.latitude, longitude: pickup.longitude,
        })),
        ...(Number.isFinite(destination?.latitude) && Number.isFinite(destination?.longitude) ? [{
          kind: 'dropoff', label: 'مقصد مشتری',
          province: order.delivery?.addressSnapshot?.province || '',
          city: order.delivery?.addressSnapshot?.city || '',
          address: order.delivery?.addressSnapshot?.address || order.delivery?.addressSnapshot?.title || 'نشانی مشتری',
          latitude: destination.latitude, longitude: destination.longitude,
        }] : []),
      ];
      const customer = customerById.get(String(order.memberId));
      return {
        _id: String(order._id), kind: 'marketplace_order', orderNumber: order.orderNumber,
        status: order.status, createdAt: order.createdAt, updatedAt: order.updatedAt,
        logistics: {
          mode: order.logistics?.mode === 'consolidated' ? 'consolidated' : 'single',
          shipmentId: order.logistics?.shipmentId ? String(order.logistics.shipmentId) : '',
        },
        customer: { fullName: customer?.organization || customer?.fullName || 'مشتری ساری‌چین',
          phone: customer?.phone || order.customer?.phone || '' },
        items: orderLines.map(line => ({
          name: line.name, quantity: line.quantity, unitName: line.unitName,
          sellerName: line.sellerName, pickupLocation: line.pickupLocation,
        })),
        stops,
        delivery: {
          fee: Number(order.delivery?.fee ?? 0), method: order.delivery?.method,
          loadingDate: order.delivery?.loadingDate || order.delivery?.dispatchDate,
          loadingSlot: order.delivery?.loadingSlot || order.delivery?.slot,
          dispatchDate: order.delivery?.dispatchDate, slot: order.delivery?.slot,
          addressSnapshot: order.delivery?.addressSnapshot,
          routeLabel: order.delivery?.routeLabel, distanceKm: order.delivery?.distanceKm,
        },
      };
    });
    return { items, total: items.length, page: 1, limit: 50 };
  }
}
