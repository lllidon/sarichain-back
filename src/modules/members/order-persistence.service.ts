import { Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';
import { OrderPersistenceCreateService } from './order-persistence-create.service';
import { OrderPersistenceQueryService } from './order-persistence-query.service';
import { OrderCreateInput } from './order-persistence.types';
import { OrderPersistenceBaseService } from './order-persistence.base';

export type { OrderCreateInput, OrderItemInput } from './order-persistence.types';

@Injectable()
export class OrderPersistenceService extends OrderPersistenceBaseService {
  constructor(
    @InjectConnection() connection: Connection,
    private readonly creator: OrderPersistenceCreateService,
    private readonly queries: OrderPersistenceQueryService,
  ) { super(connection); }

  create(input: OrderCreateInput) { return this.creator.create(input); }
  list(memberId: Types.ObjectId, page: number, limit: number, status?: string) { return this.queries.list(memberId, page, limit, status); }
  getOrder(memberId: Types.ObjectId, orderId: string) { return this.queries.getOrder(memberId, orderId); }
  diagnostics(memberId: Types.ObjectId) { return this.queries.diagnostics(memberId); }

  ensureIndexes() { return super.ensureIndexes(); }
  recordWorkflowLog(input: Parameters<OrderPersistenceBaseService['recordWorkflowLog']>[0]) { return super.recordWorkflowLog(input); }
  findExisting(id: string, signature: string, memberId: Types.ObjectId) { return super.findExisting(id, signature, memberId); }
  summary(order: any) { return super.summary(order); }
}
