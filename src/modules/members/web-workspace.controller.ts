import { Body, Controller, Delete, Get, Header, Headers, HttpCode, Param, ParseEnumPipe, Patch, Post, Query, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { maxUploadImageBytes } from '../catalog/image-processing';
import { CatalogQueryDto } from '../catalog/catalog-query.dto';
import { MarketplaceAccounts } from './marketplace-account.service';
import { WebWorkspaceService } from './web-workspace.service';
import { ImportProductOffersDto, LocationEntryDto, ProductOfferDto, ProductOfferLocationDto, VehicleProfileDto, WorkspaceEntryDto } from './dto/web-workspace.dto';
import { Section } from './workspace.constants';

@ApiTags('web')
@ApiBearerAuth()
@Controller('web/workspace')
export class WebWorkspaceController {
  constructor(private readonly accounts: MarketplaceAccounts, private readonly workspace: WebWorkspaceService) {}

  @Get('transport/vehicle')
  @Header('Cache-Control', 'private, no-store')
  async getVehicle(@Headers('authorization') authorization: string | undefined) {
    const member = await this.accounts.requireMember(authorization);
    return this.workspace.getVehicle(member);
  }

  @Patch('transport/vehicle')
  @Header('Cache-Control', 'private, no-store')
  async saveVehicle(@Headers('authorization') authorization: string | undefined, @Body() input: VehicleProfileDto) {
    const member = await this.accounts.requireMember(authorization);
    return this.workspace.saveVehicle(member, input);
  }

  @Get(':section')
  async list(@Headers('authorization') authorization: string | undefined,
    @Param('section', new ParseEnumPipe(Section)) section: Section, @Query() { page, limit }: CatalogQueryDto) {
    const member = await this.accounts.requireMember(authorization);
    return this.workspace.list(member, section, page, limit);
  }

  @Get('orchards/options')
  async locationOptions(@Headers('authorization') authorization: string | undefined) {
    const member = await this.accounts.requireMember(authorization);
    return this.workspace.locationOptions(member);
  }

  @Post('orchards/locations')
  @UseInterceptors(FileInterceptor('image', { limits: { fileSize: maxUploadImageBytes, files: 1, fields: 7, fieldSize: 4096 } }))
  async createLocation(@Headers('authorization') authorization: string | undefined, @Body() input: LocationEntryDto,
    @UploadedFile() file?: { buffer: Buffer }) {
    const member = await this.accounts.requireMember(authorization);
    return this.workspace.createLocation(member, input, file);
  }

  @Get('orchards/:id/image')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async locationImage(@Headers('authorization') authorization: string | undefined, @Param('id') id: string): Promise<StreamableFile> {
    const member = await this.accounts.requireMember(authorization);
    return this.workspace.locationImage(member, id);
  }

  @Post('products/offers/import')
  @Header('Cache-Control', 'private, no-store')
  async importOffers(@Headers('authorization') authorization: string | undefined, @Body() input: ImportProductOffersDto) {
    const member = await this.accounts.requireMember(authorization);
    return this.workspace.importOffers(member, input);
  }

  @Patch('products/offers/:id/location')
  async updateOfferLocation(@Headers('authorization') authorization: string | undefined, @Param('id') id: string, @Body() input: ProductOfferLocationDto) {
    const member = await this.accounts.requireMember(authorization);
    return this.workspace.updateOfferLocation(member, id, input);
  }

  @Post('products/offers')
  async createOffer(@Headers('authorization') authorization: string | undefined, @Body() input: ProductOfferDto) {
    const member = await this.accounts.requireMember(authorization);
    return this.workspace.createOffer(member, input);
  }

  @Post(':section')
  async create(@Headers('authorization') authorization: string | undefined, @Param('section', new ParseEnumPipe(Section)) section: Section, @Body() input: WorkspaceEntryDto) {
    const member = await this.accounts.requireMember(authorization);
    return this.workspace.create(member, section, input);
  }

  @Delete(':section/:id')
  @HttpCode(204)
  async remove(@Headers('authorization') authorization: string | undefined, @Param('section', new ParseEnumPipe(Section)) section: Section, @Param('id') id: string) {
    const member = await this.accounts.requireMember(authorization);
    return this.workspace.remove(member, section, id);
  }
}
