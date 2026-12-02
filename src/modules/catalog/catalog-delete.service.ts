import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Brand } from '../brands/schemas/brand.schema';
import { Category } from '../categories/schemas/category.schema';
import { Product } from '../products/schemas/product.schema';
import { CatalogCollection } from './catalog-collection';
import { CatalogWriteCoordinator } from './catalog-write-coordinator.service';

@Injectable()
export class CatalogDeleteService {
  constructor(
    @InjectModel(Brand.name) private readonly brandModel: Model<Brand>,
    @InjectModel(Category.name) private readonly categoryModel: Model<Category>,
    @InjectModel(Product.name) private readonly productModel: Model<Product>,
    private readonly coordinator: CatalogWriteCoordinator,
  ) {}

  delete(collection: CatalogCollection, id: string) {
    return this.coordinator.write(async () => {
      let deleted: { deletedCount: number };
      if (collection === CatalogCollection.Brands) {
        if (await this.productModel.exists({ brandId: id })) throw new ConflictException('این برند به محصولی متصل است.');
        deleted = await this.brandModel.deleteOne({ _id: id });
      } else if (collection === CatalogCollection.Categories) {
        if (await this.categoryModel.exists({ parentId: id }) || await this.productModel.exists({ categoryId: id })) {
          throw new ConflictException('این دسته زیردسته یا محصول دارد.');
        }
        deleted = await this.categoryModel.deleteOne({ _id: id });
      } else {
        if (await this.productModel.exists({ masterId: id })) throw new ConflictException('این محصول گزینه وابسته دارد.');
        deleted = await this.productModel.deleteOne({ _id: id });
      }
      if (!deleted.deletedCount) throw new NotFoundException();
    });
  }
}
