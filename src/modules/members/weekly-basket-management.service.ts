import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';
import { validateSchedule } from './weekly-basket-schedule';
import { TIME_ZONE } from './weekly-basket.constants';
import { WeeklyBasketBaseService } from './weekly-basket.base';
import { WeeklySubscriptionInput } from './weekly-basket.types';

@Injectable()
export class WeeklyBasketManagementService extends WeeklyBasketBaseService {
  constructor(@InjectConnection() connection: Connection) { super(connection); }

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
}
