import { Injectable } from '@nestjs/common';
import type { AccessContext } from '../auth/access';
import { CatalogQueryDto } from '../catalog/catalog-query.dto';
import { TransportZoneTariffsDto } from '../members/transport-orders';
import { SettingsList } from './organization.constants';
import { TransportOrderReviewDto, SettingsInputDto } from './dto/organization.dto';
import { OrganizationOrdersService } from './organization-orders.service';
import { OrganizationSettingsService } from './organization-settings.service';
import { OrganizationTransportService } from './organization-transport.service';

@Injectable()
export class OrganizationService {
  constructor(
    private readonly transport: OrganizationTransportService,
    private readonly orders: OrganizationOrdersService,
    private readonly settings: OrganizationSettingsService,
  ) {}

  listTransportOrders(query: CatalogQueryDto) { return this.transport.listTransportOrders(query); }
  reviewTransportOrder(id: string, input: TransportOrderReviewDto) { return this.transport.reviewTransportOrder(id, input); }
  getTransportZoneTariffs() { return this.transport.getTransportZoneTariffs(); }
  saveTransportZoneTariffs(input: TransportZoneTariffsDto) { return this.transport.saveTransportZoneTariffs(input); }
  listTransportVehicles(query: CatalogQueryDto) { return this.transport.listTransportVehicles(query); }
  listOrders(access: AccessContext, query: CatalogQueryDto) { return this.orders.listOrders(access, query); }
  list(list: SettingsList, access: AccessContext) { return this.settings.list(list, access); }
  create(list: SettingsList, input: SettingsInputDto) { return this.settings.create(list, input); }
  update(list: SettingsList, id: string, input: SettingsInputDto) { return this.settings.update(list, id, input); }
}
