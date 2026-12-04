import { Body, Controller, Get, Header, Headers, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CatalogQueryDto } from '../catalog/catalog-query.dto';
import { MarketplaceAccounts } from './marketplace-account.service';
import { WebOrderService } from './web-order.service';
import { WebDeliveryQuoteService } from './web-delivery-quote.service';
import { DeliveryQuoteRequestDto, WebOrderDto } from './dto/web-order.dto';

@ApiTags('web')
@Controller('web/delivery-options')
export class WebDeliveryController {
  constructor(private readonly delivery: WebDeliveryQuoteService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  options() { return this.delivery.options(); }

  @Post()
  @Header('Cache-Control', 'no-store')
  quote(@Body() input: DeliveryQuoteRequestDto) { return this.delivery.quote(input); }
}

@ApiTags('web')
@ApiBearerAuth()
@Controller('web/orders')
export class WebOrdersController {
  constructor(
    private readonly accounts: MarketplaceAccounts,
    private readonly orders: WebOrderService,
  ) {}

  @Get()
  async list(@Headers('authorization') authorization: string | undefined, @Query() { page, limit }: CatalogQueryDto, @Query('status') status?: string) {
    const member = await this.accounts.requireMember(authorization);
    return this.orders.list(member._id, page, limit, status);
  }

  @Get('diagnostics')
  @Header('Cache-Control', 'private, no-store')
  async diagnostics(@Headers('authorization') authorization: string | undefined) {
    const member = await this.accounts.requireMember(authorization);
    return this.orders.diagnostics(member._id);
  }

  @Get(':orderId')
  @Header('Cache-Control', 'private, no-store')
  async detail(@Headers('authorization') authorization: string | undefined, @Param('orderId') orderId: string) {
    const member = await this.accounts.requireMember(authorization);
    return this.orders.detail(member._id, orderId);
  }

  @Post(':orderId/confirm-pickup')
  @Header('Cache-Control', 'private, no-store')
  async confirmFarmPickup(@Headers('authorization') authorization: string | undefined, @Param('orderId') orderId: string) {
    const member = await this.accounts.requireMember(authorization);
    return this.orders.confirmFarmPickup(member, orderId);
  }

  @Post()
  async create(
    @Headers('authorization') authorization: string | undefined,
    @Headers('x-dehaat-visitor-id') visitorId: string | undefined,
    @Headers('x-dehaat-session-id') sessionId: string | undefined,
    @Body() input: WebOrderDto,
  ) {
    const member = await this.accounts.requireMember(authorization);
    return this.orders.create(member, visitorId, sessionId, input);
  }
}
