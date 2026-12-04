import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types, isObjectIdOrHexString } from 'mongoose';
import { configuredProducerPriceRange } from '../catalog/producer-offers';
import { ImportProductOffersDto, ProductOfferDto, ProductOfferLocationDto } from './dto/web-workspace.dto';
import { Section } from './workspace.constants';
import { WebWorkspaceBaseService } from './web-workspace.base';

@Injectable()
export class WorkspaceOfferService extends WebWorkspaceBaseService {
  constructor(@InjectConnection() connection: Connection) { super(connection); }

  private async isCategoryAllowed(categoryId: unknown, allowedCategoryIds: unknown[]) {
    const allowed = new Set(allowedCategoryIds.map(String));
    let currentId = String(categoryId ?? '');
    for (let depth = 0; currentId && depth < 3; depth++) {
      if (allowed.has(currentId)) return true;
      if (!isObjectIdOrHexString(currentId)) return false;
      const category = await this.db.collection('categories').findOne(
        { _id: new Types.ObjectId(currentId) },
        { projection: { parentId: 1 } },
      );
      currentId = category?.parentId ? String(category.parentId) : '';
    }
    return false;
  }

  async importOffers(member: any, input: ImportProductOffersDto) {
    if (!member.producerType || member.sellerReview?.status !== 'approved') {
      throw new ForbiddenException('دسترسی عرضه محصول برای این حساب تأیید نشده است.');
    }
    if (!Array.isArray(input.rows) || !input.rows.length || input.rows.length > 1000) {
      throw new BadRequestException('فایل باید بین ۱ تا ۱۰۰۰ ردیف داشته باشد.');
    }
    const seen = new Set<string>();
    const results: Array<{ id: string; success: boolean; message?: string }> = [];
    const requestedIds = input.rows
      .map(row => typeof row.id === 'string' && isObjectIdOrHexString(row.id) ? new Types.ObjectId(row.id) : null)
      .filter((id): id is Types.ObjectId => id !== null);
    const ownedOffers = await this.entries.find({
      _id: { $in: requestedIds }, section: Section.Products, memberId: member._id,
    }, { projection: { 'offer.productId': 1 } }).toArray();
    const offersById = new Map(ownedOffers.map(offer => [String(offer._id), offer]));
    const productIds = [...new Set(ownedOffers.map(offer => String(offer.offer?.productId ?? '')).filter(id => isObjectIdOrHexString(id)))]
      .map(id => new Types.ObjectId(id));
    const products = this.db.collection('products');
    const productRows = productIds.length ? await products.find({
      _id: { $in: productIds }, isActive: true, kind: { $in: ['master', 'variant'] },
    }, { projection: { kind: 1, masterId: 1, price: 1 } }).toArray() : [];
    const masterIds = [...new Set(productRows.filter(product => product.kind === 'variant' && product.masterId)
      .map(product => String(product.masterId)))].map(id => new Types.ObjectId(id));
    const masterRows = masterIds.length ? await products.find({ _id: { $in: masterIds }, kind: 'master' },
      { projection: { price: 1 } }).toArray() : [];
    const mastersById = new Map(masterRows.map(master => [String(master._id), master]));
    const priceRanges = new Map(productRows.map(product => [
      String(product._id),
      configuredProducerPriceRange(product as any, product.masterId ? mastersById.get(String(product.masterId)) as any : undefined),
    ]));
    for (const row of input.rows) {
      const id = typeof row.id === 'string' && isObjectIdOrHexString(row.id) ? new Types.ObjectId(row.id) : null;
      if (!id || seen.has(String(id))) {
        results.push({ id: row.id ?? '', success: false, message: 'شناسه پیشنهاد فروش نامعتبر یا تکراری است.' });
        continue;
      }
      seen.add(String(id));
      if (typeof row.price !== 'number' || !Number.isFinite(row.price) || row.price < 0 || row.price > 1_000_000 ||
          typeof row.stock !== 'number' || !Number.isFinite(row.stock) || row.stock < 0 || row.stock > 1_000_000_000) {
        results.push({ id: String(id), success: false, message: 'قیمت یا موجودی معتبر نیست.' });
        continue;
      }
      const existingOffer = offersById.get(String(id));
      if (!existingOffer) {
        results.push({ id: String(id), success: false, message: 'پیشنهاد فروش متعلق به این حساب نیست یا وجود ندارد.' });
        continue;
      }
      const productId = String(existingOffer.offer?.productId ?? '');
      const range = priceRanges.get(productId);
      if (!range) {
        results.push({ id: String(id), success: false, message: 'مدیریت هنوز محدوده حداقل و حداکثر قیمت این محصول را تعیین نکرده است.' });
        continue;
      }
      if (row.price < range.min || row.price > range.max) {
        results.push({ id: String(id), success: false, message: `قیمت باید بین ${range.min} و ${range.max} کارسا باشد.` });
        continue;
      }
      const updated = await this.entries.updateOne(
        { _id: id, section: Section.Products, memberId: member._id,
          $expr: { $gte: [{ $literal: row.stock }, { $ifNull: ['$offer.reservedStock', 0] }] } },
        { $set: { 'offer.price': row.price, 'offer.stock': row.stock, updatedAt: new Date() } },
      );
      if (updated.matchedCount) {
        await this.db.collection<any>('inventoryMovements').insertOne({
          _id: 'seller-stock-import:' + String(id) + ':' + new Types.ObjectId().toString(),
          productId,
          sellerId: String(member._id), offerId: String(id), quantity: row.stock,
          stockAfter: row.stock, movementType: 'seller_stock_imported',
          actor: { id: member._id, type: 'member' }, occurredAt: new Date(), schemaVersion: 2,
        });
      }
      results.push(updated.matchedCount
        ? { id: String(id), success: true }
        : { id: String(id), success: false, message: 'پیشنهاد فروش متعلق به این حساب نیست، وجود ندارد یا موجودی جدید از مقدار رزروشده کمتر است.' });
    }
    return { total: input.rows.length, updated: results.filter(row => row.success).length, results };
  }

  async updateOfferLocation(member: any, id: string, input: ProductOfferLocationDto) {
    if (!member.producerType || member.sellerReview?.status !== 'approved') {
      throw new ForbiddenException('دسترسی ویرایش عرضه برای این حساب تأیید نشده است.');
    }
    if (!isObjectIdOrHexString(id)) throw new NotFoundException();
    const location = await this.entries.findOne({
      _id: new Types.ObjectId(input.locationId), section: Section.Orchards, memberId: member._id,
    }, { projection: { title: 1, 'location.latitude': 1, 'location.longitude': 1 } });
    if (!location) throw new BadRequestException('موقعیت انتخاب‌شده معتبر نیست.');
    const latitude = location.location?.latitude;
    const longitude = location.location?.longitude;
    if (latitude === null || latitude === undefined || longitude === null || longitude === undefined ||
        !Number.isFinite(Number(latitude)) || Math.abs(Number(latitude)) > 90 ||
        !Number.isFinite(Number(longitude)) || Math.abs(Number(longitude)) > 180) {
      throw new BadRequestException('موقعیت انتخاب‌شده مختصات معتبر ندارد؛ موقعیت را دوباره روی نقشه ثبت کنید.');
    }
    const updated = await this.entries.updateOne({
      _id: new Types.ObjectId(id), section: Section.Products, memberId: member._id,
    }, { $set: { 'offer.locationId': location._id, 'offer.locationTitle': location.title, updatedAt: new Date() } });
    if (!updated.matchedCount) throw new NotFoundException();
    return { id, locationTitle: location.title };
  }

  async createOffer(member: any, input: ProductOfferDto) {
    if (!member.producerType || member.sellerReview?.status !== 'approved') throw new ForbiddenException('حساب تولیدکننده شما هنوز تأیید نشده است.');
    const location = input.locationId ? await this.entries.findOne({
      _id: new Types.ObjectId(input.locationId), section: Section.Orchards, memberId: member._id,
    }, { projection: { title: 1, 'location.latitude': 1, 'location.longitude': 1 } }) : null;
    if (input.locationId && !location) throw new BadRequestException('موقعیت انتخاب‌شده معتبر نیست.');
    const latitude = location?.location?.latitude;
    const longitude = location?.location?.longitude;
    if (location && (latitude === null || latitude === undefined || longitude === null || longitude === undefined ||
        !Number.isFinite(Number(latitude)) || Math.abs(Number(latitude)) > 90 ||
        !Number.isFinite(Number(longitude)) || Math.abs(Number(longitude)) > 180)) {
      throw new BadRequestException('موقعیت انتخاب‌شده مختصات معتبر ندارد؛ موقعیت را دوباره روی نقشه ثبت کنید.');
    }
    const products = this.db.collection('products');
    const fields = { name: 1, kind: 1, masterId: 1, categoryId: 1, saleUnit: 1, sku: 1, description: 1, price: 1 };
    const productId = new Types.ObjectId(input.productId);
    const product = await products.findOne({ _id: productId, isActive: true, kind: { $in: ['master', 'variant'] } },
      { projection: fields });
    if (!product) throw new BadRequestException('این محصول قابل انتخاب نیست.');
    const allowedCategories = member.allowedProductCategoryIds ?? [];
    if (!await this.isCategoryAllowed(product.categoryId, allowedCategories)) {
      throw new ForbiddenException('این دسته‌بندی و دسته‌بندی‌های بالادستی آن در مجوز فعالیت تولیدی شما قرار ندارند.');
    }
    const parent = product.kind === 'variant'
      ? await products.findOne({ _id: product.masterId, kind: 'master', isActive: true }, { projection: fields })
      : null;
    if (product.kind === 'variant' && !parent) throw new BadRequestException('محصول اصلی فعال نیست.');
    const priceRange = configuredProducerPriceRange(product as any, parent as any);
    if (!priceRange) throw new BadRequestException('مدیریت هنوز محدوده حداقل و حداکثر قیمت این محصول را تعیین نکرده است.');
    if (input.price < priceRange.min || input.price > priceRange.max) {
      throw new BadRequestException(`قیمت عرضه باید بین ${priceRange.min} و ${priceRange.max} کارسا باشد.`);
    }
    const unit = product.saleUnit || parent?.saleUnit
      || (parent ?? product).description?.match(/هر (لیتر|کیلوگرم)/)?.[1] || 'واحد';
    const { insertedId } = await this.entries.insertOne({
      section: Section.Products, memberId: member._id, title: product.name, details: input.notes?.trim() ?? '',
      offer: {
        productId, sku: product.sku, unit, price: input.price, stock: input.stock,
        ...(input.harvestDate && { harvestDate: input.harvestDate }),
        ...(location && { locationId: location._id, locationTitle: location.title }),
      },
      createdAt: new Date(),
    });
    await this.db.collection<any>('inventoryMovements').insertOne({
      _id: 'seller-stock-created:' + String(insertedId),
      productId: String(productId), sellerId: String(member._id), offerId: String(insertedId),
      quantity: input.stock, stockAfter: input.stock, movementType: 'seller_stock_created',
      actor: { id: member._id, type: 'member' }, occurredAt: new Date(), schemaVersion: 2,
    });
    return { id: insertedId };
  }
}
