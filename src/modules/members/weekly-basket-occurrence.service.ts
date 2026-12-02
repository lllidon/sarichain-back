import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';
import { CANCELLATION_LEAD_MS, MINIMUM_LEAD_MS } from './weekly-basket.constants';
import { zonedDateTime } from './weekly-basket-schedule';
import { WeeklyBasketBaseService } from './weekly-basket.base';
import { WeeklyBasketManagementService } from './weekly-basket-management.service';

@Injectable()
export class WeeklyBasketOccurrenceService extends WeeklyBasketBaseService {
  constructor(
    @InjectConnection() connection: Connection,
    private readonly management: WeeklyBasketManagementService,
  ) { super(connection); }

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
    return this.management.read(memberId);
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
}
