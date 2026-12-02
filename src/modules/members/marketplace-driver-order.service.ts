import { Injectable } from '@nestjs/common';
import { DriverDeliveryCodeDto, DriverScheduleDto } from './dto/driver-order.dto';
import { DriverOrderAcceptanceService } from './driver-order-acceptance.service';
import { DriverOrderDeliveryService } from './driver-order-delivery.service';
import { DriverOrderPickupService } from './driver-order-pickup.service';
import { DriverOrderQueryService } from './driver-order-query.service';

@Injectable()
export class MarketplaceDriverOrderService {
  constructor(
    private readonly queries: DriverOrderQueryService,
    private readonly acceptance: DriverOrderAcceptanceService,
    private readonly pickupService: DriverOrderPickupService,
    private readonly deliveryService: DriverOrderDeliveryService,
  ) {}

  list(authorization?: string) { return this.queries.list(authorization); }
  accept(authorization: string | undefined, orderId: string, input: DriverScheduleDto) { return this.acceptance.accept(authorization, orderId, input); }
  pickup(authorization: string | undefined, orderId: string) { return this.pickupService.pickup(authorization, orderId); }
  deliver(authorization: string | undefined, orderId: string, input: DriverDeliveryCodeDto) { return this.deliveryService.deliver(authorization, orderId, input); }
}
