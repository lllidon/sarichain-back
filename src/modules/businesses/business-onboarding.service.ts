import { BadRequestException, ConflictException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { randomInt } from 'node:crypto';
import { isObjectIdOrHexString, Model } from 'mongoose';
import { ConfigService } from '@nestjs/config';
import { MarketplaceAccounts } from '../members/marketplace-account.service';
import { BusinessApplication, BusinessApplicationStatus, BusinessMembership, BusinessTenant } from './business.schemas';
import { SubmitBusinessApplicationDto, ReviewBusinessApplicationDto } from './business.dto';
import { BusinessProvisioningService } from './business-provisioning.service';

const pendingStatuses = ['submitted', 'under_review', 'needs_information', 'provisioning', 'provisioning_failed'] as const;

@Injectable()
export class BusinessOnboardingService {
  constructor(
    @InjectModel(BusinessApplication.name) private readonly applications: Model<BusinessApplication>,
    @InjectModel(BusinessTenant.name) private readonly tenants: Model<BusinessTenant>,
    @InjectModel(BusinessMembership.name) private readonly memberships: Model<BusinessMembership>,
    private readonly marketplace: MarketplaceAccounts,
    private readonly provisioning: BusinessProvisioningService,
    private readonly config: ConfigService,
  ) {}

  async submit(authorization: string | undefined, input: SubmitBusinessApplicationDto) {
    const member = await this.marketplace.requireMember(authorization);
    const existing = await this.applications.exists({
      applicantMemberId: member._id,
      status: { $in: [...pendingStatuses] },
    });
    if (existing) throw new ConflictException('برای این حساب درخواست کسب‌وکار در حال بررسی وجود دارد.');
    const data = Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined));
    const application = await this.applications.create({
      ...data,
      ...(input.establishedAt ? { establishedAt: new Date(input.establishedAt) } : {}),
      applicantMemberId: member._id,
      contactPhone: input.contactPhone || member.phone,
      email: input.email || member.email,
      status: 'submitted',
      submittedAt: new Date(),
    });
    return this.view(application);
  }

  async updateOwn(authorization: string | undefined, id: string, input: SubmitBusinessApplicationDto) {
    if (!isObjectIdOrHexString(id)) throw new BadRequestException('شناسه درخواست معتبر نیست.');
    const member = await this.marketplace.requireMember(authorization);
    const application = await this.applications.findOne({
      _id: id, applicantMemberId: member._id, status: 'needs_information',
    }).exec();
    if (!application) throw new NotFoundException('درخواست قابل اصلاح پیدا نشد یا دیگر نیازمند اطلاعات تکمیلی نیست.');
    const data = Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined));
    if (input.establishedAt) data.establishedAt = new Date(input.establishedAt);
    application.set(data);
    application.status = 'submitted';
    application.submittedAt = new Date();
    application.reviewNote = undefined;
    application.reviewedBy = undefined;
    application.reviewedAt = undefined;
    await application.save();
    return this.view(application);
  }

  async own(authorization?: string) {
    const member = await this.marketplace.requireMember(authorization);
    const items = await this.applications.find({ applicantMemberId: member._id }).sort({ createdAt: -1 }).limit(20).lean().exec();
    return { items: items.map(item => this.view(item)) };
  }

  async list(status?: string, page = 1, limit = 25) {
    const validStatuses: readonly BusinessApplicationStatus[] = [
      'submitted', 'under_review', 'needs_information', 'rejected', 'provisioning', 'provisioning_failed', 'active',
    ];
    const filter: any = status && validStatuses.includes(status as BusinessApplicationStatus)
      ? { status: status as BusinessApplicationStatus } : {};
    const safePage = Math.max(1, Math.min(10_000, page));
    const safeLimit = Math.max(1, Math.min(100, limit));
    const [items, total] = await Promise.all([
      this.applications.find(filter).sort({ createdAt: -1 }).skip((safePage - 1) * safeLimit).limit(safeLimit).lean().exec(),
      this.applications.countDocuments(filter),
    ]);
    return { items: items.map(item => this.view(item)), total, page: safePage, limit: safeLimit };
  }

  async review(id: string, reviewerId: string, input: ReviewBusinessApplicationDto) {
    if (!isObjectIdOrHexString(id)) throw new BadRequestException('شناسه درخواست معتبر نیست.');
    const application = await this.applications.findById(id).exec();
    if (!application) throw new NotFoundException('درخواست کسب‌وکار پیدا نشد.');
    if (application.status === 'active') throw new ConflictException('این درخواست قبلاً فعال شده است.');
    if (application.tenantId && input.decision !== 'approved') {
      throw new ConflictException('پس از تخصیص کد و شروع ایجاد دیتابیس، فقط امکان تکمیل یا تلاش مجدد provisioning وجود دارد.');
    }

    application.reviewedBy = reviewerId as any;
    application.reviewedAt = new Date();
    application.reviewNote = input.reviewNote?.trim();
    if (input.decision === 'needs_information') {
      application.status = 'needs_information';
      await application.save();
      return this.view(application);
    }
    if (input.decision === 'rejected') {
      application.status = 'rejected';
      await application.save();
      return this.view(application);
    }

    let tenant: BusinessTenant;
    if (application.tenantId) {
      const existing = await this.tenants.findById(application.tenantId).exec();
      if (!existing) throw new ConflictException('رکورد کسب‌وکار درخواست پیدا نشد.');
      tenant = existing;
    } else {
      tenant = await this.createTenant(application);
      application.tenantId = tenant._id;
      application.tenantCode = tenant.code;
      application.approvedAt = new Date();
    }
    application.status = 'provisioning';
    application.provisioningError = undefined;
    await application.save();
    await this.tryProvision(application, tenant);
    return this.view(await this.applications.findById(application._id).lean().exec());
  }

  async retryProvision(id: string) {
    if (!isObjectIdOrHexString(id)) throw new BadRequestException('شناسه درخواست معتبر نیست.');
    const application = await this.applications.findById(id).exec();
    if (!application?.tenantId) throw new NotFoundException('کسب‌وکار تأییدشده‌ای برای این درخواست وجود ندارد.');
    if (application.status === 'active') return this.view(application);
    if (!['provisioning', 'provisioning_failed'].includes(application.status)) {
      throw new ConflictException('این درخواست در وضعیت قابل تلاش مجدد برای ایجاد دیتابیس نیست.');
    }
    const tenant = await this.tenants.findById(application.tenantId).exec();
    if (!tenant) throw new NotFoundException('رکورد کسب‌وکار پیدا نشد.');
    application.status = 'provisioning';
    application.provisioningError = undefined;
    await application.save();
    await this.tryProvision(application, tenant);
    return this.view(await this.applications.findById(application._id).lean().exec());
  }

  private async createTenant(application: BusinessApplication): Promise<BusinessTenant> {
    await Promise.all([
      this.tenants.collection.createIndex({ code: 1 }, { unique: true }),
      this.tenants.collection.createIndex({ databaseName: 1 }, { unique: true }),
      this.memberships.collection.createIndex({ memberId: 1, tenantId: 1 }, { unique: true }),
    ]);

    const ownerMemberId = application.applicantMemberId;
    const name = application.tradeName || application.legalName;
    const clusterId = this.config.get<string>('BUSINESS_TENANT_CLUSTER_ID', 'default');
    for (let attempt = 0; attempt < 12; attempt++) {
      const code = Array.from({ length: 3 }, () => String.fromCharCode(65 + randomInt(0, 26))).join('');
      let tenant: BusinessTenant;
      try {
        tenant = await this.tenants.create({
          code, databaseName: 'dehaat_' + code, clusterId, ownerMemberId,
          applicationId: application._id, status: 'provisioning', name,
          phone: application.contactPhone, email: application.email, schemaVersion: 1,
        });
      } catch (error) {
        const duplicate = typeof error === 'object' && error !== null && 'code' in error && error.code === 11000;
        if (duplicate && attempt < 11) continue;
        throw error;
      }

      try {
        await this.memberships.updateOne(
          { memberId: ownerMemberId, tenantId: tenant._id },
          { $set: { role: 'owner', status: 'active' }, $setOnInsert: { memberId: ownerMemberId, tenantId: tenant._id } },
          { upsert: true },
        );
      } catch (error) {
        await tenant.deleteOne().catch(() => undefined);
        throw error;
      }
      return tenant;
    }
    throw new ConflictException('تخصیص کد یکتای کسب‌وکار انجام نشد.');
  }

  private async tryProvision(application: BusinessApplication, tenant: BusinessTenant) {
    try {
      await this.provisioning.provision(tenant);
      tenant.status = 'active';
      tenant.provisionedAt = new Date();
      tenant.provisioningError = undefined;
      await tenant.save();
      application.status = 'active';
      application.provisionedAt = new Date();
      application.provisioningError = undefined;
      await application.save();
    } catch (error) {
      tenant.status = 'provisioning_failed';
      tenant.provisioningError = 'Provisioning failed; retry is available.';
      await tenant.save();
      application.status = 'provisioning_failed';
      application.provisioningError = error instanceof ServiceUnavailableException
        ? error.message.slice(0, 500) : 'Provisioning failed; retry is available.';
      await application.save();
    }
  }

  private view(item: any) {
    if (!item) return item;
    return {
      id: String(item._id),
      applicantMemberId: String(item.applicantMemberId),
      companyType: item.companyType,
      legalName: item.legalName,
      tradeName: item.tradeName,
      nationalId: item.nationalId,
      registrationNumber: item.registrationNumber,
      economicCode: item.economicCode,
      establishedAt: item.establishedAt,
      managerName: item.managerName,
      managerNationalId: item.managerNationalId,
      managerPosition: item.managerPosition,
      contactPhone: item.contactPhone,
      email: item.email,
      province: item.province,
      city: item.city,
      address: item.address,
      postalCode: item.postalCode,
      landline: item.landline,
      website: item.website,
      activityCategories: item.activityCategories ?? [],
      salesChannels: item.salesChannels ?? [],
      activityDescription: item.activityDescription,
      documents: (item.documents ?? []).map((document: any) => ({
        kind: document.kind, fileName: document.fileName, mimeType: document.mimeType, size: document.size,
      })),
      status: item.status,
      reviewNote: item.reviewNote,
      tenantId: item.tenantId ? String(item.tenantId) : undefined,
      tenantCode: item.tenantCode,
      databaseName: item.tenantCode ? 'dehaat_' + item.tenantCode : undefined,
      submittedAt: item.submittedAt,
      reviewedAt: item.reviewedAt,
      approvedAt: item.approvedAt,
      provisionedAt: item.provisionedAt,
      provisioningError: item.provisioningError,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    };
  }
}
