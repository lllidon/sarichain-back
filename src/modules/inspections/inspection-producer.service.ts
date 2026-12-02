import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types, isObjectIdOrHexString } from 'mongoose';
import { cleanText, distanceKm, validCoordinates, validProductionLocation } from './inspections.calculations';
import { InspectionsBaseService } from './inspections.base';
import { activeAssignmentStates, locationTypes } from './inspections.constants';
import { ProductionLocation } from './inspections.types';
import { SubmitInspectionRequestDto } from './dto/submit-inspection-request.dto';

@Injectable()
export class InspectionProducerService extends InspectionsBaseService {
  constructor(@InjectConnection() connection: Connection) { super(connection); }

  async overview(memberId: Types.ObjectId) {
    await this.expireOffers();
    const [profile, locations, requests, assignments] = await Promise.all([
      this.profiles.findOne({ memberId }),
      this.locations.find({ section: 'orchards', memberId }, {
        projection: { title: 1, location: 1, createdAt: 1 },
      }).sort({ createdAt: -1 }).limit(100).toArray(),
      this.requests.find({ producerMemberId: memberId }).sort({ createdAt: -1 }).limit(50).toArray(),
      this.assignments.find({ inspectorMemberId: memberId, status: { $in: activeAssignmentStates } })
        .sort({ createdAt: -1 }).limit(50).toArray(),
    ]);
    const requestIds = assignments.map(row => row.requestId);
    const assignedRequests = requestIds.length
      ? await this.requests.find({ _id: { $in: requestIds } }).toArray() : [];
    const byId = new Map(assignedRequests.map(row => [String(row._id), row]));
    let nearbyLocations: Array<Record<string, any>> = [];
    if (profile?.status === 'approved') {
      const candidates = await this.locations.find({
        section: 'orchards', memberId: { $ne: memberId },
      }, { projection: { title: 1, location: 1, createdAt: 1 } }).sort({ createdAt: -1 }).limit(2000).toArray();
      const eligibleSites: Array<{ row: any; location: ProductionLocation; distance: number }> = [];
      for (const row of candidates) {
        const location = row.location;
        if (!validProductionLocation(location)) continue;
        const productionLocation = location;
        const matchesSpecialty = profile.specialties?.includes('all-crops') ||
          profile.specialties?.includes('crop_quality') ||
          profile.specialties?.includes(productionLocation.type);
        if (!matchesSpecialty) continue;
        const distance = distanceKm(profile.baseLocation, productionLocation);
        if (distance <= Number(profile.serviceRadiusKm || 0)) {
          eligibleSites.push({ row, location: productionLocation, distance });
        }
      }
      nearbyLocations = eligibleSites
        .sort((a, b) => a.distance - b.distance).slice(0, 50)
        .map(({ row, location, distance }) => ({
          id: String(row._id), title: row.title, type: location.type,
          city: location.city, province: location.province,
          latitude: location.latitude, longitude: location.longitude,
          distanceKm: Math.round(distance * 10) / 10,
        }));
    }
    return {
      inspectorProfile: profile ? {
        status: profile.status, specialties: profile.specialties, serviceRadiusKm: profile.serviceRadiusKm,
        baseLocation: profile.baseLocation, biography: profile.biography, reviewNote: profile.reviewNote,
      } : null,
      nearbyLocations,
      availableRequests: profile?.status === 'approved'
        ? await this.availableRequestsForInspector(memberId, profile) : [],
      locations: locations.map(row => ({
        id: String(row._id), title: row.title, type: row.location?.type,
        city: row.location?.city, province: row.location?.province,
        latitude: row.location?.latitude, longitude: row.location?.longitude,
      })),
      requests: requests.map(row => this.publicRequest(row)),
      assignments: assignments.map(row => ({
        id: String(row._id), status: row.status, offeredAt: row.offeredAt, expiresAt: row.expiresAt,
        request: this.publicRequest(byId.get(String(row.requestId))),
      })),
    };
  }

  async submitRequest(memberId: Types.ObjectId, input: SubmitInspectionRequestDto) {
    if (!isObjectIdOrHexString(input.locationId)) throw new BadRequestException('موقعیت تولیدی را انتخاب کنید.');
    const location = await this.locations.findOne({
      _id: new Types.ObjectId(input.locationId), section: 'orchards', memberId,
    });
    if (!location?.location || !validCoordinates(location.location)) {
      throw new BadRequestException('موقعیت انتخاب‌شده فاقد مختصات معتبر است.');
    }
    const acreage = Number(input.acreage);
    if (!Number.isFinite(acreage) || acreage <= 0 || acreage > 100000) throw new BadRequestException('مساحت باید عددی مثبت بر حسب هکتار باشد.');
    const inspectionType = input.inspectionType;
    if (typeof inspectionType !== 'string' || !locationTypes.includes(inspectionType as typeof locationTypes[number])) {
      throw new BadRequestException('نوع محل تولید برای نظارت معتبر نیست.');
    }
    if (!Array.isArray(input.availability) || !input.availability.length || input.availability.length > 3 ||
      input.availability.some((slot: any) => !slot || !/^\d{4}-\d{2}-\d{2}$/.test(slot.date || '') ||
        !/^([01]\d|2[0-3]):[0-5]\d$/.test(slot.startTime || '') ||
        !/^([01]\d|2[0-3]):[0-5]\d$/.test(slot.endTime || '') || slot.endTime <= slot.startTime ||
        slot.date < new Date().toISOString().slice(0, 10))) {
      throw new BadRequestException('حداقل یک بازه بازدید معتبر در آینده ثبت کنید.');
    }
    const expectedProductionKg = input.expectedProductionKg == null ? null : Number(input.expectedProductionKg);
    const previousProductionKg = input.previousProductionKg == null ? null : Number(input.previousProductionKg);
    for (const value of [expectedProductionKg, previousProductionKg]) {
      if (value !== null && (!Number.isFinite(value) || value < 0 || value > 1_000_000_000)) {
        throw new BadRequestException('حجم تولید باید صفر یا عددی مثبت بر حسب کیلوگرم باشد.');
      }
    }
    const policy = await this.policy();
    const historyProductionKg = Math.max(expectedProductionKg || 0, previousProductionKg || 0);
    const varietyCount = cleanText(input.varieties, 300).split(/[،,؛;]/).map((item: string) => item.trim()).filter(Boolean).length;
    const typeMultiplier = Number(policy.typeMultipliers?.[inspectionType] || 1);
    const historyMultiplier = previousProductionKg ? Number(policy.historyMultiplier || 1) : 1;
    const varietyMultiplier = 1 + Math.min(5, varietyCount) * Number(policy.varietyMultiplier || 0);
    const rewardKarsha = Math.round((Number(policy.baseKarsha) + acreage * Number(policy.perHectareKarsha) +
      historyProductionKg / 1000 * Number(policy.perThousandKgKarsha)) * typeMultiplier * historyMultiplier * varietyMultiplier * 100000000) / 100000000;
    const now = new Date();
    const document = {
      producerMemberId: memberId, producerSnapshot: await this.snapshot(memberId),
      locationId: location._id, locationTitle: location.title, locationDetails: location.details || '',
      location: location.location, acreage, inspectionType,
      cropType: cleanText(input.cropType, 100), varieties: cleanText(input.varieties, 300),
      expectedProductionKg, previousProductionKg,
      pesticideNotes: cleanText(input.pesticideNotes, 1000),
      fertilizerNotes: cleanText(input.fertilizerNotes, 1000), notes: cleanText(input.notes, 1500),
      availability: input.availability.map((slot: any) => ({
        date: slot.date, startTime: slot.startTime, endTime: slot.endTime,
      })),
      rewardKarsha, status: 'awaiting_inspector', createdAt: now, updatedAt: now,
      assignmentAttempts: 0, rejectedInspectorIds: [],
    };
    const result = await this.requests.insertOne(document);
    return this.publicRequest({ ...document, _id: result.insertedId });
  }
}
