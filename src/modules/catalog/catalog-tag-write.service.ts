import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { normalizeTagName, Tag } from './tag.schema';

@Injectable()
export class CatalogTagWriteService {
  constructor(@InjectModel(Tag.name) private readonly tagModel: Model<Tag>) {}

  async createTag(name: string) {
    const cleaned = normalizeTagName(name);
    if (!cleaned || cleaned.length > 60) throw new BadRequestException('نام تگ معتبر نیست.');
    const key = cleaned.toLowerCase();
    await this.tagModel.init();
    try {
      const tag = await this.tagModel.findOneAndUpdate({ key }, { $setOnInsert: { name: cleaned } }, { upsert: true, returnDocument: 'after', runValidators: true }).exec();
      return { _id: tag._id, name: tag.name };
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 11000) {
        const tag = await this.tagModel.findOne({ key }).orFail();
        return { _id: tag._id, name: tag.name };
      }
      throw error;
    }
  }
}
