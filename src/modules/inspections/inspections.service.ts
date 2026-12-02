import { Injectable, OnModuleInit } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';
import { InspectionAdminService } from './inspection-admin.service';
import { InspectionInspectorService } from './inspection-inspector.service';
import { InspectionProducerService } from './inspection-producer.service';
import { InspectionReportService } from './inspection-report.service';
import { InspectionsBaseService } from './inspections.base';
import { SubmitInspectionApplicationDto } from './dto/submit-inspection-application.dto';
import { SubmitInspectionRequestDto } from './dto/submit-inspection-request.dto';
import { SubmitInspectionReportDto } from './dto/submit-inspection-report.dto';
import { UpdateInspectionPolicyDto } from './dto/update-inspection-policy.dto';

@Injectable()
export class InspectionsService extends InspectionsBaseService implements OnModuleInit {
  constructor(
    @InjectConnection() connection: Connection,
    private readonly producerService: InspectionProducerService,
    private readonly inspectorService: InspectionInspectorService,
    private readonly reportService: InspectionReportService,
    private readonly adminService: InspectionAdminService,
  ) { super(connection); }

  async onModuleInit() {
    await Promise.all([
      this.profiles.createIndex({ memberId: 1 }, { unique: true, name: 'uniq_inspector_member' }),
      this.profiles.createIndex({ status: 1, specialties: 1, 'baseLocation.latitude': 1, 'baseLocation.longitude': 1 }),
      this.requests.createIndex({ producerMemberId: 1, createdAt: -1 }),
      this.requests.createIndex({ status: 1, createdAt: -1 }),
      this.assignments.createIndex({ inspectorMemberId: 1, status: 1, createdAt: -1 }),
      this.assignments.createIndex({ requestId: 1, status: 1 }),
      this.reports.createIndex({ requestId: 1, createdAt: -1 }),
      this.photos.createIndex({ reportId: 1 }),
    ]);
    await this.reopenLegacyOffers();
    await this.inspectorService.reopenLegacyOffers();
  }

  overview(memberId: Types.ObjectId) { return this.producerService.overview(memberId); }
  submitApplication(memberId: Types.ObjectId, input: SubmitInspectionApplicationDto) { return this.inspectorService.submitApplication(memberId, input); }
  submitRequest(memberId: Types.ObjectId, input: SubmitInspectionRequestDto) { return this.producerService.submitRequest(memberId, input); }
  volunteerForRequest(memberId: Types.ObjectId, requestId: string) { return this.inspectorService.volunteerForRequest(memberId, requestId); }
  decideAssignment(memberId: Types.ObjectId, assignmentId: string, decision: unknown, availabilityIndex: unknown) { return this.inspectorService.decideAssignment(memberId, assignmentId, decision, availabilityIndex); }
  submitReport(memberId: Types.ObjectId, assignmentId: string, body: SubmitInspectionReportDto, files: Array<{ buffer: Buffer; mimetype: string }> = []) { return this.reportService.submitReport(memberId, assignmentId, body, files); }
  readPhoto(memberId: Types.ObjectId, reportId: string, photoId: string) { return this.reportService.readPhoto(memberId, reportId, photoId); }
  adminOverview() { return this.adminService.adminOverview(); }
  reviewApplication(memberIdText: string, status: unknown, note: unknown, actor: string) { return this.adminService.reviewApplication(memberIdText, status, note, actor); }
  reviewRequest(requestId: string, status: unknown, note: unknown, actor: string) { return this.adminService.reviewRequest(requestId, status, note, actor); }
  readPolicy() { return this.adminService.readPolicy(); }
  savePolicy(input: UpdateInspectionPolicyDto) { return this.adminService.savePolicy(input); }
}
