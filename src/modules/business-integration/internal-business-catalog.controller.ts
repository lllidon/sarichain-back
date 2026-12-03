import { BadRequestException, Controller, Get, NotFoundException, Param, Query, UseGuards } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ApiExcludeController } from '@nestjs/swagger';
import { isObjectIdOrHexString, Model } from 'mongoose';
import { Brand } from '../brands/schemas/brand.schema';
import { Category } from '../categories/schemas/category.schema';
import { Product } from '../products/schemas/product.schema';
import { InternalServiceGuard } from './internal-service.guard';

type CatalogCollection = 'products' | 'categories' | 'brands';

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const entryFields = 'name slug imageUrl thumbnailUrl shortDescription description isActive';
const productFields = entryFields + ' sku itemId kind masterId categoryId brandId basePrice price priceAdjustment saleUnit saleUnits gallery maxOrderQuantity options physical';

@ApiExcludeController()
@Controller('internal/business-catalog')
@UseGuards(InternalServiceGuard)
export class InternalBusinessCatalogController {
  constructor(
    @InjectModel(Product.name) private readonly products: Model<Product>,
    @InjectModel(Category.name) private readonly categories: Model<Category>,
    @InjectModel(Brand.name) private readonly brands: Model<Brand>,
  ) {}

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
