import { BadRequestException, ConflictException, Injectable, OnModuleInit, UnauthorizedException } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { randomUUID } from 'node:crypto';
import { Connection } from 'mongoose';
import { MarketplaceAccounts } from '../members/marketplace-account.service';

type StringIdDocument = { _id: string; [key: string]: any };

const retentionSeconds = 183 * 24 * 60 * 60;
const eventNames = [
  'page_view', 'page_engagement', 'view_item', 'view_category', 'view_cart', 'view_weekly_basket', 'search',
  'cart_add', 'cart_reduce', 'cart_remove', 'cart_quantity_change', 'cart_clear',
  'weekly_basket_add', 'weekly_basket_remove', 'weekly_basket_quantity_change', 'weekly_basket_clear',
  'checkout_started', 'order_created',
] as const;
export type TrackingEventName = typeof eventNames[number];

export type TrackingEventInput = {
  eventId: string; visitorId: string; sessionId: string; eventName: TrackingEventName;
  occurredAt?: string; pagePath?: string;
  durationMs?: number; properties?: Record<string, unknown>;
};

function safePath(value?: string) {
  if (typeof value !== 'string' || !value.startsWith('/')) return undefined;
  try { return new URL(value, 'https://dehaat.invalid').pathname.slice(0, 300); } catch { return undefined; }
}
function safeProperties(input?: Record<string, unknown>) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  const output: Record<string, string | number> = {};
  const strings = ['productId', 'offerId', 'orderId', 'categoryId', 'unitId', 'productSlug', 'categorySlug', 'cartType', 'searchTerm', 'referrerHost', 'utmSource', 'utmMedium', 'utmCampaign', 'utmTerm', 'utmContent'];
  for (const key of strings) {
    const value = input[key];
    if (typeof value !== 'string') continue;
    const normalized = value.trim().slice(0, key === 'searchTerm' ? 100 : 80);
    if (!normalized) continue;
    if (key === 'productId' || key === 'offerId' || key === 'categoryId') {
      if (/^[a-f\d]{24}$/i.test(normalized)) output[key] = normalized;
      continue;
    }
    if (key === 'orderId') {
      if (/^[a-f\d]{64}$/i.test(normalized)) output[key] = normalized;
      continue;
    }
    if (['searchTerm', 'referrerHost', 'utmSource', 'utmMedium', 'utmCampaign', 'utmTerm', 'utmContent'].includes(key) && (/[+]?\d{10,}/.test(normalized) || /\S+@\S+\.\S+/.test(normalized))) continue;
    output[key] = normalized;
  }
  for (const key of ['quantity', 'resultCount']) {
    const value = input[key];
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 1000000) output[key] = value;
  }
  return output;
}
function userAgentSummary(value?: string) {
  const ua = value ?? '';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Other';
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad|iPod/.test(ua) ? 'iOS' : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : 'Other';
  const device = /iPad|Tablet/.test(ua) ? 'tablet' : /Mobile|Android|iPhone/.test(ua) ? 'mobile' : 'desktop';
  return { browser, os, device };
}

@Injectable()
export class VisitorTrackingService implements OnModuleInit {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    private readonly accounts: MarketplaceAccounts,
  ) {}

  private get db() { return this.connection.db!; }
  private get visitors() { return this.db.collection<StringIdDocument>('visitor_profiles'); }
  private get sessions() { return this.db.collection<StringIdDocument>('web_sessions'); }
  private get events() { return this.db.collection<StringIdDocument>('activity_events'); }
  private get audit() { return this.db.collection('audit_logs'); }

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

  async startSession(input: { visitorId: string; sessionId: string }, authorization?: string, userAgent?: string) {
    const member = authorization ? await this.accounts.requireMember(authorization) : null;
    const actorType = member ? 'member' : 'guest';
    const memberId = member?._id.toString();
    const existingVisitor = await this.visitors.findOne({ _id: input.visitorId });
    if (existingVisitor && (existingVisitor.actorType !== actorType || (existingVisitor.memberId ?? null) !== (memberId ?? null))) {
      throw new ConflictException('شناسه بازدیدکننده متعلق به نشست دیگری است؛ شناسه تازه ایجاد کنید.');
    }
    const existing = await this.sessions.findOne({ _id: input.sessionId });
    if (existing && (existing.actorType !== actorType || (existing.memberId ?? null) !== (memberId ?? null) || existing.visitorId !== input.visitorId)) {
      throw new ConflictException('شناسه نشست با هویت فعلی سازگار نیست؛ نشست تازه ایجاد کنید.');
    }
    const now = new Date();
    const created = await this.sessions.updateOne(
      { _id: input.sessionId },
      { $setOnInsert: {
        _id: input.sessionId, visitorId: input.visitorId, actorType,
        ...(memberId && { memberId, device: userAgentSummary(userAgent) }),
        startedAt: now, createdAt: now,
        ...(memberId && { activeDurationMs: 0, pageViewsCount: 0 }),
      }, $set: { lastSeenAt: now } },
      { upsert: true },
    );
    await this.visitors.updateOne(
      { _id: input.visitorId },
      {
        $setOnInsert: {
          _id: input.visitorId, visitorId: input.visitorId, actorType,
          ...(memberId && { memberId }),
          firstSeenAt: now, lastSeenAt: now, createdAt: now,
        },
        $set: { lastSeenAt: now },
      },
      { upsert: true },
    );
    if (created.upsertedCount && memberId) await this.audit.insertOne({
      eventId: randomUUID(), eventName: 'member_session_started', actorType: 'member',
      actorId: memberId, occurredAt: now, createdAt: now,
    });
    return { visitorId: input.visitorId, sessionId: input.sessionId, actorType };
  }

  async recordEvent(input: TrackingEventInput, authorization?: string) {
    if (!authorization) throw new UnauthorizedException();
    const member = await this.accounts.requireMember(authorization);
    const memberId = member._id.toString();
    const session = await this.sessions.findOne({ _id: input.sessionId, visitorId: input.visitorId, memberId, actorType: 'member' });
    if (!session) throw new ConflictException('نشست معتبر نیست؛ ابتدا نشست را ایجاد کنید.');
    const occurredAt = input.occurredAt ? new Date(input.occurredAt) : new Date();
    if (!Number.isFinite(occurredAt.getTime()) || occurredAt.getTime() > Date.now() + 5 * 60_000) {
      throw new BadRequestException('زمان رویداد معتبر نیست.');
    }
    const durationMs = input.eventName === 'page_engagement'
      ? Math.min(300_000, Math.max(0, Number.isSafeInteger(input.durationMs) ? input.durationMs! : 0)) : 0;
    const event = {
      _id: input.eventId, eventId: input.eventId, schemaVersion: 1, eventName: input.eventName,
      visitorId: input.visitorId, sessionId: input.sessionId, memberId,
      occurredAt, receivedAt: new Date(), createdAt: new Date(),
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
    const receivedAt = new Date();
    await this.sessions.updateOne(
      { _id: input.sessionId, memberId },
      { $set: { lastSeenAt: receivedAt }, ...(input.eventName === 'page_view' ? { $inc: { pageViewsCount: 1 } } : {}),
        ...(durationMs ? { $inc: { activeDurationMs: durationMs } } : {}) },
    );
    await this.visitors.updateOne({ _id: input.visitorId, memberId }, { $set: { lastSeenAt: receivedAt } });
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

  private page(query: { page?: string; limit?: string }) {
    const page = Math.max(1, Math.min(10000, Number.parseInt(query.page ?? '1', 10) || 1));
    const limit = Math.max(1, Math.min(100, Number.parseInt(query.limit ?? '20', 10) || 20));
    return { page, limit, skip: (page - 1) * limit };
  }
  private regex(search?: string) {
    const value = (search ?? '').trim().slice(0, 100);
    return value ? new RegExp(value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') : undefined;
  }
  async listVisitors(query: { page?: string; limit?: string; search?: string }) {
    const { page, limit, skip } = this.page(query); const regex = this.regex(query.search);
    const filter = regex ? { $or: [{ visitorId: regex }, { memberId: regex }] } : {};
    const [items, total] = await Promise.all([
      this.visitors.find(filter).sort({ lastSeenAt: -1 }).skip(skip).limit(limit).toArray(),
      this.visitors.countDocuments(filter),
    ]);
    return { items, total, page, limit };
  }
  async listSessions(query: { page?: string; limit?: string; search?: string }) {
    const { page, limit, skip } = this.page(query); const regex = this.regex(query.search);
    const filter = regex ? { $or: [{ visitorId: regex }, { memberId: regex }, { _id: regex }] } : {};
    const [items, total] = await Promise.all([
      this.sessions.find(filter).sort({ startedAt: -1 }).skip(skip).limit(limit).toArray(),
      this.sessions.countDocuments(filter),
    ]);
    return { items, total, page, limit };
  }
  async listEvents(query: { page?: string; limit?: string; search?: string }) {
    const { page, limit, skip } = this.page(query); const regex = this.regex(query.search);
    const filter = regex ? { $or: [{ visitorId: regex }, { memberId: regex }, { sessionId: regex }, { eventName: regex }] } : {};
    const [items, total] = await Promise.all([
      this.events.find(filter).sort({ occurredAt: -1 }).skip(skip).limit(limit).toArray(),
      this.events.countDocuments(filter),
    ]);
    return { items, total, page, limit };
  }
  async listAudit(query: { page?: string; limit?: string; search?: string }) {
    const { page, limit, skip } = this.page(query); const regex = this.regex(query.search);
    const filter = regex ? { $or: [{ actorId: regex }, { targetId: regex }, { eventName: regex }, { actorType: regex }] } : {};
    const [items, total] = await Promise.all([
      this.audit.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(),
      this.audit.countDocuments(filter),
    ]);
    return { items, total, page, limit };
  }
}
