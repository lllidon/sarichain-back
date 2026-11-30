import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { AccessTokenGuard } from '../auth/access-token.guard';
import { AdminGuard } from '../auth/admin.guard';
import { MembersModule } from '../members/members.module';
import { VisitorTrackingAdminController, VisitorTrackingWebController } from './visitor-tracking.controller';
import { VisitorTrackingService } from './visitor-tracking.service';

@Module({
  imports: [AuthModule, MembersModule],
  controllers: [VisitorTrackingWebController, VisitorTrackingAdminController],
  providers: [VisitorTrackingService, AccessTokenGuard, AdminGuard],
})
export class VisitorTrackingModule {}
