import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Schema as MongoSchema, Types } from 'mongoose';
import { MATERIAL_SUPPLIER_CATEGORIES } from './supplier-categories';

const categoryIds = MATERIAL_SUPPLIER_CATEGORIES.map(item => item.id);

@Schema({ strict: 'throw' })
export class MaterialSupplierProduct {
  @Prop({ required: true, trim: true, maxlength: 160 }) title!: string;
  @Prop({ required: true, enum: categoryIds }) categoryId!: string;
  @Prop({ required: true, trim: true, maxlength: 80 }) subcategoryId!: string;
  @Prop({ trim: true, maxlength: 100 }) brand?: string;
  @Prop({ trim: true, maxlength: 1000 }) description?: string;
  @Prop({ trim: true, maxlength: 2048 }) imageUrl?: string;
  @Prop({ default: true }) isActive!: boolean;
  @Prop({ default: 0, min: 0, max: 100 }) priority!: number;
}

export const MaterialSupplierProductSchema = SchemaFactory.createForClass(MaterialSupplierProduct);

@Schema({ _id: false, strict: 'throw' })
export class MaterialSupplierCatalogAsset {
  @Prop({ required: true, trim: true, maxlength: 120 }) url!: string;
  @Prop({ required: true, trim: true, maxlength: 180 }) fileName!: string;
  @Prop({ required: true, enum: ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'] }) mimeType!: string;
}
export const MaterialSupplierCatalogAssetSchema = SchemaFactory.createForClass(MaterialSupplierCatalogAsset);

@Schema({ collection: 'material_suppliers', timestamps: true, strict: 'throw', optimisticConcurrency: true })
export class MaterialSupplier {
  @Prop({ required: true, trim: true, maxlength: 160 }) name!: string;
  @Prop({ trim: true, maxlength: 120 }) contactName?: string;
  @Prop({ trim: true, match: /^\d{1,10}$/ }) provinceCode?: string;
  @Prop({ trim: true, match: /^\d{1,10}$/ }) cityCode?: string;
  @Prop({ type: MaterialSupplierCatalogAssetSchema }) catalogAsset?: MaterialSupplierCatalogAsset;
  @Prop({ required: true }) phone!: string;
  @Prop() alternatePhone?: string;
  @Prop({ trim: true, lowercase: true }) email?: string;
  @Prop() website?: string;
  @Prop({ required: true }) province!: string;
  @Prop({ required: true }) city!: string;
  @Prop() address?: string;
  @Prop() hours?: string;
  @Prop() description?: string;
  @Prop({ type: [{ type: MongoSchema.Types.ObjectId, ref: 'Tag' }], default: [] }) tagIds!: Types.ObjectId[];
  @Prop({ type: [MaterialSupplierProductSchema], default: [] }) products!: MaterialSupplierProduct[];
  @Prop({ default: false }) isActive!: boolean;
  @Prop({ default: 0, min: 0, max: 100 }) priority!: number;
  @Prop({ default: 0, min: 0 }) feedbackCount!: number;
  @Prop({ default: 0, min: 0 }) positiveFeedbackCount!: number;
  @Prop({ default: 0.5, min: 0, max: 1 }) feedbackScore!: number;
}

export const MaterialSupplierSchema = SchemaFactory.createForClass(MaterialSupplier);
MaterialSupplierSchema.index({ isActive: 1, priority: -1, feedbackScore: -1, feedbackCount: -1, _id: 1 });
MaterialSupplierSchema.index({ tagIds: 1, isActive: 1 });
MaterialSupplierSchema.index({ isActive: 1, 'products.isActive': 1, 'products.categoryId': 1, 'products.subcategoryId': 1 });
