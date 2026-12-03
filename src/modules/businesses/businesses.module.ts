import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from '../auth/auth.module';
import { AccessTokenGuard } from '../auth/access-token.guard';
import { AdminGuard } from '../auth/admin.guard';
import { MembersModule } from '../members/members.module';
import { LocationsModule } from '../locations/locations.module';
import { BusinessApplicationDocumentsService } from './business-application-documents.service';
import { businessModels } from './business.schemas';
import { BusinessOnboardingController } from './business-onboarding.controller';
import { BusinessOnboardingService } from './business-onboarding.service';
import { BusinessProvisioningService } from './business-provisioning.service';
import { BusinessTenantRegistryService } from './business-tenant-registry.service';

@Module({
  // Register guards in this module's context. AuthModule exports JwtModule and
  // its User model connection so AccessTokenGuard can resolve both dependencies.
  imports: [AuthModule, MembersModule, LocationsModule, MongooseModule.forFeature(businessModels)],
  controllers: [BusinessOnboardingController],
  providers: [
    AccessTokenGuard,
    AdminGuard,
    BusinessApplicationDocumentsService,
    BusinessOnboardingService,
    BusinessProvisioningService,
    BusinessTenantRegistryService,
  ],
  exports: [BusinessTenantRegistryService],
})
export class BusinessesModule {}
