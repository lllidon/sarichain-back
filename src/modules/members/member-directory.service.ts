import { ConflictException, ForbiddenException, Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, Model } from 'mongoose';
import type { AccessContext } from '../auth/access';
import { LocationsService } from '../locations/locations.service';
import { Branch, Profile } from '../organization/organization.schemas';
import { User } from '../auth/schemas/user.schema';
import { normalizePhone } from '../auth/phone';
import { CatalogQueryDto } from '../catalog/catalog-query.dto';
import { MarketplaceMember, MemberPhone } from './member.schemas';
import { MemberGroup } from './member-types';
import { MembersBaseService, externalRoleFilter } from './members.base';
import { MemberMutationService } from './member-mutation.service';

@Injectable()
export class MemberDirectoryService extends MembersBaseService {
  constructor(
    @InjectModel(User.name) users: Model<User>,
    @InjectModel(MarketplaceMember.name) marketplace: Model<MarketplaceMember>,
    @InjectModel(MemberPhone.name) phones: Model<MemberPhone>,
    @InjectModel(Branch.name) branches: Model<Branch>,
    @InjectModel(Profile.name) profiles: Model<Profile>,
    locations: LocationsService,
    @InjectConnection() connection: Connection,
    private readonly mutation: MemberMutationService,
  ) { super(users, marketplace, phones, branches, profiles, locations, connection); }

  async list(group: MemberGroup, { search, limit, page }: CatalogQueryDto, access: AccessContext) {
    const model = this.models[group];
    const query = search?.trim();
    const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const searchByName = { fullName: new RegExp(escape(query ?? ''), 'iu') };
    const searchFilter = query ? { $or: [
      searchByName,
      { organization: new RegExp(escape(query), 'iu') },
      { phone: new RegExp(escape(normalizePhone(query).replace(/^0(?=9)/, '+98'))) },
      ...(group === MemberGroup.Users ? [{ username: new RegExp(escape(query), 'iu') }] : []),
    ] } : {};
    if (access.role === 'admin' && !access.branchId) throw new ForbiddenException('شعبه حساب مشخص نیست.');
    const scope = access.role === 'management' ? {} : group === MemberGroup.Users
      ? { $or: [{ role: 'admin', branchId: { $ne: access.branchId } }, { role: 'client', branchId: access.branchId }] }
      : { branchId: access.branchId };
    const visibleSearch = access.role === 'admin' && group === MemberGroup.Users && query
      ? { $or: [searchByName, { $and: [{ branchId: access.branchId }, searchFilter] }] } : searchFilter;
    const filter = { $and: [scope, visibleSearch, group === MemberGroup.Users ? {} : externalRoleFilter[group]] };
    const sort = group === MemberGroup.Users ? 'branchId role _id' : '_id';
    const queryItems = model.find(filter).select('-passwordHash').sort(sort).skip((page - 1) * limit).limit(limit).populate('branchId', 'name');
    if (group === MemberGroup.Users) queryItems.populate('profileId', 'name');
    const [items, total] = await Promise.all([
      queryItems.lean(),
      model.countDocuments(filter),
    ]);
    return { items: items.map(item => {
      if (group !== MemberGroup.Users) {
        const member = item as unknown as MarketplaceMember;
        const type = group === MemberGroup.Customers ? member.customerType
          : group === MemberGroup.Producers ? member.producerType : member.serviceTypes[0];
        return { ...item, type };
      }
      if (access.role !== 'admin' || group !== MemberGroup.Users || !('role' in item) || item.role !== 'admin') return item;
      return { _id: item._id, fullName: item.fullName, role: item.role, branchId: item.branchId };
    }), total, limit, page };
  }

  async seedOrganization(password: string) {
    const branches = [
      { code: 'sari', name: 'شعبه ساری', city: 'ساری' },
      { code: 'babol', name: 'شعبه بابل', city: 'بابل' },
      { code: 'amol', name: 'شعبه آمل', city: 'آمل' },
      { code: 'qaemshahr', name: 'شعبه قائم‌شهر', city: 'قائم‌شهر' },
      { code: 'behshahr', name: 'شعبه بهشهر', city: 'بهشهر' },
    ];
    const profiles = [
      { code: 'accounting', name: 'حسابداری' },
      { code: 'sales', name: 'فروش' },
      { code: 'marketing', name: 'بازاریابی' },
      { code: 'operations', name: 'عملیات' },
    ];
    const database = this.branches.db.db;
    if (!database) throw new Error('MongoDB is not connected.');
    const seeds = database.collection<{ _id: string }>('catalog_seed_runs');
    const seedId = 'organization-access-v1';
    if (await seeds.findOne({ _id: seedId })) return;
    await Promise.all([this.branches.init(), this.profiles.init()]);
    const profileRows = [];
    for (const row of profiles) {
      profileRows.push(await this.profiles.findOneAndUpdate({ code: row.code }, { $setOnInsert: row },
        { upsert: true, returnDocument: 'after' }).orFail());
    }
    for (const [index, row] of branches.entries()) {
      const branch = await this.branches.findOneAndUpdate({ code: row.code }, { $setOnInsert: row },
        { upsert: true, returnDocument: 'after' }).orFail();
      for (const [offset, role] of (['admin', 'client'] as const).entries()) {
        const phone = '+989129000' + String(101 + index * 2 + offset);
        const existing = await this.models[MemberGroup.Users].findOne({ phone }).select('role branchId').lean();
        if (existing) {
          if (!('role' in existing) || existing.role !== role || !existing.branchId?.equals(branch._id)) {
            throw new ConflictException('شماره یکی از حساب‌های آزمایشی در استفاده است.');
          }
          continue;
        }
        await this.mutation.save(MemberGroup.Users, {
          fullName: `${role === 'admin' ? 'ادمین' : 'کلاینت'} آزمایشی ${row.city}`,
          phone, role, branchId: branch.id, profileId: profileRows[(index + offset) % profileRows.length].id,
          type: role === 'admin' ? 'operations' : 'sales', password,
        });
      }
    }
    await seeds.updateOne({ _id: seedId }, { $setOnInsert: { _id: seedId } }, { upsert: true });
  }

  async seedMarketplace() {
    const rows: Array<[MemberGroup, string, string, string, string?]> = [
      [MemberGroup.Customers, '+989214234099', 'مشتری آزمایشی ساری', 'consumer', '123'],
      [MemberGroup.Customers, '+989129001001', 'مشتری آزمایشی بابل', 'retailer'],
      [MemberGroup.Customers, '+989129001002', 'مشتری آزمایشی آمل', 'consumer'],
      [MemberGroup.Customers, '+989129001003', 'مشتری آزمایشی قائم‌شهر', 'wholesaler'],
      [MemberGroup.Customers, '+989129001004', 'مشتری آزمایشی بهشهر', 'retailer'],
      [MemberGroup.Producers, '+989112244099', 'تولیدکننده آزمایشی ساری', 'orchard', '123'],
      [MemberGroup.Producers, '+989129001005', 'تولیدکننده آزمایشی بابل', 'farm'],
      [MemberGroup.Producers, '+989129001006', 'تولیدکننده آزمایشی آمل', 'greenhouse'],
      [MemberGroup.Services, '+989129001007', 'ارائه‌دهنده آزمایشی انبارداری', 'warehouse'],
      [MemberGroup.Services, '+989129001008', 'ارائه‌دهنده آزمایشی برداشت', 'harvest'],
      [MemberGroup.Services, '+989129001009', 'ناظر آزمایشی', 'supervisor'],
    ];
    const seeds = this.marketplace.db.db!.collection<{ _id: string }>('catalog_seed_runs');
    const seedId = 'marketplace-demo-v1';
    if (await seeds.findOne({ _id: seedId })) return;
    for (const [group, phone, fullName, type, password] of rows) {
      if (await this.marketplace.exists({ phone })) continue;
      await this.mutation.save(group, { phone, fullName, type, password });
    }
    await seeds.updateOne({ _id: seedId }, { $setOnInsert: { _id: seedId } }, { upsert: true });
  }
}
