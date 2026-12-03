import { Body, Controller, Headers, Post, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { MarketplaceAccounts } from '../members/marketplace-account.service';
import { InternalServiceGuard } from './internal-service.guard';
import { ResolveBusinessTenantDto } from './resolve-business-tenant.dto';

@ApiExcludeController()
@Controller('internal/business-tenants')
@UseGuards(InternalServiceGuard)
export class InternalBusinessTenantsController {
  constructor(private readonly marketplace: MarketplaceAccounts) {}

  @Post('resolve')
  resolve(
    @Headers('authorization') authorization: string | undefined,
    @Body() input: ResolveBusinessTenantDto,
  ) {
    return this.marketplace.resolveBusinessTenant(authorization, input.businessId, input.businessName);
  }
}
