import { Body, Controller, Get, Header, Param, Patch, Put, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AccessTokenGuard } from '../auth/access-token.guard';
import { AdminGuard } from '../auth/admin.guard';
import { AccessRequest } from '../auth/access';
import { StoreOrderUpdateDto, SaveStoreOrderBoardConfigDto } from './dto/store-order.dto';
import { StoreOrdersService } from './store-orders.service';

@ApiTags('organization')
@ApiBearerAuth()
@UseGuards(AccessTokenGuard, AdminGuard)
@Controller('organization/store-orders')
export class StoreOrdersController {
  constructor(private readonly storeOrders: StoreOrdersService) {}

  @Get('board-config')
  getBoardConfig() { return this.storeOrders.getBoardConfig(); }

  @Put('board-config')
  saveBoardConfig(@Body() input: SaveStoreOrderBoardConfigDto) { return this.storeOrders.saveBoardConfig(input); }

  @Get()
  @Header('Cache-Control', 'private, no-store')
  list(@Req() _request: AccessRequest, @Query() query: Record<string, unknown>) {
    return this.storeOrders.list(query);
  }

  @Get(':id')
  @Header('Cache-Control', 'private, no-store')
  detail(@Param('id') id: string) { return this.storeOrders.detail(id); }

  @Patch(':id')
  update(@Param('id') id: string, @Body() input: StoreOrderUpdateDto, @Req() request: AccessRequest) {
    return this.storeOrders.update(id, input, request);
  }
}
