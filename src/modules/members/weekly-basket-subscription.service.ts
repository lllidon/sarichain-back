import { Injectable } from '@nestjs/common';
import { Types } from 'mongoose';
import { WeeklyBasketAdminService } from './weekly-basket-admin.service';
import { WeeklyBasketManagementService } from './weekly-basket-management.service';
import { WeeklyBasketOccurrenceService } from './weekly-basket-occurrence.service';
import { WeeklySubscriptionInput } from './weekly-basket.types';

export type { WeeklyFrequency, WeeklyOccurrenceStatus, WeeklySubscriptionInput, WeeklySubscriptionStatus } from './weekly-basket.types';

@Injectable()
export class WeeklyBasketSubscriptionService {
  constructor(
    private readonly management: WeeklyBasketManagementService,
    private readonly occurrences: WeeklyBasketOccurrenceService,
    private readonly admin: WeeklyBasketAdminService,
  ) {}

  read(memberId: Types.ObjectId) { return this.management.read(memberId); }
  create(member: any, input: WeeklySubscriptionInput) { return this.management.create(member, input); }
  update(member: any, input: WeeklySubscriptionInput) { return this.management.update(member, input); }
  pause(memberId: Types.ObjectId) { return this.management.pause(memberId); }
  resume(member: any) { return this.management.resume(member); }
  cancel(memberId: Types.ObjectId) { return this.management.cancel(memberId); }

  cancelOccurrence(memberId: Types.ObjectId, occurrenceId: string) { return this.occurrences.cancelOccurrence(memberId, occurrenceId); }
  claimDueOccurrences(workerId: string, limit = 20, now = new Date()) { return this.occurrences.claimDueOccurrences(workerId, limit, now); }
  releaseOccurrenceClaim(occurrenceId: Types.ObjectId, workerId: string, error: string, retryable = true) { return this.occurrences.releaseOccurrenceClaim(occurrenceId, workerId, error, retryable); }
  completeOccurrence(occurrenceId: Types.ObjectId, workerId: string, orderId: string) { return this.occurrences.completeOccurrence(occurrenceId, workerId, orderId); }
  adminRescheduleOccurrence(id: string, deliveryDate: string, deliveryTime: string) { return this.occurrences.adminRescheduleOccurrence(id, deliveryDate, deliveryTime); }

  adminList(query: Record<string, unknown>) { return this.admin.adminList(query); }
  adminOccurrences(query: Record<string, unknown>) { return this.admin.adminOccurrences(query); }
  adminAggregation(date: string) { return this.admin.adminAggregation(date); }
  adminSummary() { return this.admin.adminSummary(); }
}
