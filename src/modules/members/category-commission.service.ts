import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';
import { randomUUID } from 'node:crypto';

export type ResolvedCategoryCommission = {
  categoryId: string;
  categoryName: string | null;
  rateBps: number;
  sourceCategoryId: string | null;
  sourceCategoryName: string | null;
  policyVersion: number;
};

@Injectable()
export class CategoryCommissionService {
  private indexes?: Promise<void>;

  constructor(@InjectConnection() private readonly connection: Connection) {}

  private get db() {
    if (!this.connection.db) throw new Error('Database connection is unavailable.');
    return this.connection.db;
  }

  private async ensureIndexes() {
    this.indexes ??= Promise.all([
      this.db.collection<any>('category_commission_policies')
        .createIndex({ categoryId: 1 }, { unique: true, name: 'uq_category_commission_category' }),
      this.db.collection<any>('category_commission_policy_versions')
        .createIndex({ categoryId: 1, version: 1 }, { unique: true, name: 'uq_category_commission_version' }),
    ]).then(() => undefined);
    await this.indexes;
  }

  async list() {
    await this.ensureIndexes();
    const [categories, policies] = await Promise.all([
      this.db.collection<any>('categories').find({})
        .project({ _id: 1, name: 1, parentId: 1, level: 1, isActive: 1 })
        .sort({ level: 1, name: 1 }).toArray(),
      this.db.collection<any>('category_commission_policies').find({}).toArray(),
    ]);
    const categoryById = new Map(categories.map(category => [String(category._id), category]));
    const policyById = new Map(policies.map(policy => [String(policy.categoryId), policy]));
    const pathFor = (category: any) => {
      const names = [String(category.name ?? '')];
      let parent = category.parentId ? categoryById.get(String(category.parentId)) : undefined;
      let depth = 0;
      while (parent && depth < 3) {
        names.unshift(String(parent.name ?? ''));
        parent = parent.parentId ? categoryById.get(String(parent.parentId)) : undefined;
        depth++;
      }
      return names.filter(Boolean).join(' / ');
    };
    return {
      items: categories.map(category => {
        const ownPolicy = policyById.get(String(category._id));
        let cursor: any = category;
        let source: any = null;
        while (cursor) {
          const policy = policyById.get(String(cursor._id));
          if (policy && Number.isInteger(policy.rateBps) && policy.rateBps >= 0 && policy.rateBps <= 10_000) {
            source = cursor;
            break;
          }
          cursor = cursor.parentId ? categoryById.get(String(cursor.parentId)) : undefined;
        }
        const effectiveRateBps = source ? Number(policyById.get(String(source._id)).rateBps) : 0;
        return {
          categoryId: String(category._id),
          name: category.name,
          level: category.level,
          parentId: category.parentId ? String(category.parentId) : null,
          path: pathFor(category),
          ratePercent: ownPolicy && Number.isInteger(ownPolicy.rateBps) ? ownPolicy.rateBps / 100 : null,
          effectiveRatePercent: effectiveRateBps / 100,
          sourceCategoryId: source ? String(source._id) : null,
          sourceCategoryName: source?.name ?? null,
          version: Number(ownPolicy?.version ?? 0),
          isActive: category.isActive !== false,
        };
      }),
    };
  }

  async update(categoryId: string, ratePercent: number | null, actorId: string) {
    await this.ensureIndexes();
    if (!Types.ObjectId.isValid(categoryId)) throw new BadRequestException('شناسه دسته‌بندی معتبر نیست.');
    if (ratePercent !== null && (
      typeof ratePercent !== 'number' || !Number.isFinite(ratePercent) ||
      ratePercent < 0 || ratePercent > 100 ||
      Math.abs(ratePercent * 100 - Math.round(ratePercent * 100)) > 1e-8
    )) {
      throw new BadRequestException('پورسانت باید عددی بین صفر تا ۱۰۰ و حداکثر با دو رقم اعشار باشد.');
    }
    const id = new Types.ObjectId(categoryId);
    const category = await this.db.collection<any>('categories').findOne({ _id: id }, { projection: { _id: 1, name: 1 } });
    if (!category) throw new NotFoundException('دسته‌بندی پیدا نشد.');

    const now = new Date();
    const rateBps = ratePercent === null ? null : Math.round(ratePercent * 100);
    const result = await this.db.collection<any>('category_commission_policies').findOneAndUpdate(
      { categoryId: id },
      {
        $set: { rateBps, updatedAt: now, updatedBy: actorId },
        $setOnInsert: { categoryId: id, createdAt: now },
        $inc: { version: 1 },
      },
      { upsert: true, returnDocument: 'after' },
    ) as any;
    const updated = result?.value && typeof result.value === 'object'
      ? result.value
      : result ?? await this.db.collection<any>('category_commission_policies').findOne({ categoryId: id });
    const version = Number(updated?.version ?? 1);
    await this.db.collection<any>('category_commission_policy_versions').insertOne({
      _id: new Types.ObjectId(), categoryId: id, categoryName: category.name,
      version, rateBps, ratePercent, actorId, createdAt: now, schemaVersion: 1,
    });
    await this.db.collection<any>('audit_logs').insertOne({
      eventId: randomUUID(), eventName: 'category_commission_updated', actorType: 'admin',
      actorId, targetId: categoryId, occurredAt: now, createdAt: now,
      metadata: { categoryName: category.name, ratePercent, rateBps, version },
    }).catch(() => undefined);
    return this.list();
  }

  async resolveRates(categoryIds: string[]): Promise<Map<string, ResolvedCategoryCommission>> {
    await this.ensureIndexes();
    const ids = [...new Set(categoryIds.filter(id => Types.ObjectId.isValid(id)))];
    if (!ids.length) return new Map();
    const categoryById = new Map<string, any>();
    let pending = ids.map(id => new Types.ObjectId(id));
    for (let depth = 0; depth < 3 && pending.length; depth++) {
      const rows = await this.db.collection<any>('categories').find({ _id: { $in: pending } })
        .project({ _id: 1, name: 1, parentId: 1, level: 1 }).toArray();
      const next = new Map<string, any>();
      for (const row of rows) {
        const key = String(row._id);
        categoryById.set(key, row);
        if (row.parentId && !categoryById.has(String(row.parentId))) next.set(String(row.parentId), row.parentId);
      }
      pending = [...next.values()];
    }
    const policyIds = [...categoryById.keys()].map(id => new Types.ObjectId(id));
    const policies = policyIds.length
      ? await this.db.collection<any>('category_commission_policies').find({ categoryId: { $in: policyIds } }).toArray()
      : [];
    const policyById = new Map(policies.map(policy => [String(policy.categoryId), policy]));
    const resolved = new Map<string, ResolvedCategoryCommission>();
    for (const categoryId of ids) {
      let cursor = categoryById.get(categoryId);
      const category = cursor;
      let source: any = null;
      let sourcePolicy: any = null;
      let depth = 0;
      while (cursor && depth < 3) {
        const policy = policyById.get(String(cursor._id));
        if (policy && Number.isInteger(policy.rateBps) && policy.rateBps >= 0 && policy.rateBps <= 10_000) {
          source = cursor;
          sourcePolicy = policy;
          break;
        }
        cursor = cursor.parentId ? categoryById.get(String(cursor.parentId)) : undefined;
        depth++;
      }
      resolved.set(categoryId, {
        categoryId,
        categoryName: category?.name ? String(category.name) : null,
        rateBps: sourcePolicy ? Number(sourcePolicy.rateBps) : 0,
        sourceCategoryId: source ? String(source._id) : null,
        sourceCategoryName: source?.name ? String(source.name) : null,
        policyVersion: Number(sourcePolicy?.version ?? 0),
      });
    }
    return resolved;
  }
}
