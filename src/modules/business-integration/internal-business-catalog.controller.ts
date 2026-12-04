import {
  BadRequestException,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  NotFoundException,
  OnModuleInit,
  Param,
  Post,
  Query,
  Body,
  UseGuards,
} from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ApiExcludeController } from '@nestjs/swagger';
import { Connection, isObjectIdOrHexString, Model, Types } from 'mongoose';
import { Brand } from '../brands/schemas/brand.schema';
import { Category } from '../categories/schemas/category.schema';
import { Product } from '../products/schemas/product.schema';
import { configuredProducerPriceRange } from '../catalog/producer-offers';
import { InternalServiceGuard } from './internal-service.guard';
import { BusinessTenantRegistryService } from '../businesses/business-tenant-registry.service';

type CatalogCollection = 'products' | 'categories' | 'brands';

interface BusinessOfferSyncInput {
  businessId?: string;
  coreMemberId?: string;
  businessProductId?: string;
  coreProductId?: string;
  priceMinor?: number;
  currencyCode?: string;
  stock?: number;
  unit?: string;
  pickupLocation?: {
    id?: string; title?: string; details?: string; address?: string; city?: string; province?: string;
    latitude?: number; longitude?: number;
  } | null;
  isActive?: boolean;
}

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const entryFields = 'name slug imageUrl thumbnailUrl shortDescription description isActive';
const productFields = entryFields + ' sku itemId kind masterId categoryId brandId basePrice price priceAdjustment saleUnit saleUnits gallery maxOrderQuantity options physical';

@ApiExcludeController()
@Controller('internal/business-catalog')
@UseGuards(InternalServiceGuard)
export class InternalBusinessCatalogController implements OnModuleInit {
  constructor(
    @InjectModel(Product.name) private readonly products: Model<Product>,
    @InjectModel(Category.name) private readonly categories: Model<Category>,
    @InjectModel(Brand.name) private readonly brands: Model<Brand>,
    @InjectConnection() private readonly connection: Connection,
    private readonly businessTenants: BusinessTenantRegistryService,
  ) {}

  async onModuleInit() {
    const db = this.connection.db;
    if (!db) return;
    await db.collection('web_workspace_entries').createIndex(
      { memberId: 1, 'offer.businessProductId': 1 },
      {
        unique: true,
        partialFilterExpression: {
          section: 'products',
          'offer.businessProductId': { $type: 'string' },
        },
        name: 'uniq_business_accounting_offer',
      },
    );
  }

  @Post('business-offers/sync')
  async syncBusinessOffer(@Body() input: BusinessOfferSyncInput) {
    const businessId = String(input.businessId ?? '');
    const coreMemberId = String(input.coreMemberId ?? businessId);
    const businessProductId = String(input.businessProductId ?? '');
    const coreProductId = String(input.coreProductId ?? '');

    if (!isObjectIdOrHexString(businessId) ||
        !isObjectIdOrHexString(coreMemberId) ||
        !isObjectIdOrHexString(businessProductId) ||
        !isObjectIdOrHexString(coreProductId)) {
      throw new BadRequestException('شناسه کسب‌وکار یا محصول برای انتشار معتبر نیست.');
    }

    const db = this.connection.db;
    if (!db) throw new ConflictException('اتصال دیتابیس هسته آماده نیست.');

    await this.businessTenants.assertTenantOwner(businessId, coreMemberId);
    const memberId = new Types.ObjectId(coreMemberId);
    const member = await db.collection<any>('members').findOne(
      { _id: memberId, isActive: { $ne: false } },
      { projection: { producerType: 1, sellerReview: 1, allowedProductCategoryIds: 1 } },
    );
    if (!member?.producerType || member.sellerReview?.status !== 'approved') {
      throw new ForbiddenException('حساب کسب‌وکار باید در هسته دهات به‌عنوان تولیدکننده تأیید شده باشد.');
    }

    const entries = db.collection<any>('web_workspace_entries');
    const productId = new Types.ObjectId(coreProductId);
    const existing = await entries.findOne(
      {
        section: 'products',
        memberId,
        $or: [
          { 'offer.businessId': businessId, 'offer.businessProductId': businessProductId },
          { 'offer.businessId': businessId, 'offer.productId': productId },
          { 'offer.businessId': { $exists: false }, 'offer.productId': productId },
        ],
      },
      { sort: { updatedAt: -1, createdAt: -1, _id: -1 } },
    );

    const active = input.isActive !== false;
    if (!active) {
      if (!existing) return { published: false, inactive: true };
      const reservedStock = Number(existing.offer?.reservedStock ?? 0);
      if (reservedStock > 0) {
        throw new ConflictException('برای این محصول سفارش بازارگاهی در حال انجام است؛ ابتدا سفارش‌های باز را تعیین تکلیف کنید.');
      }
      await entries.updateOne(
        { _id: existing._id, memberId, section: 'products' },
        { $set: { 'offer.isActive': false, 'offer.stock': 0, updatedAt: new Date() } },
      );
      return { published: false, inactive: true, id: String(existing._id) };
    }

    const product = await this.products.findOne({
      _id: productId,
      kind: 'master',
      isActive: true,
    }).select(productFields).lean().exec();
    if (!product) throw new NotFoundException('محصول اصلی دهات پیدا نشد یا غیرفعال است.');

    const allowedCategories: string[] = Array.isArray(member.allowedProductCategoryIds)
      ? member.allowedProductCategoryIds.map(String)
      : [];
    if (!await this.isCategoryAllowed(product.categoryId, allowedCategories)) {
      throw new ForbiddenException('این دسته‌بندی و دسته‌بندی‌های بالادستی آن در مجوز فعالیت تولیدی کسب‌وکار قرار ندارند.');
    }

    const priceMinor = Number(input.priceMinor);
    const stock = Number(input.stock);
    const currencyCode = String(input.currencyCode ?? '').trim().toUpperCase();
    const unit = String(input.unit ?? '').trim();
    if (currencyCode !== 'IRR') {
      throw new BadRequestException('فعلاً انتشار قیمت کسب‌وکار با واحد ریال پشتیبانی می‌شود.');
    }
    if (!Number.isSafeInteger(priceMinor) || priceMinor <= 0) {
      throw new BadRequestException('قیمت خرده‌فروشی محصول باید مبلغ صحیح و مثبت به ریال باشد.');
    }
    if (!Number.isFinite(stock) || stock < 0 || stock > 1_000_000_000 ||
        Math.round(stock * 1000) / 1000 !== stock) {
      throw new BadRequestException('موجودی قابل انتشار معتبر نیست.');
    }
    if (!unit || unit.length > 40) {
      throw new BadRequestException('واحد پایه محصول معتبر نیست.');
    }

    const pickupLocation = input.pickupLocation ?? null;
    if (pickupLocation && (
      !isObjectIdOrHexString(pickupLocation.id ?? '') ||
      typeof pickupLocation.title !== 'string' || !pickupLocation.title.trim() || pickupLocation.title.length > 120 ||
      !Number.isFinite(pickupLocation.latitude) || Math.abs(Number(pickupLocation.latitude)) > 90 ||
      !Number.isFinite(pickupLocation.longitude) || Math.abs(Number(pickupLocation.longitude)) > 180 ||
      ['details', 'address', 'city', 'province'].some(key => {
        const value = pickupLocation[key as keyof typeof pickupLocation];
        return value !== undefined && (typeof value !== 'string' || value.length > 1000);
      })
    )) {
      throw new BadRequestException('موقعیت انبار برای بارگیری معتبر نیست.');
    }

    const activeRate = await db.collection<any>('financial_rate_versions').findOne(
      { status: 'active' },
      { sort: { effectiveFrom: -1 } },
    );
    const rateTomanPerKarsha = Number(activeRate?.rateTomanPerKarsha);
    if (!Number.isFinite(rateTomanPerKarsha) || rateTomanPerKarsha <= 0) {
      throw new ConflictException('برای انتشار قیمت در بازارگاه، ابتدا نرخ فعال کارسا را در هسته دهات تأیید و منتشر کنید.');
    }

    // Keep the original Rial price for live conversion at marketplace display time.
    // 10 Rial = 1 Toman. The stored Karsha value is a compatibility/fallback snapshot.
    const priceKarsha = Math.round((priceMinor / 10 / rateTomanPerKarsha) * 10_000) / 10_000;
    const range = configuredProducerPriceRange(product as any);
    if (!Number.isFinite(priceKarsha) || priceKarsha <= 0 ||
        priceKarsha < range.min || priceKarsha > range.max) {
      throw new BadRequestException(
        `قیمت تبدیل‌شده محصول (${priceKarsha}) باید در محدوده مجاز ${range.min} تا ${range.max} کارسا باشد.`,
      );
    }

    const reservedStock = Math.max(0, Number(existing?.offer?.reservedStock ?? 0));
    const totalStock = Math.round((stock + reservedStock) * 1000) / 1000;
    const now = new Date();
    const offer = {
      ...(existing?.offer ?? {}),
      businessId,
      productId,
      businessProductId,
      sku: product.sku,
      unit,
      price: priceKarsha,
      sourcePriceMinor: priceMinor,
      sourceCurrencyCode: currencyCode,
      stock: totalStock,
      reservedStock,
      pickupLocation: pickupLocation ? {
        id: String(pickupLocation.id),
        title: pickupLocation.title!.trim(),
        ...(pickupLocation.details?.trim() && { details: pickupLocation.details.trim() }),
        ...(pickupLocation.address?.trim() && { address: pickupLocation.address.trim() }),
        ...(pickupLocation.city?.trim() && { city: pickupLocation.city.trim() }),
        ...(pickupLocation.province?.trim() && { province: pickupLocation.province.trim() }),
        latitude: Number(pickupLocation.latitude),
        longitude: Number(pickupLocation.longitude),
      } : null,
      isActive: true,
      source: 'business_accounting',
    };

    let offerId: Types.ObjectId;
    if (existing) {
      const updated = await entries.updateOne(
        { _id: existing._id, memberId, section: 'products' },
        { $set: { title: product.name, details: product.shortDescription || product.description || '', offer, updatedAt: now } },
      );
      if (updated.matchedCount !== 1) throw new ConflictException('به‌روزرسانی پیشنهاد بازارگاهی انجام نشد؛ دوباره تلاش کنید.');
      offerId = existing._id as Types.ObjectId;
    } else {
      const created = await entries.insertOne({
        section: 'products',
        memberId,
        title: product.name,
        details: product.shortDescription || product.description || '',
        offer,
        createdAt: now,
        updatedAt: now,
      });
      offerId = created.insertedId;
    }

    return {
      published: true,
      id: String(offerId),
      priceKarsha,
      stock,
      unit,
    };
  }

  private async isCategoryAllowed(categoryId: unknown, allowedCategoryIds: string[]) {
    const allowed = new Set(allowedCategoryIds.map(String));
    let currentId = String(categoryId ?? '');
    for (let depth = 0; currentId && depth < 3; depth++) {
      if (allowed.has(currentId)) return true;
      if (!isObjectIdOrHexString(currentId)) return false;
      const category = await this.categories.findById(currentId).select('parentId').lean().exec();
      currentId = category?.parentId ? String(category.parentId) : '';
    }
    return false;
  }

  @Get(':collection')
  async list(
    @Param('collection') collection: string,
    @Query('page') rawPage?: string,
    @Query('limit') rawLimit?: string,
    @Query('search') search?: string,
  ) {
    const page = Math.max(1, Number(rawPage) || 1);
    const limit = Math.min(100, Math.max(1, Number(rawLimit) || 25));
    const escaped = search?.trim() ? escapeRegex(search.trim()) : undefined;
    const pattern = escaped ? new RegExp(escaped, 'iu') : undefined;

    switch (collection as CatalogCollection) {
      case 'products': {
        const filter = { kind: 'master' as const, isActive: true, ...(pattern && { $or: [{ name: pattern }, { sku: pattern }, { slug: pattern }] }) };
        const [items, total] = await Promise.all([
          this.products.find(filter).select(productFields).populate('categoryId', 'name slug imageUrl thumbnailUrl')
            .populate('brandId', 'name slug imageUrl thumbnailUrl').sort({ name: 1, _id: 1 })
            .skip((page - 1) * limit).limit(limit).lean().exec(),
          this.products.countDocuments(filter).exec(),
        ]);
        return { items, total, page, limit };
      }
      case 'categories': {
        const filter = { isActive: true, ...(pattern && { $or: [{ name: pattern }, { slug: pattern }] }) };
        const [items, total] = await Promise.all([
          this.categories.find(filter).select(entryFields + ' parentId level').sort({ level: 1, name: 1 })
            .skip((page - 1) * limit).limit(limit).lean().exec(),
          this.categories.countDocuments(filter).exec(),
        ]);
        return { items, total, page, limit };
      }
      case 'brands': {
        const filter = { isActive: true, ...(pattern && { $or: [{ name: pattern }, { slug: pattern }] }) };
        const [items, total] = await Promise.all([
          this.brands.find(filter).select(entryFields).sort({ name: 1, _id: 1 })
            .skip((page - 1) * limit).limit(limit).lean().exec(),
          this.brands.countDocuments(filter).exec(),
        ]);
        return { items, total, page, limit };
      }
      default:
        throw new BadRequestException('Unsupported catalog collection.');
    }
  }

  @Get(':collection/:id')
  async getOne(@Param('collection') collection: string, @Param('id') id: string) {
    if (!isObjectIdOrHexString(id)) throw new BadRequestException('Invalid catalog identifier.');
    switch (collection as CatalogCollection) {
      case 'products': {
        const product = await this.products.findOne({ _id: id, kind: 'master', isActive: true })
          .select(productFields).populate('categoryId', 'name slug imageUrl thumbnailUrl')
          .populate('brandId', 'name slug imageUrl thumbnailUrl').lean().exec();
        if (!product) throw new NotFoundException('Core product not found.');
        const variants = await this.products.find({ masterId: id, kind: 'variant', isActive: true })
          .select(productFields).populate('categoryId', 'name slug imageUrl thumbnailUrl')
          .populate('brandId', 'name slug imageUrl thumbnailUrl').sort({ _id: 1 }).lean().exec();
        return { ...product, variants };
      }
      case 'categories': {
        const category = await this.categories.findOne({ _id: id, isActive: true })
          .select(entryFields + ' parentId level').lean().exec();
        if (!category) throw new NotFoundException('Core category not found.');
        return category;
      }
      case 'brands': {
        const brand = await this.brands.findOne({ _id: id, isActive: true })
          .select(entryFields).lean().exec();
        if (!brand) throw new NotFoundException('Core brand not found.');
        return brand;
      }
      default:
        throw new BadRequestException('Unsupported catalog collection.');
    }
  }
}
