import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types, isObjectIdOrHexString } from 'mongoose';
import { cleanText, distanceKm, validCoordinates } from './inspections.calculations';
import { InspectionsBaseService } from './inspections.base';
import { activeAssignmentStates, specialties } from './inspections.constants';
import { SubmitInspectionApplicationDto } from './dto/submit-inspection-application.dto';

@Injectable()
export class InspectionInspectorService extends InspectionsBaseService {
  constructor(@InjectConnection() connection: Connection) { super(connection); }

  async submitApplication(memberId: Types.ObjectId, input: SubmitInspectionApplicationDto) {
    if (!Array.isArray(input.specialties) || !input.specialties.length || input.specialties.length > 6 ||
      input.specialties.some((item: unknown) => typeof item !== 'string' || !specialties.includes(item as typeof specialties[number]))) {
      throw new BadRequestException('حداقل یک تخصص معتبر برای نظارت انتخاب کنید.');
    }
    const baseLocation = {
      latitude: Number(input.latitude), longitude: Number(input.longitude),
    };
    if (!validCoordinates(baseLocation)) throw new BadRequestException('مختصات پایگاه فعالیت ناظر معتبر نیست.');
    const serviceRadiusKm = Number(input.serviceRadiusKm);
    if (!Number.isFinite(serviceRadiusKm) || serviceRadiusKm < 1 || serviceRadiusKm > 300) {
      throw new BadRequestException('شعاع فعالیت باید بین ۱ تا ۳۰۰ کیلومتر باشد.');
    }
    const biography = cleanText(input.biography, 1000);
    const existing = await this.profiles.findOne({ memberId });
    if (existing?.status === 'approved') throw new ConflictException('صلاحیت نظارت شما قبلاً تأیید شده است.');
    const now = new Date();
    await this.profiles.updateOne({ memberId }, {
      $set: {
        memberId, specialties: [...new Set(input.specialties)], baseLocation, serviceRadiusKm,
        biography, status: 'pending', submittedAt: now, updatedAt: now,
        ...(existing?.status === 'rejected' ? { reviewNote: '' } : {}),
      },
      $setOnInsert: { createdAt: now },
    }, { upsert: true });
    return { status: 'pending' };
  }

  async volunteerForRequest(memberId: Types.ObjectId, requestId: string) {
    if (!isObjectIdOrHexString(requestId)) throw new BadRequestException('شناسه درخواست نظارت معتبر نیست.');
    await this.expireOffers();

    const profile = await this.profiles.findOne({ memberId, status: 'approved' });
    if (!profile || profile.isActive === false || !validCoordinates(profile.baseLocation)) {
      throw new ConflictException('برای اعلام آمادگی، ابتدا باید صلاحیت و موقعیت فعالیت ناظر تأیید شده باشد.');
    }
    const policy = await this.policy();
    const activeCount = await this.assignments.countDocuments({
      inspectorMemberId: memberId, status: { $in: activeAssignmentStates },
    });
    if (activeCount >= Number(policy.maxActiveAssignments || 4)) {
      throw new ConflictException('ظرفیت مأموریت‌های فعال شما تکمیل شده است.');
    }

    const requestFilter = {
      _id: new Types.ObjectId(requestId),
      status: 'awaiting_inspector',
      producerMemberId: { $ne: memberId },
      rejectedInspectorIds: { $nin: [memberId] },
    };
    const request = await this.requests.findOne(requestFilter);
    if (!request) throw new ConflictException('این درخواست دیگر در برد نظارت قابل انتخاب نیست.');
    if (!validCoordinates(request.location)) {
      throw new ConflictException('موقعیت درخواست نظارت مختصات معتبر ندارد.');
    }
    const matchesSpecialty = profile.specialties?.includes('all-crops') ||
      profile.specialties?.includes('crop_quality') ||
      profile.specialties?.includes(request.inspectionType);
    if (!matchesSpecialty) throw new ConflictException('تخصص شما با این درخواست نظارت مطابقت ندارد.');

    const distance = distanceKm(profile.baseLocation, request.location);
    if (distance > Number(profile.serviceRadiusKm || 0)) {
      throw new ConflictException('این محل خارج از شعاع فعالیت ثبت‌شده شماست.');
    }

    const now = new Date();
    const assignmentId = new Types.ObjectId();
    const claimed = await this.requests.updateOne(requestFilter, {
      $set: {
        status: 'offered', assignmentId, assignedInspectorId: memberId, updatedAt: now,
      },
      $inc: { assignmentAttempts: 1 },
    });
    if (!claimed.modifiedCount) {
      throw new ConflictException('این درخواست هم‌زمان توسط ناظر دیگری انتخاب شده است.');
    }

    const expiresAt = new Date(now.getTime() + Number(policy.offerMinutes || 90) * 60_000);
    try {
      await this.assignments.insertOne({
        _id: assignmentId, requestId: request._id, inspectorMemberId: memberId,
        status: 'offered', distanceKm: Math.round(distance * 10) / 10,
        volunteeredAt: now, offeredAt: now, expiresAt, createdAt: now,
      });
    } catch (error) {
      await this.requests.updateOne({ _id: request._id, status: 'offered', assignmentId }, {
        $set: { status: 'awaiting_inspector', updatedAt: new Date() },
        $unset: { assignmentId: '', assignedInspectorId: '' },
      });
      throw error;
    }

    return { status: 'offered', assignmentId: String(assignmentId), expiresAt };
  }

  async decideAssignment(memberId: Types.ObjectId, assignmentId: string, decision: unknown, availabilityIndex: unknown) {
    if (!isObjectIdOrHexString(assignmentId) || !['accept', 'decline'].includes(String(decision))) {
      throw new BadRequestException('تصمیم یا شناسه مأموریت معتبر نیست.');
    }
    await this.expireOffers();
    const assignment = await this.assignments.findOne({
      _id: new Types.ObjectId(assignmentId), inspectorMemberId: memberId, status: 'offered',
    });
    if (!assignment) throw new NotFoundException('این مأموریت دیگر در دسترس شما نیست.');
    const request = await this.requests.findOne({ _id: assignment.requestId });
    if (!request) throw new NotFoundException('درخواست نظارت پیدا نشد.');
    const now = new Date();
    if (decision === 'decline') {
      await this.assignments.updateOne({ _id: assignment._id, status: 'offered' }, { $set: { status: 'declined', closedAt: now } });
      await this.requests.updateOne({ _id: request._id, status: 'offered', assignmentId: assignment._id }, {
        $addToSet: { rejectedInspectorIds: memberId },
        $set: { status: 'awaiting_inspector', updatedAt: now },
        $unset: { assignmentId: '', assignedInspectorId: '' },
      });
      return { status: 'declined' };
    }
    const inspectorProfile = await this.profiles.findOne({ memberId, status: 'approved' });
    if (!inspectorProfile) throw new ConflictException('صلاحیت نظارت شما فعال نیست.');
    const index = Number(availabilityIndex);
    if (!Number.isInteger(index) || index < 0 || index >= request.availability.length) {
      throw new BadRequestException('بازه پیشنهادی بازدید را انتخاب کنید.');
    }
    const selected = request.availability[index];
    const sameDay = await this.assignments.find({
      inspectorMemberId: memberId, status: 'accepted', 'selectedAvailability.date': selected.date,
    }).toArray();
    const overlaps = sameDay.some(row => {
      const slot = row.selectedAvailability;
      return slot && selected.startTime < slot.endTime && selected.endTime > slot.startTime;
    });
    if (overlaps) throw new ConflictException('در این بازه زمانی مأموریت دیگری پذیرفته‌اید؛ زمان دیگری را انتخاب کنید.');
    await this.assignments.updateOne({ _id: assignment._id, status: 'offered' }, {
      $set: { status: 'accepted', acceptedAt: now, selectedAvailability: selected },
    });
    await this.requests.updateOne({ _id: request._id }, {
      $set: { status: 'scheduled', scheduledVisit: selected, updatedAt: now },
    });
    return { status: 'accepted', scheduledVisit: request.availability[index] };
  }

  async reopenLegacyOffers() {
    return super.reopenLegacyOffers();
  }
}
