import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';
import { WeeklyBasketBaseService } from './weekly-basket.base';

@Injectable()
export class WeeklyBasketAdminService extends WeeklyBasketBaseService {
  constructor(@InjectConnection() connection: Connection) { super(connection); }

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
