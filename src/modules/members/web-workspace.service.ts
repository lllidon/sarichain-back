import { Injectable, StreamableFile } from '@nestjs/common';
import { CatalogQueryDto } from '../catalog/catalog-query.dto';
import { ImportProductOffersDto, LocationEntryDto, ProductOfferDto, ProductOfferLocationDto, VehicleProfileDto, WorkspaceEntryDto } from './dto/web-workspace.dto';
import { Section } from './workspace.constants';
import { WorkspaceEntryService } from './workspace-entry.service';
import { WorkspaceOfferService } from './workspace-offer.service';
import { WorkspaceVehicleService } from './workspace-vehicle.service';

@Injectable()
export class WebWorkspaceService {
  constructor(
    private readonly entries: WorkspaceEntryService,
    private readonly offers: WorkspaceOfferService,
    private readonly vehicles: WorkspaceVehicleService,
  ) {}

  getVehicle(member: any) { return this.vehicles.getVehicle(member); }
  saveVehicle(member: any, input: VehicleProfileDto) { return this.vehicles.saveVehicle(member, input); }
  list(member: any, section: Section, page: number, limit: number) { return this.entries.list(member, section, page, limit); }
  locationOptions(member: any) { return this.entries.locationOptions(member); }
  createLocation(member: any, input: LocationEntryDto, file?: { buffer: Buffer }) { return this.entries.createLocation(member, input, file); }
  locationImage(member: any, id: string): Promise<StreamableFile> { return this.entries.locationImage(member, id); }
  importOffers(member: any, input: ImportProductOffersDto) { return this.offers.importOffers(member, input); }
  updateOfferLocation(member: any, id: string, input: ProductOfferLocationDto) { return this.offers.updateOfferLocation(member, id, input); }
  createOffer(member: any, input: ProductOfferDto) { return this.offers.createOffer(member, input); }
  create(member: any, section: Section, input: WorkspaceEntryDto) { return this.entries.create(member, section, input); }
  remove(member: any, section: Section, id: string) { return this.entries.remove(member, section, id); }
}
