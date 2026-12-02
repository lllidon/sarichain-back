import { BadRequestException } from '@nestjs/common';
import { Connection, Types } from 'mongoose';
import { MINIMUM_LEAD_MS, CANCELLATION_LEAD_MS, SCHEDULE_HORIZON_DAYS } from './weekly-basket.constants';
import { localDateString, localWeekday, zonedDateTime } from './weekly-basket-schedule';
import { WeeklyFrequency } from './weekly-basket.types';

export abstract class WeeklyBasketBaseService {
  protected indexes?: Promise<void>;

  constructor(protected readonly connection: Connection) {}

  protected get db() { return this.connection.db!; }
  protected get subscriptions() { return this.db.collection<any>('weekly_basket_subscriptions'); }
  protected get occurrences() { return this.db.collection<any>('weekly_basket_occurrences'); }

  protected async ensureIndexes() {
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

  protected async assertMemberCanSubscribe(member: any, addressId: string) {
    const basket = await this.db.collection<any>('web_weekly_baskets').findOne({ _id: member._id });
    if (!basket?.items?.length) throw new BadRequestException('برای فعال‌سازی اشتراک ابتدا سبد هفتگی را تکمیل کنید.');
    const address = (member.deliveryAddresses ?? []).find((item: any) => item.id === addressId);
    if (!address) throw new BadRequestException('نشانی انتخاب‌شده در حساب مشتری وجود ندارد.');
    return basket;
  }

  protected matchesDay(frequency: WeeklyFrequency, weekdays: number[], weekday: number) {
    return frequency === 'daily' || weekdays.includes(weekday);
  }

  protected async refreshOccurrences(subscription: any, now = new Date()) {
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
}
