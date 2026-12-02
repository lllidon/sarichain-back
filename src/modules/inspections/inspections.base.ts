import { Connection, Types } from 'mongoose';
import { activeAssignmentStates } from './inspections.constants';
import { distanceKm, validCoordinates } from './inspections.calculations';
import { InspectionPolicyDocument } from './inspections.types';

export abstract class InspectionsBaseService {
  constructor(protected readonly connection: Connection) {}

  protected get db() {
    if (!this.connection.db) throw new Error('MongoDB is not connected.');
    return this.connection.db;
  }
  protected get profiles() { return this.db.collection('inspection_inspector_profiles'); }
  protected get requests() { return this.db.collection('inspection_requests'); }
  protected get assignments() { return this.db.collection('inspection_assignments'); }
  protected get reports() { return this.db.collection('inspection_reports'); }
  protected get photos() { return this.db.collection('inspection_report_photos'); }
  protected get locations() { return this.db.collection('web_workspace_entries'); }
  protected get members() { return this.db.collection('members'); }
  protected get policies() { return this.db.collection<InspectionPolicyDocument>('inspection_policies'); }

  protected async policy() {
    await this.policies.updateOne({ _id: 'default' }, {
      $setOnInsert: {
        _id: 'default', baseKarsha: 3, perHectareKarsha: 1.5, perThousandKgKarsha: 0.25,
        typeMultipliers: { orchard: 1.15, farmland: 1, greenhouse: 1.3, nursery: 1.1 },
        historyMultiplier: 1.05, varietyMultiplier: 0.02,
        maxActiveAssignments: 4, boardLimit: 10, offerMinutes: 90, updatedAt: new Date(),
      },
    }, { upsert: true });
    return (await this.policies.findOne({ _id: 'default' }))!;
  }

  protected async snapshot(memberId: Types.ObjectId) {
    const member = await this.members.findOne({ _id: memberId }, {
      projection: { fullName: 1, phone: 1, organization: 1, province: 1, city: 1 },
    });
    return member ? {
      fullName: member.fullName || 'عضو ساری‌چین', phone: member.phone,
      organization: member.organization, province: member.province, city: member.city,
    } : {};
  }

  protected async availableRequestsForInspector(memberId: Types.ObjectId, profile: any) {
    if (profile.isActive === false || !validCoordinates(profile.baseLocation)) return [];
    const policy = await this.policy();
    const activeCount = await this.assignments.countDocuments({
      inspectorMemberId: memberId, status: { $in: activeAssignmentStates },
    });
    if (activeCount >= Number(policy.maxActiveAssignments || 4)) return [];

    const requests = await this.requests.find({
      status: 'awaiting_inspector',
      producerMemberId: { $ne: memberId },
      rejectedInspectorIds: { $nin: [memberId] },
    }).sort({ createdAt: -1 }).limit(500).toArray();
    const eligible: Array<{ request: any; distance: number }> = [];
    for (const request of requests) {
      if (!validCoordinates(request.location)) continue;
      const matchesSpecialty = profile.specialties?.includes('all-crops') ||
        profile.specialties?.includes('crop_quality') ||
        profile.specialties?.includes(request.inspectionType);
      if (!matchesSpecialty) continue;
      const distance = distanceKm(profile.baseLocation, request.location);
      if (distance > Number(profile.serviceRadiusKm || 0)) continue;
      eligible.push({ request, distance });
    }

    return eligible
      .sort((a, b) => a.distance - b.distance ||
        new Date(b.request.createdAt || 0).getTime() - new Date(a.request.createdAt || 0).getTime())
      .slice(0, Math.max(1, Math.min(50, Number(policy.boardLimit) || 10)))
      .map(({ request, distance }) => ({
        ...this.publicRequest(request),
        location: {
          city: request.location?.city,
          province: request.location?.province,
        },
        locationDetails: undefined,
        notes: undefined,
        pesticideNotes: undefined,
        fertilizerNotes: undefined,
        producer: request.producerSnapshot ? {
          fullName: request.producerSnapshot.fullName || 'عضو ساری‌چین',
        } : undefined,
        distanceKm: Math.round(distance * 10) / 10,
      }));
  }

  protected publicRequest(row: any) {
    if (!row) return null;
    return {
      id: String(row._id), status: row.status, locationId: String(row.locationId),
      locationTitle: row.locationTitle, location: row.location, locationDetails: row.locationDetails,
      producer: row.producerSnapshot, acreage: row.acreage,
      inspectionType: row.inspectionType, cropType: row.cropType, varieties: row.varieties,
      expectedProductionKg: row.expectedProductionKg, previousProductionKg: row.previousProductionKg,
      pesticideNotes: row.pesticideNotes, fertilizerNotes: row.fertilizerNotes, notes: row.notes,
      availability: row.availability, rewardKarsha: row.rewardKarsha, createdAt: row.createdAt,
      assignmentId: row.assignmentId ? String(row.assignmentId) : undefined,
      scheduledVisit: row.scheduledVisit,
      reportId: row.reportId ? String(row.reportId) : undefined,
      reviewNote: row.reviewNote,
    };
  }

  protected async reopenLegacyOffers() {
    const legacyOffers = await this.assignments.find({
      status: 'offered', volunteeredAt: { $exists: false },
    }).limit(500).toArray();
    for (const assignment of legacyOffers) {
      const now = new Date();
      const changed = await this.assignments.updateOne({
        _id: assignment._id, status: 'offered', volunteeredAt: { $exists: false },
      }, {
        $set: { status: 'reopened', closedAt: now, reopenReason: 'opportunity_board_migration' },
      });
      if (!changed.modifiedCount) continue;
      await this.requests.updateOne({
        _id: assignment.requestId, status: 'offered', assignmentId: assignment._id,
      }, {
        $set: { status: 'awaiting_inspector', updatedAt: now },
        $unset: { assignmentId: '', assignedInspectorId: '' },
      });
    }
  }

  protected async expireOffers() {
    const expired = await this.assignments.find({ status: 'offered', expiresAt: { $lte: new Date() } }).limit(100).toArray();
    for (const assignment of expired) {
      const changed = await this.assignments.updateOne({ _id: assignment._id, status: 'offered' }, {
        $set: { status: 'expired', closedAt: new Date() },
      });
      if (!changed.modifiedCount) continue;
      await this.requests.updateOne({
        _id: assignment.requestId, status: 'offered', assignmentId: assignment._id,
      }, {
        $addToSet: { rejectedInspectorIds: assignment.inspectorMemberId },
        $set: { status: 'awaiting_inspector', updatedAt: new Date() },
        $unset: { assignmentId: '', assignedInspectorId: '' },
      });
    }
  }
}
