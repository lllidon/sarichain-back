import { Module } from '@nestjs/common';
import { CatalogModule } from '../catalog/catalog.module';
import { BrandsModule } from '../brands/brands.module';
import { CategoriesModule } from '../categories/categories.module';
import { MembersModule } from '../members/members.module';
import { ProductsModule } from '../products/products.module';
import { BusinessesModule } from '../businesses/businesses.module';
import { InternalBusinessCatalogController } from './internal-business-catalog.controller';
import { InternalBusinessTenantsController } from './internal-business-tenants.controller';
import { InternalBusinessOrdersController } from './internal-business-orders.controller';
import { InternalServiceGuard } from './internal-service.guard';

@Module({
  imports: [MembersModule, BusinessesModule, CatalogModule, ProductsModule, CategoriesModule, BrandsModule],
  controllers: [InternalBusinessTenantsController, InternalBusinessCatalogController, InternalBusinessOrdersController],
  providers: [InternalServiceGuard],
})
export class BusinessIntegrationModule {}
