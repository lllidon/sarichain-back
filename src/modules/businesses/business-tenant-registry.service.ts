import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isObjectIdOrHexString, Model, Types } from 'mongoose';
import { MarketplaceAccounts } from '../members/marketplace-account.service';
import { BusinessMembership, BusinessTenant } from './business.schemas';

@Injectable()
export class BusinessTenantRegistryService {
  constructor(
    @InjectModel(BusinessTenant.name) private readonly tenants: Model<BusinessTenant>,
    @InjectModel(BusinessMembership.name) private readonly memberships: Model<BusinessMembership>,
    private readonly marketplace: MarketplaceAccounts,
  ) {}

  async assertTenantOwner(businessId: string, coreMemberId: string): Promise<void> {
    if (!isObjectIdOrHexString(businessId) || !isObjectIdOrHexString(coreMemberId)) {
      throw new BadRequestException('شناسه کسب‌وکار یا حساب مالک معتبر نیست.');
    }
    const tenant = await this.tenants.findById(businessId).select('ownerMemberId status').lean().exec();
    // Legacy integrations used the member ID as businessId and have no tenant registry row.
    if (!tenant && businessId === coreMemberId) return;
    if (!tenant) throw new NotFoundException('کسب‌وکار در رجیستری هسته پیدا نشد.');
    if (String(tenant.ownerMemberId) !== coreMemberId) {
      throw new ForbiddenException('حساب تولیدکننده، مالک این کسب‌وکار نیست.');
    }
    if (tenant.status !== 'active') {
      throw new ForbiddenException('کسب‌وکار برای انتشار در بازارگاه فعال نیست.');
    }
  }

  async listActive(afterId?: string, limit = 100) {
    if (afterId && !isObjectIdOrHexString(afterId)) {
      throw new BadRequestException('شناسه صفحه‌بندی معتبر نیست.');
    }
    const safeLimit = Math.min(500, Math.max(1, Math.trunc(limit) || 100));
    const filter = {
      status: 'active',
      ...(afterId ? { _id: { $gt: new Types.ObjectId(afterId) } } : {}),
    };
    const rows = await this.tenants.find(filter)
      .select('code databaseName clusterId ownerMemberId name phone email schemaVersion')
      .sort({ _id: 1 })
      .limit(safeLimit)
      .lean()
      .exec();
    const items = rows.map(tenant => ({
      tenantId: String(tenant._id),
      businessId: String(tenant._id),
      businessCode: tenant.code,
      clusterId: tenant.clusterId,
      databaseName: tenant.databaseName,
      schemaVersion: tenant.schemaVersion ?? 1,
      business: {
        coreMemberId: String(tenant.ownerMemberId),
        name: tenant.name,
        phone: tenant.phone,
        email: tenant.email,
        code: tenant.code,
      },
    }));
    return {
      items,
      nextCursor: rows.length === safeLimit ? String(rows[rows.length - 1]._id) : null,
    };
  }

  async resolve(input: { authorization?: string; businessId?: string; businessCode?: string; businessName?: string }) {
    const code = input.businessCode?.trim().toUpperCase();
    const selectors = [input.businessId, code, input.businessName].filter(Boolean);
    if (selectors.length > 1) throw new BadRequestException('فقط یکی از کد، شناسه یا نام کسب‌وکار را ارسال کنید.');
    if (code && !/^[A-Z]{3}$/.test(code)) throw new BadRequestException('کد کسب‌وکار باید دقیقاً سه حرف انگلیسی باشد.');

    let member: any;
    if (input.authorization) member = await this.marketplace.requireMember(input.authorization);

    let tenant: any = null;
    if (code) tenant = await this.tenants.findOne({ code }).exec();
    else if (input.businessId && isObjectIdOrHexString(input.businessId)) {
      tenant = await this.tenants.findById(input.businessId).exec();
    } else if (input.businessId) {
      throw new BadRequestException('شناسه کسب‌وکار معتبر نیست.');
    } else if (member) {
      const memberships = await this.memberships.find({ memberId: member._id, status: 'active' }).limit(2).exec();
      if (memberships.length > 1) throw new ConflictException('این حساب چند کسب‌وکار دارد؛ کد کسب‌وکار را وارد کنید.');
      if (memberships.length === 1) tenant = await this.tenants.findById(memberships[0].tenantId).exec();
    }

    if (!tenant) {
      if (!code && !input.businessCode) {
        return this.marketplace.resolveBusinessTenant(input.authorization, input.businessId, input.businessName);
      }
      throw new NotFoundException('کسب‌وکار با این کد پیدا نشد.');
    }

    if (!/^[A-Z]{3}$/.test(tenant.code) || tenant.databaseName !== 'dehaat_' + tenant.code || !tenant.clusterId) {
      throw new ServiceUnavailableException('مشخصات Tenant در رجیستری مرکزی معتبر نیست.');
    }
    if (member) {
      const membership = await this.memberships.findOne({
        memberId: member._id, tenantId: tenant._id, status: 'active',
      }).lean().exec();
      if (!membership) throw new ForbiddenException('این حساب عضو کسب‌وکار انتخاب‌شده نیست.');
    }
    if (tenant.status !== 'active') throw new ForbiddenException('کسب‌وکار هنوز آماده ورود نیست یا دسترسی آن غیرفعال شده است.');

    return {
      tenantId: String(tenant._id),
      businessId: String(tenant._id),
      businessCode: tenant.code,
      clusterId: tenant.clusterId,
      databaseName: tenant.databaseName,
      schemaVersion: tenant.schemaVersion ?? 1,
      business: {
        coreMemberId: String(tenant.ownerMemberId),
        name: tenant.name,
        phone: tenant.phone,
        email: tenant.email,
        code: tenant.code,
      },
    };
  }
}
