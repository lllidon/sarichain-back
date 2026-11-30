import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { AccessTokenGuard } from '../auth/access-token.guard';
import { AdminGuard } from '../auth/admin.guard';
import { MembersModule } from '../members/members.module';
import { ThrottlerModule } from '@nestjs/throttler';
import { VisitorTrackingAdminController, VisitorTrackingWebController } from './visitor-tracking.controller';
import { VisitorTrackingService } from './visitor-tracking.service';

@Module({
  imports: [AuthModule, MembersModule, ThrottlerModule.forRoot([{ ttl: 60_000, limit: 120 }])],
  controllers: [VisitorTrackingWebController, VisitorTrackingAdminController],
  providers: [VisitorTrackingService, AccessTokenGuard, AdminGuard],
})
export class VisitorTrackingModule {}
