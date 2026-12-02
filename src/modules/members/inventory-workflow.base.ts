import { Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { ClientSession, Connection } from 'mongoose';
import { Actor } from './inventory-workflow.types';
import { STAGING_WAREHOUSE_ID } from './inventory-workflow.constants';

export abstract class InventoryWorkflowBaseService {
  constructor(protected readonly connection: Connection) {}

  protected get db() { return this.connection.db!; }

  protected async ensureIndexes() {
    await Promise.all([
      this.db.collection<any>('inventoryReservations').createIndex({ orderId: 1, status: 1 }, { name: 'ix_inventory_reservations_order_status' }),
      this.db.collection<any>('inventoryMovements').createIndex({ orderId: 1, occurredAt: 1 }, { name: 'ix_inventory_movements_order_time' }),
      this.db.collection<any>('stagingWarehouseBalances').createIndex({ warehouseId: 1, productId: 1 }, { unique: true, name: 'uq_staging_product_balance' }),
      this.db.collection<any>('orderProcessingLogs').createIndex({ orderId: 1, occurredAt: 1 }, { name: 'ix_order_processing_logs_timeline' }),
      this.db.collection<any>('accountingOutbox').createIndex({ status: 1, createdAt: 1 }, { name: 'ix_accounting_outbox_status_created' }),
    ]);
  }

  protected async ensureIndexes() {
    await Promise.all([
      this.db.collection<any>('inventoryReservations').createIndex({ orderId: 1, status: 1 }, { name: 'ix_inventory_reservations_order_status' }),
      this.db.collection<any>('inventoryMovements').createIndex({ orderId: 1, occurredAt: 1 }, { name: 'ix_inventory_movements_order_time' }),
      this.db.collection<any>('stagingWarehouseBalances').createIndex({ warehouseId: 1, productId: 1 }, { unique: true, name: 'uq_staging_product_balance' }),
      this.db.collection<any>('orderProcessingLogs').createIndex({ orderId: 1, occurredAt: 1 }, { name: 'ix_order_processing_logs_timeline' }),
      this.db.collection<any>('accountingOutbox').createIndex({ status: 1, createdAt: 1 }, { name: 'ix_accounting_outbox_status_created' }),
    ]);
  }

  protected async log(session: ClientSession | undefined, input: {
    orderId: string; stage: string; status: 'started' | 'succeeded' | 'failed';
    actor: Actor; correlationId: string; details?: Record<string, unknown>; error?: string;
  }) {
    await this.db.collection<any>('orderProcessingLogs').insertOne({
      orderId: input.orderId, stage: input.stage, status: input.status,
      actor: input.actor, correlationId: input.correlationId,
      details: input.details ?? {}, error: input.error,
      occurredAt: new Date(), schemaVersion: 1,
    }, { session });
  }
}
