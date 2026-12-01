import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';

export type WeeklyFrequency = 'daily' | 'weekly' | 'twice_weekly';
export type WeeklySubscriptionStatus = 'active' | 'paused' | 'cancelled';
export type WeeklyOccurrenceStatus =
  | 'scheduled' | 'processing' | 'order_created' | 'cancelled'
  | 'skipped' | 'blocked' | 'failed';

export interface WeeklySubscriptionInput {
  frequency: WeeklyFrequency;
  weekdays: number[];
  deliveryTime: string;
  addressId: string;
  deliveryMethod: 'economy' | 'standard' | 'express' | 'urgent';
  deliverySlot: 'morning' | 'afternoon' | 'evening';
}

const TIME_ZONE = 'Asia/Tehran';
const MINIMUM_LEAD_MS = 48 * 60 * 60 * 1000;
const CANCELLATION_LEAD_MS = 24 * 60 * 60 * 1000;
const SCHEDULE_HORIZON_DAYS = 62;

function localDateParts(date: Date) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date);
  const values = Object.fromEntries(parts.filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
  return { year: Number(values.year), month: Number(values.month), day: Number(values.day) };
}

function localDateString(date: Date) {
  const { year, month, day } = localDateParts(date);
  return [year, String(month).padStart(2, '0'), String(day).padStart(2, '0')].join('-');
}

function localWeekday(dateString: string) {
  const day = new Date(dateString + 'T00:00:00.000Z').getUTCDay();
  return day === 0 ? 7 : day;
}

function zonedDateTime(dateString: string, time: string) {
  const [year, month, day] = dateString.split('-').map(Number);
  const [hour, minute] = time.split(':').map(Number);
  const targetUtc = Date.UTC(year, month - 1, day, hour, minute);
  let result = new Date(targetUtc);
  for (let attempt = 0; attempt < 3; attempt++) {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    }).formatToParts(result);
    const values = Object.fromEntries(parts.filter(part => part.type !== 'literal').map(part => [part.type, Number(part.value)]));
    const representedAsUtc = Date.UTC(values.year, values.month - 1, values.day, values.hour, values.minute, values.second);
    result = new Date(targetUtc - (representedAsUtc - result.getTime()));
  }
  return result;
}

function validateSchedule(input: WeeklySubscriptionInput) {
  if (!['daily', 'weekly', 'twice_weekly'].includes(input.frequency)) {
    throw new BadRequestException('تناوب اشتراک معتبر نیست.');
  }
  const uniqueDays = [...new Set(input.weekdays)];
  if (input.frequency === 'daily' && uniqueDays.length !== 0) {
    throw new BadRequestException('برای برنامه روزانه نیازی به انتخاب روزهای هفته نیست.');
  }
  if (input.frequency === 'weekly' && uniqueDays.length !== 1) {
    throw new BadRequestException('برای برنامه هفتگی دقیقاً یک روز انتخاب کنید.');
  }
  if (input.frequency === 'twice_weekly' && uniqueDays.length !== 2) {
    throw new BadRequestException('برای برنامه دوبار در هفته دقیقاً دو روز انتخاب کنید.');
  }
  if (uniqueDays.some(day => !Number.isInteger(day) || day < 1 || day > 7)) {
    throw new BadRequestException('روزهای هفته معتبر نیستند.');
  }
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(input.deliveryTime)) {
    throw new BadRequestException('ساعت تحویل معتبر نیست.');
  }
  const [hour, minute] = input.deliveryTime.split(':').map(Number);
  const selectedMinutes = hour * 60 + minute;
  const slotRanges = { morning: [540, 720], afternoon: [720, 900], evening: [900, 1080] } as const;
  const range = slotRanges[input.deliverySlot];
  if (range && (selectedMinutes < range[0] || selectedMinutes >= range[1])) {
    throw new BadRequestException('ساعت انتخاب‌شده با بازه تحویل هماهنگ نیست.');
  }
  if (!input.addressId?.trim()) throw new BadRequestException('نشانی تحویل را انتخاب کنید.');
  if (!['economy', 'standard', 'express', 'urgent'].includes(input.deliveryMethod)) {
    throw new BadRequestException('روش ارسال معتبر نیست.');
  }
  if (!['morning', 'afternoon', 'evening'].includes(input.deliverySlot)) {
    throw new BadRequestException('بازه تحویل معتبر نیست.');
  }
  return { ...input, weekdays: uniqueDays.sort((a, b) => a - b) };
}

@Injectable()
export class WeeklyBasketSubscriptionService {
  private indexes?: Promise<void>;

  constructor(@InjectConnection() private readonly connection: Connection) {}

  private get db() { return this.connection.db!; }
  private get subscriptions() { return this.db.collection<any>('weekly_basket_subscriptions'); }
  private get occurrences() { return this.db.collection<any>('weekly_basket_occurrences'); }

  private async ensureIndexes() {
    this.indexes ??= Promise.all([
      this.subscriptions.createIndex({ memberId: 1, status: 1 }, {
        unique: true, name: 'uq_weekly_subscription_active_member',
        partialFilterExpression: { status: 'active' },
      }),
      this.subscriptions.createIndex({ status: 1, nextDeliveryAt: 1 }, { name: 'ix_weekly_subscription_next_delivery' }),
      this.occurrences.createIndex({ subscriptionId: 1, deliveryAt: 1 }, {
        unique: true, name: 'uq_weekly_occurrence_subscription_delivery',
      }),
      this.occurrences.createIndex({ status: 1, cancellationDeadline: 1 }, { name: 'ix_weekly_occurrence_status_deadline' }),
      this.occurrences.createIndex({ status: 1, orderGenerationAt: 1, leaseUntil: 1 }, { name: 'ix_weekly_occurrence_worker_due' }),
      this.occurrences.createIndex({ subscriptionId: 1, sequence: 1 }, { unique: true, name: 'uq_weekly_occurrence_subscription_sequence' }),
      this.occurrences.createIndex({ memberId: 1, deliveryAt: 1 }, { name: 'ix_weekly_occurrence_member_delivery' }),
      this.occurrences.createIndex({ deliveryDate: 1, status: 1, orderId: 1 }, { name: 'ix_weekly_occurrence_daily_aggregation' }),
      this.occurrences.createIndex({ orderId: 1 }, {
        unique: true, sparse: true, name: 'uq_weekly_occurrence_order',
      }),
    ]).then(() => undefined);
    await this.indexes;
  }

  private async assertMemberCanSubscribe(member: any, addressId: string) {
    const basket = await this.db.collection<any>('web_weekly_baskets').findOne({ _id: member._id });
    if (!basket?.items?.length) throw new BadRequestException('برای فعال‌سازی اشتراک ابتدا سبد هفتگی را تکمیل کنید.');
    const address = (member.deliveryAddresses ?? []).find((item: any) => item.id === addressId);
    if (!address) throw new BadRequestException('نشانی انتخاب‌شده در حساب مشتری وجود ندارد.');
    return basket;
  }

  private matchesDay(frequency: WeeklyFrequency, weekdays: number[], weekday: number) {
    return frequency === 'daily' || weekdays.includes(weekday);
  }

  private async refreshOccurrences(subscription: any, now = new Date()) {
    await this.occurrences.updateMany(
      { subscriptionId: subscription._id, status: 'scheduled', cancellationDeadline: { $gt: now } },
      { $set: { status: 'skipped', skipReason: 'schedule_changed', updatedAt: now } },
    );

    const last = await this.occurrences.find({ subscriptionId: subscription._id })
      .sort({ sequence: -1 }).limit(1).next();
    let sequence = Number(last?.sequence ?? 0);
    const firstAllowed = now.getTime() + MINIMUM_LEAD_MS;
    const start = new Date(Date.UTC(
      Number(localDateString(now).slice(0, 4)),
      Number(localDateString(now).slice(5, 7)) - 1,
      Number(localDateString(now).slice(8, 10)),
    ));
    const scheduled: any[] = [];

    for (let offset = 0; offset < SCHEDULE_HORIZON_DAYS; offset++) {
      const cursor = new Date(start);
      cursor.setUTCDate(cursor.getUTCDate() + offset);
      const date = cursor.toISOString().slice(0, 10);
      if (!this.matchesDay(subscription.schedule.frequency, subscription.schedule.weekdays, localWeekday(date))) continue;
      const deliveryAt = zonedDateTime(date, subscription.schedule.deliveryTime);
      if (deliveryAt.getTime() < firstAllowed) continue;
      sequence++;
      const cancellationDeadline = new Date(deliveryAt.getTime() - CANCELLATION_LEAD_MS);
      scheduled.push({
        _id: new Types.ObjectId(),
        subscriptionId: subscription._id,
        memberId: subscription.memberId,
        sequence,
        deliveryDate: date,
        deliveryAt,
        scheduleSnapshot: { ...subscription.schedule, weekdays: [...subscription.schedule.weekdays] },
        deliverySnapshot: { ...subscription.delivery },
        basketRevision: subscription.basketRevision ?? 0,
        orderGenerationAt: cancellationDeadline,
        cancellationDeadline,
        status: 'scheduled',
        orderId: null,
        requestId: 'weekly:' + String(subscription._id) + ':' + String(sequence),
        leaseOwner: null,
        leaseUntil: null,
        attempts: 0,
        lastError: null,
        createdAt: now,
        updatedAt: now,
        schemaVersion: 1,
      });
    }

    if (scheduled.length) {
      try { await this.occurrences.insertMany(scheduled, { ordered: false }); }
      catch (error: any) {
        if (error?.code !== 11000 && !error?.writeErrors?.every((item: any) => item.code === 11000)) throw error;
      }
    }
    const next = await this.occurrences.findOne(
      { subscriptionId: subscription._id, status: 'scheduled', deliveryAt: { $gt: now } },
      { sort: { deliveryAt: 1 } },
    );
    await this.subscriptions.updateOne(
      { _id: subscription._id },
      { $set: { nextDeliveryAt: next?.deliveryAt ?? null, updatedAt: now } },
    );
  }

  async read(memberId: Types.ObjectId) {
    await this.ensureIndexes();
    const subscription = await this.subscriptions.findOne({ memberId }, { sort: { updatedAt: -1 } });
    if (!subscription) return { subscription: null, occurrences: [] };
    const occurrences = await this.occurrences.find({
      subscriptionId: subscription._id, deliveryAt: { $gte: new Date(Date.now() - 7 * 86400000) },
    }).sort({ deliveryAt: 1 }).limit(100).toArray();
    return { subscription, occurrences };
  }

  async create(member: any, input: WeeklySubscriptionInput) {
    await this.ensureIndexes();
    const normalized = validateSchedule(input);
    const basket = await this.assertMemberCanSubscribe(member, normalized.addressId);
    const existing = await this.subscriptions.findOne({ memberId: member._id, status: { $in: ['active', 'paused'] } });
    if (existing) throw new ConflictException('برای این حساب یک اشتراک فعال یا متوقف‌شده وجود دارد؛ ابتدا همان اشتراک را ادامه دهید یا لغو کنید.');
    const now = new Date();
    const document = {
      memberId: member._id,
      status: 'active' as const,
      schedule: {
        frequency: normalized.frequency, weekdays: normalized.weekdays,
        deliveryTime: normalized.deliveryTime, timezone: TIME_ZONE,
      },
      delivery: {
        addressId: normalized.addressId, method: normalized.deliveryMethod, slot: normalized.deliverySlot,
      },
      discount: { firstOrderCompleted: false, rate: 10 },
      automation: { enabled: false, state: 'not_configured' },
      basketRevision: basket.revision ?? 0,
      nextDeliveryAt: null,
      startedAt: now, pausedAt: null, cancelledAt: null,
      createdAt: now, updatedAt: now, schemaVersion: 1,
    };
    let result;
    try {
      result = await this.subscriptions.insertOne(document);
    } catch (error: any) {
      if (error?.code === 11000) throw new ConflictException('برای این حساب یک اشتراک فعال وجود دارد.');
      throw error;
    }
    const saved = { ...document, _id: result.insertedId };
    await this.refreshOccurrences(saved, now);
    return this.read(member._id);
  }

  async update(member: any, input: WeeklySubscriptionInput) {
    await this.ensureIndexes();
    const normalized = validateSchedule(input);
    const basket = await this.assertMemberCanSubscribe(member, normalized.addressId);
    const current = await this.subscriptions.findOne({ memberId: member._id, status: 'active' });
    if (!current) throw new NotFoundException('اشتراک فعال پیدا نشد.');
    const now = new Date();
    await this.subscriptions.updateOne({ _id: current._id, status: 'active' }, {
      $set: {
        schedule: { frequency: normalized.frequency, weekdays: normalized.weekdays, deliveryTime: normalized.deliveryTime, timezone: TIME_ZONE },
        delivery: { addressId: normalized.addressId, method: normalized.deliveryMethod, slot: normalized.deliverySlot },
        basketRevision: basket.revision ?? 0, updatedAt: now,
      },
    });
    const updated = await this.subscriptions.findOne({ _id: current._id });
    await this.refreshOccurrences(updated, now);
    return this.read(member._id);
  }

  async pause(memberId: Types.ObjectId) {
    await this.ensureIndexes();
    const now = new Date();
    const current = await this.subscriptions.findOne({ memberId, status: 'active' });
    if (!current) throw new NotFoundException('اشتراک فعالی برای توقف وجود ندارد.');
    await this.subscriptions.updateOne({ _id: current._id, status: 'active' }, {
      $set: { status: 'paused', pausedAt: now, nextDeliveryAt: null, updatedAt: now },
    });
    await this.occurrences.updateMany(
      { subscriptionId: current._id, status: 'scheduled', cancellationDeadline: { $gt: now } },
      { $set: { status: 'skipped', skipReason: 'subscription_paused', updatedAt: now } },
    );
    const remaining = await this.occurrences.findOne(
      { subscriptionId: current._id, status: 'scheduled', deliveryAt: { $gt: now } },
      { sort: { deliveryAt: 1 } },
    );
    await this.subscriptions.updateOne({ _id: current._id }, {
      $set: { nextDeliveryAt: remaining?.deliveryAt ?? null, updatedAt: now },
    });
    return this.read(memberId);
  }

  async resume(member: any) {
    await this.ensureIndexes();
    const current = await this.subscriptions.findOne({ memberId: member._id, status: 'paused' });
    if (!current) throw new NotFoundException('اشتراک متوقف‌شده پیدا نشد.');
    const active = await this.subscriptions.findOne({ memberId: member._id, status: 'active' });
    if (active) throw new ConflictException('برای این حساب یک اشتراک فعال وجود دارد.');
    await this.assertMemberCanSubscribe(member, current.delivery.addressId);
    const now = new Date();
    await this.subscriptions.updateOne({ _id: current._id, status: 'paused' }, {
      $set: { status: 'active', pausedAt: null, updatedAt: now },
    });
    const updated = await this.subscriptions.findOne({ _id: current._id });
    await this.refreshOccurrences(updated, now);
    return this.read(member._id);
  }

  async cancel(memberId: Types.ObjectId) {
    await this.ensureIndexes();
    const now = new Date();
    const current = await this.subscriptions.findOne({ memberId, status: { $in: ['active', 'paused'] } });
    if (!current) throw new NotFoundException('اشتراک قابل لغو پیدا نشد.');
    await this.subscriptions.updateOne({ _id: current._id, status: { $in: ['active', 'paused'] } }, {
      $set: { status: 'cancelled', cancelledAt: now, nextDeliveryAt: null, updatedAt: now },
    });
    await this.occurrences.updateMany(
      { subscriptionId: current._id, status: 'scheduled', cancellationDeadline: { $gt: now } },
      { $set: { status: 'cancelled', cancellationReason: 'subscription_cancelled', updatedAt: now } },
    );
    const remaining = await this.occurrences.findOne(
      { subscriptionId: current._id, status: 'scheduled', deliveryAt: { $gt: now } },
      { sort: { deliveryAt: 1 } },
    );
    await this.subscriptions.updateOne({ _id: current._id }, {
      $set: { nextDeliveryAt: remaining?.deliveryAt ?? null, updatedAt: now },
    });
    return this.read(memberId);
  }

  async cancelOccurrence(memberId: Types.ObjectId, occurrenceId: string) {
    await this.ensureIndexes();
    if (!Types.ObjectId.isValid(occurrenceId)) throw new BadRequestException('شناسه نوبت معتبر نیست.');
    const now = new Date();
    const occurrence = await this.occurrences.findOne({
      _id: new Types.ObjectId(occurrenceId), memberId,
    });
    if (!occurrence) throw new NotFoundException('نوبت تحویل پیدا نشد.');
    if (occurrence.status !== 'scheduled') {
      throw new ConflictException('این نوبت دیگر در وضعیت قابل لغو نیست.');
    }
    const result = await this.occurrences.updateOne({
      _id: occurrence._id, memberId, status: 'scheduled', cancellationDeadline: { $gt: now },
    }, { $set: { status: 'cancelled', cancellationReason: 'member_cancelled', updatedAt: now } });
    if (!result.modifiedCount) throw new ConflictException('مهلت لغو این نوبت به پایان رسیده است.');
    const next = await this.occurrences.findOne(
      { subscriptionId: occurrence.subscriptionId, status: 'scheduled', deliveryAt: { $gt: now } },
      { sort: { deliveryAt: 1 } },
    );
    await this.subscriptions.updateOne({ _id: occurrence.subscriptionId }, {
      $set: { nextDeliveryAt: next?.deliveryAt ?? null, updatedAt: now },
    });
    return this.read(memberId);
  }


  async claimDueOccurrences(workerId: string, limit = 20, now = new Date()) {
    await this.ensureIndexes();
    if (!workerId?.trim() || workerId.length > 120) throw new BadRequestException('شناسه پردازشگر معتبر نیست.');
    const claimed: any[] = [];
    const leaseUntil = new Date(now.getTime() + 2 * 60 * 1000);
    for (let index = 0; index < Math.max(1, Math.min(50, limit)); index++) {
      const result = await this.occurrences.findOneAndUpdate(
        {
          status: { $in: ['scheduled', 'processing'] },
          orderGenerationAt: { $lte: now },
          cancellationDeadline: { $lte: now },
          $or: [{ leaseUntil: null }, { leaseUntil: { $lte: now } }, { leaseUntil: { $exists: false } }],
        },
        {
          $set: { status: 'processing', leaseOwner: workerId, leaseUntil, updatedAt: now },
          $inc: { attempts: 1 },
        },
        { sort: { orderGenerationAt: 1, deliveryAt: 1 }, returnDocument: 'after' },
      ) as any;
      const occurrence = result?.value && typeof result.value === 'object' ? result.value : result;
      if (!occurrence?._id) break;
      claimed.push(occurrence);
    }
    return claimed;
  }

  async releaseOccurrenceClaim(occurrenceId: Types.ObjectId, workerId: string, error: string, retryable = true) {
    await this.ensureIndexes();
    const current = await this.occurrences.findOne({ _id: occurrenceId, status: 'processing', leaseOwner: workerId });
    if (!current) throw new ConflictException('مالکیت پردازش این نوبت معتبر نیست.');
    const nextStatus = retryable && Number(current.attempts ?? 0) < 5 ? 'scheduled' : 'blocked';
    const result = await this.occurrences.updateOne(
      { _id: occurrenceId, status: 'processing', leaseOwner: workerId },
      {
        $set: {
          status: nextStatus, lastError: String(error).slice(0, 1000),
          leaseOwner: null, leaseUntil: null, updatedAt: new Date(),
        },
      },
    );
    if (!result.modifiedCount) throw new ConflictException('وضعیت نوبت هم‌زمان تغییر کرده است.');
    return { status: nextStatus };
  }

  async completeOccurrence(occurrenceId: Types.ObjectId, workerId: string, orderId: string) {
    await this.ensureIndexes();
    const current = await this.occurrences.findOne({ _id: occurrenceId });
    if (!current) throw new NotFoundException('نوبت تحویل پیدا نشد.');
    if (current.status === 'order_created' && current.orderId === orderId) {
      await this.subscriptions.updateOne(
        { _id: current.subscriptionId, 'discount.firstOrderCompleted': false },
        { $set: { 'discount.firstOrderCompleted': true, updatedAt: new Date() } },
      );
      return current;
    }
    const result = await this.occurrences.updateOne(
      { _id: occurrenceId, status: 'processing', leaseOwner: workerId, orderId: null },
      {
        $set: {
          status: 'order_created', orderId, lastError: null,
          leaseOwner: null, leaseUntil: null, updatedAt: new Date(),
        },
      },
    );
    if (!result.modifiedCount) throw new ConflictException('ثبت ارتباط سفارش با نوبت انجام نشد.');
    await this.subscriptions.updateOne(
      { _id: current.subscriptionId, 'discount.firstOrderCompleted': false },
      { $set: { 'discount.firstOrderCompleted': true, updatedAt: new Date() } },
    );
    return this.occurrences.findOne({ _id: occurrenceId });
  }

  async adminList(query: Record<string, unknown>) {
    await this.ensureIndexes();
    const page = Math.max(1, Math.min(10000, Number(query.page) || 1));
    const limit = Math.max(1, Math.min(100, Number(query.limit) || 20));
    const status = typeof query.status === 'string' ? query.status : '';
    const filter: Record<string, any> = {};
    if (['active', 'paused', 'cancelled'].includes(status)) filter.status = status;
    const [items, total, grouped] = await Promise.all([
      this.subscriptions.find(filter).sort({ updatedAt: -1 }).skip((page - 1) * limit).limit(limit).toArray(),
      this.subscriptions.countDocuments(filter),
      this.subscriptions.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]).toArray(),
    ]);
    const memberIds = [...new Set(items.map(item => String(item.memberId)).filter(id => Types.ObjectId.isValid(id)))];
    const members = memberIds.length ? await this.db.collection<any>('members').find(
      { _id: { $in: memberIds.map(id => new Types.ObjectId(id)) } },
      { projection: { fullName: 1, phone: 1, organization: 1 } },
    ).toArray() : [];
    const memberById = new Map(members.map(member => [String(member._id), member]));
    const enriched = items.map(item => ({ ...item, member: memberById.get(String(item.memberId)) ?? null }));
    const counts = Object.fromEntries(grouped.map(row => [row._id, row.count]));
    return { items: enriched, total, page, limit, counts: { active: counts.active ?? 0, paused: counts.paused ?? 0, cancelled: counts.cancelled ?? 0 } };
  }

  async adminOccurrences(query: Record<string, unknown>) {
    await this.ensureIndexes();
    const page = Math.max(1, Math.min(10000, Number(query.page) || 1));
    const limit = Math.max(1, Math.min(100, Number(query.limit) || 50));
    const filter: Record<string, any> = {};
    if (typeof query.status === 'string' && ['scheduled', 'processing', 'order_created', 'cancelled', 'skipped', 'blocked', 'failed'].includes(query.status)) {
      filter.status = query.status;
    }
    if (typeof query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(query.date)) {
      filter.deliveryDate = query.date;
    }
    if (typeof query.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(query.from)) {
      filter.deliveryDate = { ...(filter.deliveryDate && typeof filter.deliveryDate === 'string' ? { $eq: filter.deliveryDate } : {}), $gte: query.from };
    }
    if (typeof query.to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(query.to)) {
      filter.deliveryDate = { ...(typeof filter.deliveryDate === 'object' ? filter.deliveryDate : {}), $lte: query.to };
    }
    const [items, total] = await Promise.all([
      this.occurrences.find(filter).sort({ deliveryAt: 1 }).skip((page - 1) * limit).limit(limit).toArray(),
      this.occurrences.countDocuments(filter),
    ]);
    const memberIds = [...new Set(items.map(item => String(item.memberId)).filter(id => Types.ObjectId.isValid(id)))];
    const members = memberIds.length ? await this.db.collection<any>('members').find(
      { _id: { $in: memberIds.map(id => new Types.ObjectId(id)) } },
      { projection: { fullName: 1, phone: 1, organization: 1 } },
    ).toArray() : [];
    const memberById = new Map(members.map(member => [String(member._id), member]));
    const enriched = items.map(item => ({ ...item, member: memberById.get(String(item.memberId)) ?? null }));
    return { items: enriched, total, page, limit };
  }

  async adminRescheduleOccurrence(id: string, deliveryDate: string, deliveryTime: string) {
    await this.ensureIndexes();
    if (!Types.ObjectId.isValid(id)) throw new BadRequestException('شناسه نوبت معتبر نیست.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(deliveryDate)) throw new BadRequestException('تاریخ تحویل معتبر نیست.');
    const parsedDate = new Date(deliveryDate + 'T00:00:00.000Z');
    if (Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== deliveryDate) {
      throw new BadRequestException('تاریخ تحویل معتبر نیست.');
    }
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(deliveryTime)) throw new BadRequestException('ساعت تحویل معتبر نیست.');
    const now = new Date();
    const occurrenceId = new Types.ObjectId(id);
    const current = await this.occurrences.findOne({
      _id: occurrenceId, status: 'scheduled', cancellationDeadline: { $gt: now },
    });
    if (!current) throw new ConflictException('این نوبت دیگر قابل برنامه‌ریزی نیست یا مهلت تغییر آن گذشته است.');
    const deliveryAt = zonedDateTime(deliveryDate, deliveryTime);
    if (deliveryAt.getTime() < now.getTime() + MINIMUM_LEAD_MS) {
      throw new BadRequestException('زمان جدید تحویل باید حداقل ۴۸ ساعت با زمان فعلی فاصله داشته باشد.');
    }
    const cancellationDeadline = new Date(deliveryAt.getTime() - CANCELLATION_LEAD_MS);
    try {
      const result = await this.occurrences.updateOne(
        { _id: occurrenceId, status: 'scheduled', cancellationDeadline: { $gt: now } },
        { $set: {
          deliveryDate, deliveryAt, cancellationDeadline, orderGenerationAt: cancellationDeadline,
          manuallyPlanned: true, manuallyPlannedAt: now, updatedAt: now,
        } },
      );
      if (!result.modifiedCount) throw new ConflictException('نوبت هم‌زمان تغییر کرده است؛ اطلاعات را تازه‌سازی کنید.');
    } catch (error: any) {
      if (error?.code === 11000) throw new ConflictException('برای این اشتراک در این زمان نوبت دیگری ثبت شده است.');
      throw error;
    }
    const next = await this.occurrences.findOne(
      { subscriptionId: current.subscriptionId, status: 'scheduled', deliveryAt: { $gt: now } },
      { sort: { deliveryAt: 1 } },
    );
    await this.subscriptions.updateOne(
      { _id: current.subscriptionId },
      { $set: { nextDeliveryAt: next?.deliveryAt ?? null, updatedAt: now } },
    );
    return this.occurrences.findOne({ _id: occurrenceId });
  }

  async adminAggregation(date: string) {
    await this.ensureIndexes();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new BadRequestException('تاریخ تجمیع معتبر نیست.');
    const occurrences = await this.occurrences.find({
      deliveryDate: date, status: 'order_created', orderId: { $type: 'string' },
    }).toArray();
    const orderIds = [...new Set(occurrences.map(item => item.orderId).filter((id: unknown): id is string => typeof id === 'string'))];
    if (!orderIds.length) return { date, occurrenceCount: 0, orderCount: 0, items: [] };
    const lines = await this.db.collection<any>('orderItems').find({ orderId: { $in: orderIds } }).toArray();
    const grouped = new Map<string, any>();
    for (const line of lines) {
      const key = String(line.productId) + ':' + String(line.unitId ?? '');
      const current = grouped.get(key) ?? {
        productId: String(line.productId), name: line.name, unitId: line.unitId ?? null,
        unitName: line.unitName ?? null, quantity: 0, orderIds: new Set<string>(),
      };
      current.quantity += Number(line.quantity ?? 0);
      current.orderIds.add(String(line.orderId));
      grouped.set(key, current);
    }
    return {
      date, occurrenceCount: occurrences.length, orderCount: orderIds.length,
      items: [...grouped.values()].map(item => ({ ...item, orderCount: item.orderIds.size, orderIds: undefined })).sort((a, b) => a.name.localeCompare(b.name, 'fa')),
    };
  }

  async adminSummary() {
    await this.ensureIndexes();
    const now = new Date();
    const [subscriptions, occurrences] = await Promise.all([
      this.subscriptions.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]).toArray(),
      this.occurrences.aggregate([
        { $match: { deliveryAt: { $gte: now, $lte: new Date(now.getTime() + 7 * 86400000) } } },
        { $group: { _id: '$status', count: { $sum: 1 } } },
      ]).toArray(),
    ]);
    const subCounts = Object.fromEntries(subscriptions.map(row => [row._id, row.count]));
    const occurrenceCounts = Object.fromEntries(occurrences.map(row => [row._id, row.count]));
    return {
      subscriptions: { active: subCounts.active ?? 0, paused: subCounts.paused ?? 0, cancelled: subCounts.cancelled ?? 0 },
      upcomingOccurrences: (occurrenceCounts.scheduled ?? 0) + (occurrenceCounts.processing ?? 0) + (occurrenceCounts.order_created ?? 0),
      occurrences: occurrenceCounts,
    };
  }
}
