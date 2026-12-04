import { Injectable, NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';
import { OrderPersistenceService } from './order-persistence.service';

@Injectable()
export class WebOrderQueryService {
  constructor(private readonly orderPersistence: OrderPersistenceService) {}

  list(memberId: Types.ObjectId, page: number, limit: number, status?: string) {
    return this.orderPersistence.list(memberId, page, limit, status);
  }

  diagnostics(memberId: Types.ObjectId) {
    return this.orderPersistence.diagnostics(memberId);
  }

  async detail(memberId: Types.ObjectId, orderId: string) {
    const order = await this.orderPersistence.getOrder(memberId, orderId);
    if (!order) throw new NotFoundException('سفارش پیدا نشد.');
    return order;
  }
}
