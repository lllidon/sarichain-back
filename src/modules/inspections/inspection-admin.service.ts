import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types, isObjectIdOrHexString } from 'mongoose';
import { KarshaLedgerService } from '../members/karsha-ledger.service';
import { cleanText } from './inspections.calculations';
import { InspectionsBaseService } from './inspections.base';
import { UpdateInspectionPolicyDto } from './dto/update-inspection-policy.dto';

@Injectable()
export class InspectionAdminService extends InspectionsBaseService {
  constructor(
    @InjectConnection() connection: Connection,
    private readonly karsha: KarshaLedgerService,
  ) { super(connection); }

  async adminOverview() {
    const [applications, requests, reports, sites] = await Promise.all([
      this.profiles.find({ status: 'pending' }).sort({ submittedAt: 1 }).limit(100).toArray(),
      this.requests.find({}).sort({ createdAt: -1 }).limit(100).toArray(),
      this.reports.find({ status: 'pending_review' }).sort({ createdAt: 1 }).limit(100).toArray(),
      this.locations.find({ section: 'orchards' }, { projection: { title: 1, location: 1, memberId: 1, createdAt: 1 } })
        .sort({ createdAt: -1 }).limit(500).toArray(),
    ]);
    const memberIds = [...new Map([
      ...applications.map(row => [String(row.memberId), row.memberId] as const),
      ...requests.map(row => [String(row.producerMemberId), row.producerMemberId] as const),
      ...reports.map(row => [String(row.inspectorMemberId), row.inspectorMemberId] as const),
      ...sites.map(row => [String(row.memberId), row.memberId] as const),
    ]).values()];
    const members = memberIds.length ? await this.members.find({ _id: { $in: memberIds } }, {
      projection: { fullName: 1, phone: 1, organization: 1, city: 1, province: 1 },
    }).toArray() : [];
    const memberMap = new Map(members.map(row => [String(row._id), row]));
    const requestMap = new Map(requests.map(row => [String(row._id), row]));
    const applicationsView = applications.map(row => ({
      memberId: String(row.memberId), specialties: row.specialties, baseLocation: row.baseLocation,
      serviceRadiusKm: row.serviceRadiusKm, biography: row.biography, submittedAt: row.submittedAt,
      member: memberMap.get(String(row.memberId)),
    }));
    const reportsView = await Promise.all(reports.map(async row => {
      const photos = await this.photos.find({ reportId: row._id }).toArray();
      return {
        id: String(row._id), requestId: String(row.requestId), assignmentId: String(row.assignmentId),
        inspectorMemberId: String(row.inspectorMemberId), qualityScore: row.qualityScore,
        qualityGrade: row.qualityGrade, observations: row.observations,
        pesticideAssessment: row.pesticideAssessment, fertilizerAssessment: row.fertilizerAssessment,
        recommendations: row.recommendations, estimatedYieldKg: row.estimatedYieldKg,
        photoIds: photos.map(photo => String(photo._id)),
        photos: photos.map(photo => ({
          id: String(photo._id),
          dataUrl: 'data:' + photo.mimeType + ';base64,' + photo.data.value().toString('base64'),
        })),
        createdAt: row.createdAt, inspector: memberMap.get(String(row.inspectorMemberId)),
        request: this.publicRequest(requestMap.get(String(row.requestId))),
      };
    }));
    return {
      applications: applicationsView,
      locations: sites.map(row => ({
        id: String(row._id), title: row.title, type: row.location?.type,
        city: row.location?.city, province: row.location?.province,
        latitude: row.location?.latitude, longitude: row.location?.longitude,
        producer: memberMap.get(String(row.memberId)), createdAt: row.createdAt,
      })),
      requests: requests.map(row => ({
        ...this.publicRequest(row), producerMemberId: String(row.producerMemberId),
        producer: memberMap.get(String(row.producerMemberId)),
      })),
      reports: reportsView,
    };
  }

  async reviewApplication(memberIdText: string, status: unknown, note: unknown, actor: string) {
    if (!isObjectIdOrHexString(memberIdText) || !['approved', 'rejected'].includes(String(status)) ||
      (note !== undefined && (typeof note !== 'string' || note.length > 500))) {
      throw new BadRequestException('تصمیم یا شناسه درخواست معتبر نیست.');
    }
    const memberId = new Types.ObjectId(memberIdText);
    const profile = await this.profiles.findOne({ memberId, status: 'pending' });
    if (!profile) throw new NotFoundException('درخواست ناظر در انتظار بررسی پیدا نشد.');
    const now = new Date();
    await this.profiles.updateOne({ _id: profile._id, status: 'pending' }, {
      $set: { status, reviewNote: cleanText(note, 500), reviewedAt: now, reviewedBy: actor, updatedAt: now },
    });
    return { memberId: memberIdText, status };
  }

  async reviewRequest(requestId: string, status: unknown, note: unknown, actor: string) {
    if (!isObjectIdOrHexString(requestId) || !['approved', 'rejected'].includes(String(status)) ||
      (note !== undefined && (typeof note !== 'string' || note.length > 500))) {
      throw new BadRequestException('تصمیم یا شناسه گزارش معتبر نیست.');
    }
    const request = await this.requests.findOne({ _id: new Types.ObjectId(requestId), status: 'pending_review' });
    if (!request?.reportId) throw new NotFoundException('گزارش در انتظار بررسی پیدا نشد.');
    const report = await this.reports.findOne({ _id: request.reportId, status: 'pending_review' });
    if (!report) throw new NotFoundException('گزارش در انتظار بررسی پیدا نشد.');
    const now = new Date();
    if (status === 'approved') {
      await this.karsha.credit(String(report.inspectorMemberId), Number(request.rewardKarsha), {
        reason: 'پاداش مأموریت نظارت تأییدشده',
        actor, idempotencyKey: 'inspection-reward:' + String(request._id), kind: 'inspection_reward',
      });
      await this.reports.updateOne({ _id: report._id, status: 'pending_review' }, {
        $set: { status: 'approved', reviewedAt: now, reviewedBy: actor, reviewNote: cleanText(note, 500) },
      });
      await this.assignments.updateOne({ _id: report.assignmentId }, { $set: { status: 'completed', completedAt: now } });
      await this.requests.updateOne({ _id: request._id, status: 'pending_review' }, {
        $set: { status: 'completed', reviewedAt: now, reviewedBy: actor, reviewNote: cleanText(note, 500), updatedAt: now },
      });
    } else {
      await this.reports.updateOne({ _id: report._id, status: 'pending_review' }, {
        $set: { status: 'rejected', reviewedAt: now, reviewedBy: actor, reviewNote: cleanText(note, 500) },
      });
      await this.assignments.updateOne({ _id: report.assignmentId }, { $set: { status: 'accepted', reviewNote: cleanText(note, 500) } });
      await this.requests.updateOne({ _id: request._id, status: 'pending_review' }, {
        $set: { status: 'revision_required', reviewNote: cleanText(note, 500), updatedAt: now },
      });
    }
    return { id: requestId, status };
  }

  async readPolicy() {
    const policy = await this.policy();
    return { ...policy, boardLimit: Number(policy.boardLimit) || 10 };
  }

  async savePolicy(input: UpdateInspectionPolicyDto) {
    const fields = ['baseKarsha', 'perHectareKarsha', 'perThousandKgKarsha', 'maxActiveAssignments', 'boardLimit', 'offerMinutes'] as const;
    const numeric = Object.fromEntries(fields.map(key => [key, Number(input[key])])) as Record<typeof fields[number], number>;
    const types = ['orchard', 'farmland', 'greenhouse', 'nursery'] as const;
    const typeMultipliers = Object.fromEntries(types.map(key => [key, Number(input.typeMultipliers[key])])) as Record<typeof types[number], number>;
    const valid = Number.isFinite(numeric.baseKarsha) && numeric.baseKarsha > 0 && numeric.baseKarsha <= 100000 &&
      Number.isFinite(numeric.perHectareKarsha) && numeric.perHectareKarsha >= 0 && numeric.perHectareKarsha <= 100000 &&
      Number.isFinite(numeric.perThousandKgKarsha) && numeric.perThousandKgKarsha >= 0 && numeric.perThousandKgKarsha <= 100000 &&
      Number.isFinite(Number(input.historyMultiplier)) && Number(input.historyMultiplier) >= 1 && Number(input.historyMultiplier) <= 3 &&
      Number.isFinite(Number(input.varietyMultiplier)) && Number(input.varietyMultiplier) >= 0 && Number(input.varietyMultiplier) <= 0.5 &&
      types.every(key => Number.isFinite(typeMultipliers[key]) && typeMultipliers[key] >= 0.5 && typeMultipliers[key] <= 3) &&
      Number.isInteger(numeric.maxActiveAssignments) && numeric.maxActiveAssignments >= 1 && numeric.maxActiveAssignments <= 50 &&
      Number.isInteger(numeric.boardLimit) && numeric.boardLimit >= 1 && numeric.boardLimit <= 50 &&
      Number.isInteger(numeric.offerMinutes) && numeric.offerMinutes >= 5 && numeric.offerMinutes <= 1440;
    if (!valid) throw new BadRequestException('مقادیر سیاست نظارت معتبر نیستند.');
    await this.policies.updateOne({ _id: 'default' }, {
      $set: { ...numeric, typeMultipliers, historyMultiplier: Number(input.historyMultiplier),
        varietyMultiplier: Number(input.varietyMultiplier), updatedAt: new Date() },
      $unset: { nearestPoolSize: '' },
      $setOnInsert: { createdAt: new Date() },
    }, { upsert: true });
    return this.policy();
  }
}
