import { Injectable, OnModuleInit } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection } from 'mongoose';
import { VisitorTrackingAdminService } from './visitor-tracking-admin.service';
import { VisitorTrackingIngestionService } from './visitor-tracking-ingestion.service';
import { VisitorTrackingBaseService } from './visitor-tracking.base';
import { TrackingEventInput, TrackingListQuery } from './visitor-tracking.types';
import { retentionSeconds } from './visitor-tracking.constants';

@Injectable()
export class VisitorTrackingService extends VisitorTrackingBaseService implements OnModuleInit {
  constructor(
    @InjectConnection() connection: Connection,
    private readonly ingestion: VisitorTrackingIngestionService,
    private readonly admin: VisitorTrackingAdminService,
  ) { super(connection); }

  async onModuleInit() {
    const ttl = { expireAfterSeconds: retentionSeconds };
    await Promise.all([
      this.visitors.createIndex({ createdAt: 1 }, ttl),
      this.visitors.createIndex({ memberId: 1, lastSeenAt: -1 }),
      this.sessions.createIndex({ createdAt: 1 }, ttl),
      this.sessions.createIndex({ visitorId: 1, startedAt: -1 }),
      this.sessions.createIndex({ memberId: 1, startedAt: -1 }),
      this.events.createIndex({ createdAt: 1 }, ttl),
      this.events.createIndex({ eventId: 1 }, { unique: true }),
      this.events.createIndex({ visitorId: 1, occurredAt: -1 }),
      this.events.createIndex({ memberId: 1, occurredAt: -1 }),
      this.events.createIndex({ sessionId: 1, occurredAt: -1 }),
      this.events.createIndex({ eventName: 1, occurredAt: -1 }),
      this.audit.createIndex({ createdAt: 1 }, ttl),
      this.audit.createIndex({ actorId: 1, createdAt: -1 }),
      this.audit.createIndex({ targetId: 1, createdAt: -1 }),
      this.audit.createIndex({ eventName: 1, createdAt: -1 }),
    ]);
  }

  startSession(input: { visitorId: string; sessionId: string }, authorization?: string, userAgent?: string) {
    return this.ingestion.startSession(input, authorization, userAgent);
  }
  recordEvent(input: TrackingEventInput, authorization?: string) {
    return this.ingestion.recordEvent(input, authorization);
  }
  endSession(input: { visitorId: string; sessionId: string }, authorization?: string) {
    return this.ingestion.endSession(input, authorization);
  }
  listVisitors(query: TrackingListQuery) { return this.admin.listVisitors(query); }
  listSessions(query: TrackingListQuery) { return this.admin.listSessions(query); }
  listEvents(query: TrackingListQuery) { return this.admin.listEvents(query); }
  listAudit(query: TrackingListQuery) { return this.admin.listAudit(query); }
}
