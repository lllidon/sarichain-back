import { Body, Controller, Get, Headers, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AccessTokenGuard } from '../auth/access-token.guard';
import { AdminGuard } from '../auth/admin.guard';
import type { AccessRequest } from '../auth/access';
import { BusinessOnboardingService } from './business-onboarding.service';
import { ReviewBusinessApplicationDto, SubmitBusinessApplicationDto } from './business.dto';

@ApiTags('business-onboarding')
@Controller()
export class BusinessOnboardingController {
  constructor(private readonly onboarding: BusinessOnboardingService) {}

  @Post('web/business-applications')
  @ApiBearerAuth()
  submit(@Headers('authorization') authorization: string | undefined, @Body() input: SubmitBusinessApplicationDto) {
    return this.onboarding.submit(authorization, input);
  }

  @Patch('web/business-applications/:id')
  @ApiBearerAuth()
  updateOwn(
    @Headers('authorization') authorization: string | undefined,
    @Param('id') id: string,
    @Body() input: SubmitBusinessApplicationDto,
  ) {
    return this.onboarding.updateOwn(authorization, id, input);
  }

  @Get('web/business-applications')
  @ApiBearerAuth()
  own(@Headers('authorization') authorization?: string) {
    return this.onboarding.own(authorization);
  }

  @Get('members/business-applications')
  @ApiBearerAuth()
  @UseGuards(AccessTokenGuard, AdminGuard)
  list(@Query('status') status?: string, @Query('page') page?: string, @Query('limit') limit?: string) {
    return this.onboarding.list(status, Number(page) || 1, Number(limit) || 25);
  }

  @Patch('members/business-applications/:id/review')
  @ApiBearerAuth()
  @UseGuards(AccessTokenGuard, AdminGuard)
  review(@Req() request: AccessRequest, @Param('id') id: string, @Body() input: ReviewBusinessApplicationDto) {
    return this.onboarding.review(id, request.userId!, input);
  }

  @Post('members/business-applications/:id/provision')
  @ApiBearerAuth()
  @UseGuards(AccessTokenGuard, AdminGuard)
  retryProvision(@Param('id') id: string) {
    return this.onboarding.retryProvision(id);
  }
}
