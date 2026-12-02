import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, isObjectIdOrHexString } from 'mongoose';
import type { AccessContext } from '../auth/access';
import { Branch, Profile } from './organization.schemas';
import { SettingsList } from './organization.constants';
import { SettingsInputDto } from './dto/organization.dto';

@Injectable()
export class OrganizationSettingsService {
  constructor(
    @InjectModel(Branch.name) private readonly branches: Model<Branch>,
    @InjectModel(Profile.name) private readonly profiles: Model<Profile>,
  ) {}

  async list(list: SettingsList, access: AccessContext) {
    if (list === SettingsList.Profiles) return this.profiles.find().sort({ name: 1 }).lean();
    return this.branches.find(access.role === 'management' ? {} : { _id: access.branchId ?? null }).sort({ name: 1 }).lean();
  }

  create(list: SettingsList, input: SettingsInputDto) {
    return this.save(list, input);
  }

  update(list: SettingsList, id: string, input: SettingsInputDto) {
    if (!isObjectIdOrHexString(id)) throw new BadRequestException('شناسه معتبر نیست.');
    return this.save(list, input, id);
  }

  private async save(list: SettingsList, input: SettingsInputDto, id?: string) {
    const model = (list === SettingsList.Branches ? this.branches : this.profiles) as Model<Branch | Profile>;
    if ((!id && (!input.name?.trim() || !input.code)) || input.name?.trim() === '' ||
        Object.values(input).some(value => value === null) || (list === SettingsList.Profiles && input.city !== undefined)) {
      throw new BadRequestException('نام، کد یا فیلدهای رکورد معتبر نیستند.');
    }
    try {
      await model.init();
      const fields = Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined));
      const result = id ? await model.findByIdAndUpdate(id, { $set: fields }, { returnDocument: 'after', runValidators: true })
        : await model.create(fields);
      if (!result) throw new NotFoundException('رکورد پیدا نشد.');
      return result;
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 11000) {
        throw new ConflictException('این کد قبلاً ثبت شده است.');
      }
      throw error;
    }
  }
}
