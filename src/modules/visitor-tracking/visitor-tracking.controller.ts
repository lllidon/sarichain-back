import { Body, Controller, Get, Headers, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ThrottlerGuard } from '@nestjs/throttler';
import { AccessTokenGuard } from '../auth/access-token.guard';
import { AdminGuard } from '../auth/admin.guard';
import { EndVisitorSessionDto, StartVisitorSessionDto, TrackingListQueryDto, VisitorEventDto } from './visitor-tracking.dto';
import { VisitorTrackingService } from './visitor-tracking.service';

@ApiTags('visitor-tracking')
@Controller('web/tracking')
export class VisitorTrackingWebController {
  constructor(private readonly tracking: VisitorTrackingService) {}

  @Post('session/start')
  @UseGuards(ThrottlerGuard)
  start(
    @Body() input: StartVisitorSessionDto,
    @Headers('authorization') authorization?: string,
    @Headers('user-agent') userAgent?: string,
  ) {
    return this.tracking.startSession(input, authorization, userAgent);
  }

  @Post('events')
  @UseGuards(ThrottlerGuard)
  @ApiBearerAuth()
  event(@Body() input: VisitorEventDto, @Headers('authorization') authorization?: string) {
    return this.tracking.recordEvent(input, authorization);
  }

  @Post('session/end')
  @UseGuards(ThrottlerGuard)
  @ApiBearerAuth()
  end(@Body() input: EndVisitorSessionDto, @Headers('authorization') authorization?: string) {
    return this.tracking.endSession(input, authorization);
  }
}

@ApiTags('visitor-tracking')
@ApiBearerAuth()
@Controller('tracking')
@UseGuards(AccessTokenGuard, AdminGuard)
export class VisitorTrackingAdminController {
  constructor(private readonly tracking: VisitorTrackingService) {}

  @Get('visitors') visitors(@Query() query: TrackingListQueryDto) { return this.tracking.listVisitors(query); }
  @Get('sessions') sessions(@Query() query: TrackingListQueryDto) { return this.tracking.listSessions(query); }
  @Get('events') events(@Query() query: TrackingListQueryDto) { return this.tracking.listEvents(query); }
  @Get('audit') audit(@Query() query: TrackingListQueryDto) { return this.tracking.listAudit(query); }
}
