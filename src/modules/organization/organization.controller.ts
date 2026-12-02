import { Body, Controller, Get, Header, Param, ParseEnumPipe, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AccessTokenGuard } from '../auth/access-token.guard';
import { AllowClient, type AccessRequest } from '../auth/access';
import { AdminGuard } from '../auth/admin.guard';
import { CatalogQueryDto } from '../catalog/catalog-query.dto';
import { TransportZoneTariffsDto } from '../members/transport-orders';
import { OrganizationService } from './organization.service';
import { SettingsList } from './organization.constants';
import { SettingsInputDto, TransportOrderReviewDto } from './dto/organization.dto';

@ApiTags('organization')
@ApiBearerAuth()
@UseGuards(AccessTokenGuard)
@Controller('organization')
export class OrganizationController {
  constructor(private readonly organization: OrganizationService) {}

  @Get('transport-orders')
  @UseGuards(AdminGuard)
  @Header('Cache-Control', 'private, no-store')
  listTransportOrders(@Query() query: CatalogQueryDto) { return this.organization.listTransportOrders(query); }

  @Patch('transport-orders/:id')
  @UseGuards(AdminGuard)
  reviewTransportOrder(@Param('id') id: string, @Body() input: TransportOrderReviewDto) {
    return this.organization.reviewTransportOrder(id, input);
  }

  @Get('transport-zone-tariffs')
  @UseGuards(AdminGuard)
  @Header('Cache-Control', 'private, no-store')
  getTransportZoneTariffs() { return this.organization.getTransportZoneTariffs(); }

  @Patch('transport-zone-tariffs')
  @UseGuards(AdminGuard)
  saveTransportZoneTariffs(@Body() input: TransportZoneTariffsDto) { return this.organization.saveTransportZoneTariffs(input); }

  @Get('transport-vehicles')
  @UseGuards(AdminGuard)
  @Header('Cache-Control', 'private, no-store')
  listTransportVehicles(@Query() query: CatalogQueryDto) { return this.organization.listTransportVehicles(query); }

  @Get('orders')
  @AllowClient()
  @Header('Cache-Control', 'private, no-store')
  listOrders(@Req() { access }: AccessRequest, @Query() query: CatalogQueryDto) { return this.organization.listOrders(access, query); }

  @Get(':list')
  @Header('Cache-Control', 'private, no-store')
  list(@Param('list', new ParseEnumPipe(SettingsList)) list: SettingsList, @Req() { access }: AccessRequest) {
    return this.organization.list(list, access);
  }

  @Post(':list')
  @UseGuards(AdminGuard)
  create(@Param('list', new ParseEnumPipe(SettingsList)) list: SettingsList, @Body() input: SettingsInputDto) {
    return this.organization.create(list, input);
  }

  @Patch(':list/:id')
  @UseGuards(AdminGuard)
  update(@Param('list', new ParseEnumPipe(SettingsList)) list: SettingsList, @Param('id') id: string, @Body() input: SettingsInputDto) {
    return this.organization.update(list, id, input);
  }
}
