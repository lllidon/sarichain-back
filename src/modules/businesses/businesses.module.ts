import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { MembersModule } from '../members/members.module';
import { businessModels } from './business.schemas';
import { BusinessOnboardingController } from './business-onboarding.controller';
import { BusinessOnboardingService } from './business-onboarding.service';
import { BusinessProvisioningService } from './business-provisioning.service';
import { BusinessTenantRegistryService } from './business-tenant-registry.service';

@Module({
  imports: [MembersModule, MongooseModule.forFeature(businessModels)],
  controllers: [BusinessOnboardingController],
  providers: [BusinessOnboardingService, BusinessProvisioningService, BusinessTenantRegistryService],
  exports: [BusinessTenantRegistryService],
})
export class BusinessesModule {}
