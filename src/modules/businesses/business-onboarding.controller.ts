import {
  Body, Controller, Get, Header, Headers, Param, Patch, Post, Query, Req,
  StreamableFile, UploadedFiles, UseGuards, UseInterceptors,
} from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AccessTokenGuard } from '../auth/access-token.guard';
import { AdminGuard } from '../auth/admin.guard';
import type { AccessRequest } from '../auth/access';
import { BusinessOnboardingService } from './business-onboarding.service';
import { ReviewBusinessApplicationDto, SubmitBusinessApplicationDto } from './business.dto';
import {
  businessApplicationUploadFields,
  MAX_BUSINESS_APPLICATION_DOCUMENT_BYTES,
} from './business-application-documents.service';
import type { BusinessApplicationUploadFiles } from './business-application-documents.service';

@ApiTags('business-onboarding')
@Controller()
export class BusinessOnboardingController {
  constructor(private readonly onboarding: BusinessOnboardingService) {}

  @Post('web/business-applications')
  @ApiBearerAuth()
  @UseInterceptors(FileFieldsInterceptor(businessApplicationUploadFields, {
    limits: { fileSize: MAX_BUSINESS_APPLICATION_DOCUMENT_BYTES, files: 5, fields: 40 },
  }))
  submit(
    @Headers('authorization') authorization: string | undefined,
    @Body() input: SubmitBusinessApplicationDto,
    @UploadedFiles() files: BusinessApplicationUploadFiles,
  ) {
    return this.onboarding.submit(authorization, input, files);
  }

  @Patch('web/business-applications/:id')
  @ApiBearerAuth()
  @UseInterceptors(FileFieldsInterceptor(businessApplicationUploadFields, {
    limits: { fileSize: MAX_BUSINESS_APPLICATION_DOCUMENT_BYTES, files: 5, fields: 40 },
  }))
  updateOwn(
    @Headers('authorization') authorization: string | undefined,
    @Param('id') id: string,
    @Body() input: SubmitBusinessApplicationDto,
    @UploadedFiles() files: BusinessApplicationUploadFiles,
  ) {
    return this.onboarding.updateOwn(authorization, id, input, files);
  }

  @Get('web/business-applications')
  @ApiBearerAuth()
  own(@Headers('authorization') authorization?: string) {
    return this.onboarding.own(authorization);
  }

  @Get('admin/business-applications')
  @ApiBearerAuth()
  @UseGuards(AccessTokenGuard, AdminGuard)
  list(@Query('status') status?: string, @Query('page') page?: string, @Query('limit') limit?: string) {
    return this.onboarding.list(status, Number(page) || 1, Number(limit) || 25);
  }

  @Get('admin/business-applications/:id/documents/:storageKey')
  @ApiBearerAuth()
  @UseGuards(AccessTokenGuard, AdminGuard)
  @Header('Cache-Control', 'private, no-store')
  async downloadDocument(
    @Param('id') id: string,
    @Param('storageKey') storageKey: string,
  ) {
    const file = await this.onboarding.downloadDocument(id, storageKey);
    const disposition = "attachment; filename=business-document; filename*=UTF-8''" + encodeURIComponent(file.fileName);
    return new StreamableFile(file.buffer, { type: file.mimeType, disposition });
  }

  @Patch('admin/business-applications/:id/review')
  @ApiBearerAuth()
  @UseGuards(AccessTokenGuard, AdminGuard)
  review(@Req() request: AccessRequest, @Param('id') id: string, @Body() input: ReviewBusinessApplicationDto) {
    return this.onboarding.review(id, request.userId!, input);
  }

  @Post('admin/business-applications/:id/provision')
  @ApiBearerAuth()
  @UseGuards(AccessTokenGuard, AdminGuard)
  retryProvision(@Param('id') id: string) {
    return this.onboarding.retryProvision(id);
  }
}
