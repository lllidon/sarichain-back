import { BadRequestException, ConflictException, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, Error as MongoError, HydratedDocument, isObjectIdOrHexString, Model } from 'mongoose';
import { verifyPassword } from '../auth/password';
import { LocationsService } from '../locations/locations.service';
import { MarketplaceLoginDto, MarketplaceProfileDto } from './marketplace.dto';
import { MarketplaceMember } from './member.schemas';
import { needsSpecialistReview } from './member-types';
import { randomUUID } from 'node:crypto';

@Injectable()
export class MarketplaceAccounts {
  constructor(
    @InjectModel(MarketplaceMember.name) private readonly members: Model<MarketplaceMember>,
    private readonly jwt: JwtService,
    private readonly locations: LocationsService,
    @InjectConnection() private readonly connection: Connection,
  ) {}

  private async writeLoginAudit(eventName: string, actorId?: string) {
    const now = new Date();
    try {
      await this.connection.db!.collection('audit_logs').insertOne({
        eventId: randomUUID(), eventName, actorType: 'marketplace_member',
        ...(actorId && { actorId }), occurredAt: now, createdAt: now,
        ...(!actorId && { metadata: { reason: 'invalid_credentials' } }),
      });
    } catch { /* Authentication must remain available if audit storage is temporarily unavailable. */ }
  }

  async login({ phone, password }: MarketplaceLoginDto) {
    const demoLogin = process.env.SEED_MARKETPLACE_DEMO === 'true' && process.env.NODE_ENV !== 'production' &&
      ['+989214234099', '+989112244099'].includes(phone);
    if (password.length < 8 && !demoLogin) {
      await this.writeLoginAudit('login_failed');
      throw new UnauthorizedException();
    }
    const member = await this.members.findOne({ phone }).select('+passwordHash').exec();
    if (!member || !await verifyPassword(password, member.passwordHash)) {
      await this.writeLoginAudit('login_failed');
      throw new UnauthorizedException();
    }
    if (member.isActive === false) {
      await this.writeLoginAudit('login_denied', member._id.toString());
      throw new ForbiddenException('دسترسی ورود برای این حساب مجاز نیست.');
    }
    await this.writeLoginAudit('login_succeeded', member._id.toString());
    const accessToken = await this.jwt.signAsync({ sub: member.id, scope: 'marketplace' }, { expiresIn: 3600 });
    return { accessToken, expiresIn: 3600 };
  }

  async requireMember(authorization?: string) {
    const token = /^Bearer ([^\s]+)$/i.exec(authorization ?? '')?.[1];
    if (!token) throw new UnauthorizedException();
    let id: string;
    try {
      const claims = await this.jwt.verifyAsync<{ sub?: unknown; scope?: unknown }>(token, { algorithms: ['HS256'] });
      if (claims.scope !== 'marketplace' || typeof claims.sub !== 'string' || !isObjectIdOrHexString(claims.sub)) throw new Error();
      id = claims.sub;
    } catch {
      throw new UnauthorizedException();
    }
    const member = await this.members.findOne({ _id: id, isActive: { $ne: false } }).exec();
    if (!member) throw new UnauthorizedException();
    return member;
  }

  private view(member: MarketplaceMember) {
    return {
      fullName: member.fullName, phone: member.phone, email: member.email, organization: member.organization,
      address: member.address, province: member.province, city: member.city,
      deliveryAddresses: member.deliveryAddresses ?? [],
      karshaBalance: Number(member.karshaBalance ?? 0),
      onboardingKarshaAwarded: Boolean(member.onboardingKarshaAwardedAt),
      provinceCode: member.provinceCode, cityCode: member.cityCode, customerType: member.customerType,
      producerType: member.producerType, productionActivity: member.productionActivity,
      allowedProductCategoryIds: member.allowedProductCategoryIds ?? [],
      serviceTypes: member.serviceTypes, serviceArea: member.serviceArea,
      serviceCredential: member.serviceCredential, vehicle: member.vehicle,
      sellerStatus: member.sellerReview?.status,
      driverStatus: member.driverReview?.status,
      specialistStatus: member.specialistReview?.status,
      capabilities: {
        buy: true,
        sell: Boolean(member.producerType && member.sellerReview?.status === 'approved'),
        drive: Boolean(member.serviceTypes?.includes('driver') && member.vehicle && member.driverReview?.status === 'approved'),
        services: (member.serviceTypes ?? []).filter(type => type !== 'driver' &&
          (!needsSpecialistReview([type]) || member.specialistReview?.status === 'approved')),
      },
    };
  }

  async resolveBusinessTenant(authorization?: string, businessId?: string, businessName?: string) {
    let member: HydratedDocument<MarketplaceMember> | null;
    if (authorization) {
      if (businessName) throw new BadRequestException('برای احراز هویت با حساب دهات، نام کسب‌وکار ارسال نکنید.');
      member = await this.requireMember(authorization);
      if (businessId && member._id.toString() !== businessId) {
        throw new ForbiddenException('توکن متعلق به این کسب‌وکار نیست.');
      }
    } else {
      if (Boolean(businessId) === Boolean(businessName)) {
        throw new BadRequestException('دقیقاً یکی از شناسه یا نام کسب‌وکار را وارد کنید.');
      }

      if (businessId) {
        if (!isObjectIdOrHexString(businessId)) {
          throw new BadRequestException('شناسه کسب‌وکار معتبر نیست.');
        }
        member = await this.members.findOne({ _id: businessId, isActive: { $ne: false } }).exec();
      } else {
        const name = businessName?.trim() ?? '';
        if (name.length < 2 || name.length > 160) {
          throw new BadRequestException('نام کسب‌وکار معتبر نیست.');
        }
        const matches = await this.members.find({
          isActive: { $ne: false },
          producerType: { $exists: true, $nin: [null, ''] },
          'sellerReview.status': 'approved',
          $or: [{ organization: name }, { fullName: name }],
        }).collation({ locale: 'en', strength: 2 }).limit(2).exec();
        if (matches.length > 1) {
          throw new ConflictException('نام کسب‌وکار یکتا نیست؛ از شناسه ۲۴ کاراکتری استفاده کنید.');
        }
        member = matches[0] ?? null;
      }
    }

    if (!member || !member.producerType || member.sellerReview?.status !== 'approved') {
      throw new ForbiddenException('کسب‌وکار تأییدشده‌ای با این مشخصات پیدا نشد یا دسترسی آن فعال نیست.');
    }

    const id = member._id.toString();
    return {
      tenantId: id,
      businessId: id,
      clusterId: process.env.BUSINESS_TENANT_CLUSTER_ID || 'default',
      databaseName: 'business_' + id,
      business: {
        coreMemberId: id,
        name: member.organization || member.fullName || 'کسب‌وکار دهات',
        phone: member.phone,
        email: member.email,
      },
    };
  }

  async profile(authorization?: string) {
    return this.view(await this.requireMember(authorization));
  }

  async update(authorization: string | undefined, input: MarketplaceProfileDto) {
    const member = await this.requireMember(authorization);
    if (Object.values(input).some(value => value === null)) throw new BadRequestException('مقدار خالی نامعتبر است.');
    for (const address of input.deliveryAddresses ?? []) {
      if ((address.latitude == null) !== (address.longitude == null)) {
        throw new BadRequestException('برای هر نشانی، عرض و طول جغرافیایی باید با هم ثبت شوند.');
      }
    }
    const producerType = member.producerType;
    const changed = Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined));
    delete changed.producerType;
    delete changed.serviceTypes;
    delete changed.vehicle;
    delete changed.serviceCredential;
    delete changed.productionActivity;
    delete changed.serviceArea;
    member.set({ ...changed, ...await this.locations.memberPlacement(input, member), producerType });
    // Role and service capabilities can only be granted by an approved account-upgrade request.

    try {
      return this.view(await member.save());
    } catch (error) {
      if (error instanceof MongoError.VersionError) throw new ConflictException('پروفایل تغییر کرده است. دوباره بارگذاری کنید.');
      throw error;
    }
  }
}
