import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { AccessTokenGuard } from '../auth/access-token.guard';
import { MembersModule } from '../members/members.module';
import { OrganizationModule } from '../organization/organization.module';
import { InspectionsController, OrganizationInspectionsController } from './inspections.controller';
import { InspectionsService } from './inspections.service';
import { InspectionProducerService } from './inspection-producer.service';
import { InspectionInspectorService } from './inspection-inspector.service';
import { InspectionReportService } from './inspection-report.service';
import { InspectionAdminService } from './inspection-admin.service';

@Module({
  imports: [AuthModule, MembersModule, OrganizationModule],
  controllers: [InspectionsController, OrganizationInspectionsController],
  providers: [InspectionsService, InspectionProducerService, InspectionInspectorService, InspectionReportService, InspectionAdminService, AccessTokenGuard],
})
export class InspectionsModule {}
