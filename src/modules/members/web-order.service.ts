import { Injectable } from '@nestjs/common';
import { Types } from 'mongoose';
import { WebOrderCheckoutService } from './web-order-checkout.service';
import { WebOrderPickupService } from './web-order-pickup.service';
import { WebOrderQueryService } from './web-order-query.service';
import { WebOrderDto } from './dto/web-order.dto';

@Injectable()
export class WebOrderService {
  constructor(
    private readonly checkout: WebOrderCheckoutService,
    private readonly pickup: WebOrderPickupService,
    private readonly queries: WebOrderQueryService,
  ) {}

  list(memberId: Types.ObjectId, page: number, limit: number, status?: string) { return this.queries.list(memberId, page, limit, status); }
  diagnostics(memberId: Types.ObjectId) { return this.queries.diagnostics(memberId); }
  detail(memberId: Types.ObjectId, orderId: string) { return this.queries.detail(memberId, orderId); }
  confirmFarmPickup(member: any, orderId: string) { return this.pickup.confirmFarmPickup(member, orderId); }
  create(member: any, visitorId: string | undefined, sessionId: string | undefined, input: WebOrderDto) {
    return this.checkout.create(member, visitorId, sessionId, input);
  }
}
