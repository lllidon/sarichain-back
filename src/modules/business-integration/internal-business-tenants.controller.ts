import { Body, Controller, Get, Headers, Post, Query, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { InternalServiceGuard } from './internal-service.guard';
import { ResolveBusinessTenantDto } from './resolve-business-tenant.dto';
import { BusinessTenantRegistryService } from '../businesses/business-tenant-registry.service';

@ApiExcludeController()
@Controller('internal/business-tenants')
@UseGuards(InternalServiceGuard)
export class InternalBusinessTenantsController {
  constructor(private readonly tenants: BusinessTenantRegistryService) {}

  @Get('active')
  listActive(@Query('afterId') afterId?: string, @Query('limit') limit?: string) {
    return this.tenants.listActive(afterId, Number(limit) || 100);
  }

  @Post('resolve')
  resolve(
    @Headers('authorization') authorization: string | undefined,
    @Body() input: ResolveBusinessTenantDto,
  ) {
    return this.tenants.resolve({
      authorization,
      businessId: input.businessId,
      businessCode: input.businessCode,
      businessName: input.businessName,
    });
  }
}
