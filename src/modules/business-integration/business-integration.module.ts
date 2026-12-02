import { Module } from '@nestjs/common';
import { CatalogModule } from '../catalog/catalog.module';
import { MembersModule } from '../members/members.module';
import { InternalBusinessCatalogController } from './internal-business-catalog.controller';
import { InternalBusinessTenantsController } from './internal-business-tenants.controller';
import { InternalServiceGuard } from './internal-service.guard';

@Module({
  imports: [MembersModule, CatalogModule],
  controllers: [InternalBusinessTenantsController, InternalBusinessCatalogController],
  providers: [InternalServiceGuard],
})
export class BusinessIntegrationModule {}
