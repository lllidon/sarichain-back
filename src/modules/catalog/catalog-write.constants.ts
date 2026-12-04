import { CatalogCollection } from './catalog-collection';
import { Types } from 'mongoose';

export const commonKeys = ['name', 'slug', 'imageUrl', 'thumbnailUrl', 'shortDescription', 'description', 'isActive', 'tagIds'];
export const specificKeys: Record<CatalogCollection, string[]> = {
  [CatalogCollection.Brands]: [],
  [CatalogCollection.Categories]: ['parentId'],
  [CatalogCollection.Products]: ['sku', 'itemId', 'categoryId', 'brandId', 'kind', 'masterId', 'basePrice', 'price', 'saleUnit', 'saleUnitCode', 'saleUnits', 'gallery', 'maxOrderQuantity', 'priceAdjustment', 'physical', 'options'],
};

export const idOf = (id: string) => new Types.ObjectId(id);
