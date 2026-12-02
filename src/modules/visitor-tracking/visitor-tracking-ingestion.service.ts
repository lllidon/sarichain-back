import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { randomUUID } from 'node:crypto';
import { Connection } from 'mongoose';
import { MarketplaceAccounts } from '../members/marketplace-account.service';
import { VisitorTrackingBaseService } from './visitor-tracking.base';
import { TrackingEventInput } from './visitor-tracking.types';
import { safePath, safeProperties, userAgentSummary } from './visitor-tracking.utils';

@Injectable()
export class VisitorTrackingIngestionService extends VisitorTrackingBaseService {
  constructor(
    @InjectConnection() connection: Connection,
    private readonly accounts: MarketplaceAccounts,
  ) { super(connection); }

  async startSession(input: { visitorId: string; sessionId: string }, authorization?: string, userAgent?: string) {
    const member = authorization ? await this.accounts.requireMember(authorization) : null;
    const actorType = member ? 'member' : 'guest';
    const memberId = member?._id.toString();
    const now = new Date();
    let linkedGuestHistory = false;
    let existingVisitor = await this.visitors.findOne({ _id: input.visitorId });
    let existingSession = await this.sessions.findOne({ _id: input.sessionId });

    if (existingSession && existingSession.visitorId !== input.visitorId) {
      throw new ConflictException('شناسه نشست با بازدیدکننده سازگار نیست؛ نشست تازه ایجاد کنید.');
    }

    if (memberId) {
      if (existingVisitor?.actorType === 'member' && existingVisitor.memberId !== memberId) {
        throw new ConflictException('شناسه بازدیدکننده متعلق به حساب دیگری است؛ شناسه تازه ایجاد کنید.');
      }
      if (existingSession?.actorType === 'member' && existingSession.memberId !== memberId) {
        throw new ConflictException('شناسه نشست متعلق به حساب دیگری است؛ نشست تازه ایجاد کنید.');
      }

      const canLinkGuestHistory = existingVisitor?.actorType === 'guest' ||
        (!existingVisitor && existingSession?.actorType === 'guest');
      if (canLinkGuestHistory) {
        if (existingVisitor?.memberId) {
          throw new ConflictException('سوابق این بازدیدکننده قابل اتصال به حساب فعلی نیست.');
        }
        if (existingSession && existingSession.actorType !== 'guest' &&
            !(existingSession.actorType === 'member' && existingSession.memberId === memberId)) {
          throw new ConflictException('نشست مهمان با هویت فعلی سازگار نیست.');
        }

        const device = userAgentSummary(userAgent);
        const claimedSessions = await this.sessions.updateMany(
          { visitorId: input.visitorId, actorType: 'guest', memberId: { $exists: false } },
          { $set: { actorType: 'member', memberId, device, lastSeenAt: now } },
        );
        const claimedEvents = await this.events.updateMany(
          { visitorId: input.visitorId, actorType: 'guest', memberId: { $exists: false } },
          { $set: { actorType: 'member', memberId } },
        );
        await this.visitors.updateOne(
          { _id: input.visitorId, actorType: 'guest', memberId: { $exists: false } },
          { $set: { actorType: 'member', memberId, lastSeenAt: now } },
        );
        linkedGuestHistory = claimedSessions.modifiedCount > 0 || claimedEvents.modifiedCount > 0;
      }
    } else {
      if (existingVisitor && (existingVisitor.actorType !== 'guest' || existingVisitor.memberId)) {
        throw new ConflictException('شناسه بازدیدکننده متعلق به عضو است؛ شناسه تازه ایجاد کنید.');
      }
      if (existingSession && (existingSession.actorType !== 'guest' || existingSession.memberId)) {
        throw new ConflictException('شناسه نشست متعلق به عضو است؛ نشست تازه ایجاد کنید.');
      }
    }

    existingVisitor = await this.visitors.findOne({ _id: input.visitorId });
    existingSession = await this.sessions.findOne({ _id: input.sessionId });
    if (existingVisitor && (existingVisitor.actorType !== actorType ||
        (existingVisitor.memberId ?? null) !== (memberId ?? null))) {
      throw new ConflictException('شناسه بازدیدکننده با هویت فعلی سازگار نیست؛ شناسه تازه ایجاد کنید.');
    }
    if (existingSession && (existingSession.actorType !== actorType ||
        (existingSession.memberId ?? null) !== (memberId ?? null) || existingSession.visitorId !== input.visitorId)) {
      throw new ConflictException('شناسه نشست با هویت فعلی سازگار نیست؛ نشست تازه ایجاد کنید.');
    }

    const created = await this.sessions.updateOne(
      { _id: input.sessionId },
      { $setOnInsert: {
        _id: input.sessionId, visitorId: input.visitorId, actorType,
        ...(memberId && { memberId, device: userAgentSummary(userAgent) }),
        startedAt: now, createdAt: now, activeDurationMs: 0, pageViewsCount: 0,
      }, $set: { lastSeenAt: now } },
      { upsert: true },
    );
    await this.visitors.updateOne(
      { _id: input.visitorId },
      {
        $setOnInsert: {
          _id: input.visitorId, visitorId: input.visitorId, actorType,
          ...(memberId && { memberId }),
          firstSeenAt: now, createdAt: now,
        },
        $set: { lastSeenAt: now },
      },
      { upsert: true },
    );
    if (linkedGuestHistory && memberId) await this.audit.insertOne({
      eventId: randomUUID(), eventName: 'guest_history_linked', actorType: 'member',
      actorId: memberId, targetId: input.visitorId, occurredAt: now, createdAt: now,
    });
    if (created.upsertedCount && memberId) await this.audit.insertOne({
      eventId: randomUUID(), eventName: 'member_session_started', actorType: 'member',
      actorId: memberId, occurredAt: now, createdAt: now,
    });
    return { visitorId: input.visitorId, sessionId: input.sessionId, actorType };
  }

  async recordEvent(input: TrackingEventInput, authorization?: string) {
    const member = authorization ? await this.accounts.requireMember(authorization) : null;
    const actorType = member ? 'member' : 'guest';
    const memberId = member?._id.toString();
    if (!member && input.eventName === 'order_created') {
      throw new BadRequestException('مهمان مجاز به ثبت رویداد سفارش نهایی نیست.');
    }
    const sessionFilter = {
      _id: input.sessionId, visitorId: input.visitorId, actorType,
      ...(memberId ? { memberId } : { memberId: { $exists: false } }),
    };
    const session = await this.sessions.findOne(sessionFilter);
    if (!session) throw new ConflictException('نشست معتبر نیست؛ ابتدا نشست را ایجاد کنید.');
    const occurredAt = input.occurredAt ? new Date(input.occurredAt) : new Date();
    if (!Number.isFinite(occurredAt.getTime()) || occurredAt.getTime() > Date.now() + 5 * 60_000) {
      throw new BadRequestException('زمان رویداد معتبر نیست.');
    }
    const durationMs = input.eventName === 'page_engagement'
      ? Math.min(300_000, Math.max(0, Number.isSafeInteger(input.durationMs) ? input.durationMs! : 0)) : 0;
    const receivedAt = new Date();
    const event = {
      _id: input.eventId, eventId: input.eventId, schemaVersion: 1, eventName: input.eventName, actorType,
      visitorId: input.visitorId, sessionId: input.sessionId, ...(memberId && { memberId }),
      occurredAt, receivedAt, createdAt: receivedAt,
      ...(safePath(input.pagePath) && { pagePath: safePath(input.pagePath) }),
      properties: safeProperties(input.properties),
      ...(durationMs && { durationMs }),
    };
    try {
      await this.events.insertOne(event);
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 11000) {
        return { accepted: true, eventId: input.eventId, duplicate: true };
      }
      throw error;
    }
    await this.sessions.updateOne(
      sessionFilter,
      { $set: { lastSeenAt: receivedAt },
        ...(input.eventName === 'page_view' ? { $inc: { pageViewsCount: 1 } } : {}),
        ...(durationMs ? { $inc: { activeDurationMs: durationMs } } : {}) },
    );
    await this.visitors.updateOne(
      { _id: input.visitorId, actorType, ...(memberId ? { memberId } : { memberId: { $exists: false } }) },
      { $set: { lastSeenAt: receivedAt } },
    );
    return { accepted: true, eventId: event.eventId };
  }

  async endSession(input: { visitorId: string; sessionId: string }, authorization?: string) {
    if (!authorization) return { ended: false };
    const member = await this.accounts.requireMember(authorization);
    const memberId = member._id.toString();
    const now = new Date();
    const result = await this.sessions.updateOne(
      { _id: input.sessionId, visitorId: input.visitorId, memberId, actorType: 'member', endedAt: { $exists: false } },
      { $set: { endedAt: now, lastSeenAt: now } },
    );
    if (result.modifiedCount) await this.audit.insertOne({
      eventId: randomUUID(), eventName: 'member_session_ended', actorType: 'member',
      actorId: memberId, occurredAt: now, createdAt: now,
    });
    return { ended: result.modifiedCount > 0 };
  }
}
