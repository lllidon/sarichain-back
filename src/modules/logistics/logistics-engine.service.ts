import { Injectable, OnModuleInit } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';
import { LogisticsBatchingService } from './logistics-batching.service';
import { LogisticsDriverOffersService } from './logistics-driver-offers.service';
import { LogisticsPolicyService } from './logistics-policy.service';
import { LogisticsShipmentLifecycleService } from './logistics-shipment-lifecycle.service';
import { UpdateLogisticsPolicyDto } from './dto/update-logistics-policy.dto';
import { LogisticsPolicy } from './logistics.types';
export type { LogisticsPolicy, LogisticsVehicleType } from './logistics.types';

@Injectable()
export class LogisticsEngineService implements OnModuleInit {

  constructor(
    @InjectConnection() private readonly connection: Connection,
    private readonly policyService: LogisticsPolicyService,
    private readonly driverOffers: LogisticsDriverOffersService,
    private readonly batching: LogisticsBatchingService,
    private readonly shipmentLifecycle: LogisticsShipmentLifecycleService,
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
    return this.driverOffers.assertSingleOrderEligible(driverId, orderId);
  }

  async filterSingleOrderOffers(driverId: Types.ObjectId, rows: any[]) {
    return this.driverOffers.filterSingleOrderOffers(driverId, rows);
  }

  async listDriverOffers(driverId: Types.ObjectId) {
    return this.driverOffers.listDriverOffers(driverId);
  }

  async runBatching() {
    return this.batching.runBatching();
  }

  async acceptShipment(driver: any, shipmentId: string, loadingDate: string, loadingSlot: string) {
    return this.shipmentLifecycle.acceptShipment(driver, shipmentId, loadingDate, loadingSlot);
  }

  async completeShipmentForOrder(orderId: string) {
    return this.shipmentLifecycle.completeShipmentForOrder(orderId);
  }

  async listAdminShipments(status?: string) {
    const filter = status ? { status } : {};
    return this.shipments.find(filter).sort({ createdAt: -1 }).limit(200).toArray();
  }
}
