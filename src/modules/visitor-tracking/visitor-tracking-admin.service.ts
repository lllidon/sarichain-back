import { Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection } from 'mongoose';
import { VisitorTrackingBaseService } from './visitor-tracking.base';
import { TrackingListQuery } from './visitor-tracking.types';

@Injectable()
export class VisitorTrackingAdminService extends VisitorTrackingBaseService {
  constructor(@InjectConnection() connection: Connection) { super(connection); }

  private page(query: { page?: string; limit?: string }) {
    const page = Math.max(1, Math.min(10000, Number.parseInt(query.page ?? '1', 10) || 1));
    const limit = Math.max(1, Math.min(100, Number.parseInt(query.limit ?? '20', 10) || 20));
    return { page, limit, skip: (page - 1) * limit };
  }
  private regex(search?: string) {
    const value = (search ?? '').trim().slice(0, 100);
    return value ? new RegExp(value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') : undefined;
  }
  async listVisitors(query: TrackingListQuery) {
    const { page, limit, skip } = this.page(query); const regex = this.regex(query.search);
    const filter = regex ? { $or: [{ visitorId: regex }, { memberId: regex }] } : {};
    const [items, total] = await Promise.all([
      this.visitors.find(filter).sort({ lastSeenAt: -1 }).skip(skip).limit(limit).toArray(),
      this.visitors.countDocuments(filter),
    ]);
    return { items, total, page, limit };
  }
  async listSessions(query: TrackingListQuery) {
    const { page, limit, skip } = this.page(query); const regex = this.regex(query.search);
    const filter = regex ? { $or: [{ visitorId: regex }, { memberId: regex }, { _id: regex }] } : {};
    const [items, total] = await Promise.all([
      this.sessions.find(filter).sort({ startedAt: -1 }).skip(skip).limit(limit).toArray(),
      this.sessions.countDocuments(filter),
    ]);
    return { items, total, page, limit };
  }
  async listEvents(query: TrackingListQuery) {
    const { page, limit, skip } = this.page(query); const regex = this.regex(query.search);
    const filter = regex ? { $or: [{ visitorId: regex }, { memberId: regex }, { sessionId: regex }, { eventName: regex }] } : {};
    const [items, total] = await Promise.all([
      this.events.find(filter).sort({ occurredAt: -1 }).skip(skip).limit(limit).toArray(),
      this.events.countDocuments(filter),
    ]);
    return { items, total, page, limit };
  }
  async listAudit(query: TrackingListQuery) {
    const { page, limit, skip } = this.page(query); const regex = this.regex(query.search);
    const filter = regex ? { $or: [{ actorId: regex }, { targetId: regex }, { eventName: regex }, { actorType: regex }] } : {};
    const [items, total] = await Promise.all([
      this.audit.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(),
      this.audit.countDocuments(filter),
    ]);
    return { items, total, page, limit };
  }
}
