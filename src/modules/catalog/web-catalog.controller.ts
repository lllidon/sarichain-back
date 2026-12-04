import { Controller, Get, NotFoundException, Param, Query } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ApiTags } from '@nestjs/swagger';
import { QueryFilter, isObjectIdOrHexString, Model } from 'mongoose';
import { Brand } from '../brands/schemas/brand.schema';
import { Category } from '../categories/schemas/category.schema';
import { Product } from '../products/schemas/product.schema';
import { CatalogQueryDto } from './catalog-query.dto';
import { configuredProducerPriceRange, customerFacingPrice, producerOffers } from './producer-offers';

const fields = 'name slug imageUrl thumbnailUrl shortDescription description';
const productFields = fields + ' sku kind categoryId brandId masterId basePrice price saleUnit saleUnitCode saleUnits gallery maxOrderQuantity priceAdjustment options physical';

@ApiTags('web')
@Controller('web')
export class WebCatalogController {
  constructor(
    @InjectModel(Product.name) private readonly products: Model<Product>,
    @InjectModel(Category.name) private readonly categories: Model<Category>,
    @InjectModel(Brand.name) private readonly brands: Model<Brand>,
  ) {}

  @Get('products')
  async listProducts(@Query() query: CatalogQueryDto) {
    const page = await this.list(this.products, query, productFields, ['name', 'slug', 'sku'], { kind: 'master' });
    return { ...page, items: await this.withVariants(page.items) };
  }

  @Get('products/by-ids')
  async productsByIds(@Query('ids') rawIds?: string) {
    const ids = [...new Set((rawIds ?? '').split(',').filter(isObjectIdOrHexString))].slice(0, 100);
    if (!ids.length) return { items: [] };

    const selected = await this.products.find({ _id: { $in: ids }, isActive: true })
      .select(productFields).lean();
    const masterIds = [...new Set(selected.map(product =>
      product.kind === 'master' ? String(product._id) : product.masterId ? String(product.masterId) : '',
    ).filter(Boolean))];
    if (!masterIds.length) return { items: [] };

    const masters = await this.products.find({
      _id: { $in: masterIds }, kind: 'master', isActive: true,
    }).select(productFields).lean();

    return { items: await this.withVariants(masters) };
  }

  @Get('products/:id')
  async product(@Param('id') id: string) {
    if (!isObjectIdOrHexString(id)) throw new NotFoundException();
    const product = await this.products.findOne({ _id: id, kind: 'master', isActive: true }).select(productFields).lean();
    if (!product) throw new NotFoundException();
    const [view] = await this.withVariants([product]);
    return view;
  }

  @Get('categories')
  listCategories(@Query() query: CatalogQueryDto) {
    return this.list(this.categories, query, fields + ' parentId level');
  }

  @Get('brands')
  listBrands(@Query() query: CatalogQueryDto) {
    return this.list(this.brands, query, fields);
  }

  private async withVariants<T extends { _id: unknown }>(products: T[]) {
    if (!products.length) return [];
    const variants = await this.products.find({
      masterId: { $in: products.map(product => String(product._id)) }, kind: 'variant', isActive: true,
    }).select(productFields).sort({ _id: 1 }).lean();
    const offers = await producerOffers(this.products.db.db!, [...products, ...variants].map(product => String(product._id)));
    const mastersById = new Map(products.map(product => [String(product._id), product]));
    function withOffers<T extends { _id: unknown }>(product: T, master?: { price?: { min?: number; max?: number } | null }) {
      const available = offers.get(String(product._id)) ?? [];
      const selected = available.find(offer => offer.stock >= 1) ?? available[0];
      const producerPriceRange = configuredProducerPriceRange(product as T & { price?: { min?: number; max?: number } | null }, master);
      return { ...product, producerPriceRange, offers: available.map(({ sellerId, price, ...offer }) => ({ ...offer, price: customerFacingPrice(price) })), price: selected ? { min: customerFacingPrice(selected.price), max: customerFacingPrice(selected.price) } : null };
    }
    const grouped = new Map<string, ReturnType<typeof withOffers<(typeof variants)[number]>>[]>();
    for (const variant of variants) {
      const key = String(variant.masterId);
      const group = grouped.get(key) ?? [];
      group.push(withOffers(variant, mastersById.get(key) as { price?: { min?: number; max?: number } | null } | undefined));
      grouped.set(key, group);
    }
    return products.map(product => ({ ...withOffers(product), variants: grouped.get(String(product._id)) ?? [] }));
  }

  private async list<T>(model: Model<T>, { page, limit, search }: CatalogQueryDto, projection: string, searchable = ['name', 'slug'], extra: QueryFilter<T> = {}) {
    const escaped = search?.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const filter = {
      ...extra,
      isActive: true,
      ...(escaped && { $or: searchable.map(field => ({ [field]: new RegExp(escaped, 'iu') })) }),
    };
    const [items, total] = await Promise.all([
      model.find(filter).select(projection).sort({ _id: 1 }).skip((page - 1) * limit).limit(limit).lean(),
      model.countDocuments(filter),
    ]);
    return { items, total, page, limit };
  }
}
