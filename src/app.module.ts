import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from './modules/auth/auth.module';
import { DirectoryModule } from './modules/directory/directory.module';
import { LocationsModule } from './modules/locations/locations.module';
import { OrganizationModule } from './modules/organization/organization.module';
import { MembersModule } from './modules/members/members.module';
import { InspectionsModule } from './modules/inspections/inspections.module';
import { CatalogModule } from './modules/catalog/catalog.module';
import { HomeSlidesModule } from './modules/home-slides/home-slides.module';
import { VisitorTrackingModule } from './modules/visitor-tracking/visitor-tracking.module';
import { LogisticsModule } from './modules/logistics/logistics.module';
import { BusinessIntegrationModule } from './modules/business-integration/business-integration.module';
import { validateEnvironment } from './config/environment';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validate: validateEnvironment,
    }),
    MongooseModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        uri: config.getOrThrow<string>('MONGODB_URI'),
        dbName: 'sarichain',
      }),
    }),
    AuthModule,
    CatalogModule,
    HomeSlidesModule,
    OrganizationModule,
    LocationsModule,
    MembersModule,
    InspectionsModule,
    DirectoryModule,
    VisitorTrackingModule,
    LogisticsModule,
    BusinessIntegrationModule,
  ],
})
export class AppModule {}
