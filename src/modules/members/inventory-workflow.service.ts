import { Injectable } from '@nestjs/common';
import { Types } from 'mongoose';
import { InventoryAccountingPostingService } from './inventory-accounting-posting.service';
import { InventoryReservationService } from './inventory-reservation.service';
import { InventoryStockQueryService } from './inventory-stock-query.service';
import { Actor, InventoryMovementFilters } from './inventory-workflow.types';

export type { Actor, InventoryMovementFilters } from './inventory-workflow.types';

@Injectable()
export class InventoryWorkflowService {
  constructor(
    private readonly reservations: InventoryReservationService,
    private readonly accounting: InventoryAccountingPostingService,
    private readonly stock: InventoryStockQueryService,
  ) {}

  getProductStockSummary(search = '', page = 1, limit = 20) { return this.stock.getProductStockSummary(search, page, limit); }
  getStagingBalances() { return this.stock.getStagingBalances(); }
  stageOrder(orderId: string, actor: Actor, correlationId: string) { return this.reservations.stageOrder(orderId, actor, correlationId); }
  stageBusinessOrder(orderId: string, businessId: string, coreMemberId: string, offerIds: string[], actor: Actor, correlationId: string) {
    return this.reservations.stageOrder(orderId, actor, correlationId, { businessId, coreMemberId, offerIds });
  }
  releaseStagedOrder(orderId: string, reason: string, actor: Actor, correlationId: string) { return this.reservations.releaseStagedOrder(orderId, reason, actor, correlationId); }
  confirmAccountingPosting(orderId: string, externalDocumentId: string, actor: Actor, correlationId: string) { return this.accounting.confirmAccountingPosting(orderId, externalDocumentId, actor, correlationId); }
  confirmBusinessAccountingPosting(orderId: string, businessId: string, coreMemberId: string, externalDocumentId: string, actor: Actor, correlationId: string) {
    return this.accounting.confirmBusinessAccountingPosting(orderId, businessId, coreMemberId, externalDocumentId, actor, correlationId);
  }
  getMovements(filters: InventoryMovementFilters) { return this.stock.getMovements(filters); }
  getOrderLogs(orderId: string) { return this.stock.getOrderLogs(orderId); }
}
