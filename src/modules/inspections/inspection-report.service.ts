import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, mongo, Types, isObjectIdOrHexString } from 'mongoose';
import { maxUploadImageBytes, prepareUploadedImage } from '../catalog/image-processing';
import { cleanText } from './inspections.calculations';
import { InspectionsBaseService } from './inspections.base';
import { SubmitInspectionReportDto } from './dto/submit-inspection-report.dto';

@Injectable()
export class InspectionReportService extends InspectionsBaseService {
  constructor(@InjectConnection() connection: Connection) { super(connection); }

  async submitReport(memberId: Types.ObjectId, assignmentId: string, body: SubmitInspectionReportDto, files: Array<{ buffer: Buffer; mimetype: string }> = []) {
    if (!isObjectIdOrHexString(assignmentId)) throw new BadRequestException('شناسه مأموریت معتبر نیست.');
    const assignment = await this.assignments.findOne({
      _id: new Types.ObjectId(assignmentId), inspectorMemberId: memberId, status: 'accepted',
    });
    if (!assignment) throw new NotFoundException('ابتدا مأموریت را بپذیرید یا وضعیت آن تغییر کرده است.');
    if (files.length > 8 || files.some(file => !file.buffer || file.buffer.length > maxUploadImageBytes)) {
      throw new BadRequestException('حداکثر ۸ تصویر و حجم مجاز هر تصویر را رعایت کنید.');
    }
    const qualityScore = Number(body.qualityScore);
    if (!Number.isInteger(qualityScore) || qualityScore < 1 || qualityScore > 5) {
      throw new BadRequestException('امتیاز کیفیت باید بین ۱ تا ۵ باشد.');
    }
    const qualityGrade = body.qualityGrade;
    if (!['A', 'B', 'C', 'reject'].includes(qualityGrade)) throw new BadRequestException('درجه کیفی معتبر نیست.');
    const request = await this.requests.findOne({ _id: assignment.requestId });
    if (!request) throw new NotFoundException('درخواست نظارت پیدا نشد.');
    const observations = cleanText(body.observations, 2000);
    if (!observations) throw new BadRequestException('شرح مشاهدات بازدید الزامی است.');
    const report = {
      requestId: request._id, assignmentId: assignment._id, inspectorMemberId: memberId,
      producerMemberId: request.producerMemberId, qualityScore, qualityGrade,
      observations,
      pesticideAssessment: cleanText(body.pesticideAssessment, 1500),
      fertilizerAssessment: cleanText(body.fertilizerAssessment, 1500),
      recommendations: cleanText(body.recommendations, 2000),
      estimatedYieldKg: body.estimatedYieldKg === '' || body.estimatedYieldKg == null ? null : Number(body.estimatedYieldKg),
      status: 'pending_review', createdAt: new Date(),
    };
    if (report.estimatedYieldKg !== null && (!Number.isFinite(report.estimatedYieldKg) || report.estimatedYieldKg < 0 || report.estimatedYieldKg > 1_000_000_000)) {
      throw new BadRequestException('برآورد تولید باید عددی معتبر بر حسب کیلوگرم باشد.');
    }
    const preparedImages = await Promise.all(files.map(file => prepareUploadedImage(file.buffer)));
    const result = await this.reports.insertOne(report);
    const photoIds: Types.ObjectId[] = [];
    for (const image of preparedImages) {
      const photo = await this.photos.insertOne({
        reportId: result.insertedId, data: new mongo.Binary(image.data), mimeType: image.type, createdAt: new Date(),
      });
      photoIds.push(photo.insertedId);
    }
    await this.reports.updateOne({ _id: result.insertedId }, { $set: { photoIds } });
    await this.assignments.updateOne({ _id: assignment._id }, { $set: { status: 'report_submitted', reportId: result.insertedId, reportSubmittedAt: new Date() } });
    await this.requests.updateOne({ _id: request._id }, { $set: { status: 'pending_review', reportId: result.insertedId, updatedAt: new Date() } });
    return { id: String(result.insertedId), status: 'pending_review', photoCount: photoIds.length };
  }

  async readPhoto(memberId: Types.ObjectId, reportId: string, photoId: string) {
    if (!isObjectIdOrHexString(reportId) || !isObjectIdOrHexString(photoId)) throw new NotFoundException();
    const report = await this.reports.findOne({
      _id: new Types.ObjectId(reportId), $or: [{ producerMemberId: memberId }, { inspectorMemberId: memberId }],
    });
    if (!report) throw new NotFoundException();
    const photo = await this.photos.findOne({ _id: new Types.ObjectId(photoId), reportId: report._id });
    if (!photo?.data || !photo.mimeType) throw new NotFoundException();
    return { buffer: photo.data.value(), mimeType: photo.mimeType };
  }
}
