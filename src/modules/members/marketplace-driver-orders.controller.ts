import { Body, Controller, Get, Header, Headers, Param, Patch } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { MarketplaceDriverOrderService } from './marketplace-driver-order.service';
import { DriverDeliveryCodeDto, DriverScheduleDto } from './dto/driver-order.dto';

@ApiTags('driver-orders')
@ApiBearerAuth()
@Controller('web/workspace/driver/orders')
export class MarketplaceDriverOrdersController {
  constructor(private readonly orders: MarketplaceDriverOrderService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  list(@Headers('authorization') authorization?: string) { return this.orders.list(authorization); }

  @Patch(':orderId/accept')
  @Header('Cache-Control', 'private, no-store')
  accept(@Headers('authorization') authorization: string | undefined, @Param('orderId') orderId: string, @Body() input: DriverScheduleDto) {
    return this.orders.accept(authorization, orderId, input);
  }

  @Patch(':orderId/pickup')
  @Header('Cache-Control', 'private, no-store')
  pickup(@Headers('authorization') authorization: string | undefined, @Param('orderId') orderId: string) {
    return this.orders.pickup(authorization, orderId);
  }

  @Patch(':orderId/deliver')
  @Header('Cache-Control', 'private, no-store')
  deliver(@Headers('authorization') authorization: string | undefined, @Param('orderId') orderId: string, @Body() input: DriverDeliveryCodeDto) {
    return this.orders.deliver(authorization, orderId, input);
  }
}
