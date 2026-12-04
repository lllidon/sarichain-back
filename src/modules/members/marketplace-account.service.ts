import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, Error as MongoError, HydratedDocument, isObjectIdOrHexString, Model, Types } from 'mongoose';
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

  private async view(member: MarketplaceMember) {
    const activeRate = await this.connection.db!.collection<any>('financial_rate_versions').findOne(
      { status: 'active' }, { sort: { effectiveFrom: -1 } },
    ).catch(() => null);
    const rateTomanPerKarsha = Number(activeRate?.rateTomanPerKarsha) > 0 ? Number(activeRate.rateTomanPerKarsha) : null;
    const karshaBalance = Number(member.karshaBalance ?? 0);
    return {
      fullName: member.fullName, phone: member.phone, email: member.email, organization: member.organization,
      address: member.address, province: member.province, city: member.city,
      deliveryAddresses: member.deliveryAddresses ?? [],
      karshaBalance,
      currencyPreference: member.currencyPreference || 'KARSA',
      rateTomanPerKarsha,
      equivalentRial: rateTomanPerKarsha == null ? null : Math.ceil(karshaBalance * rateTomanPerKarsha * 10),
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

  private async currencyPreferenceSnapshot(memberId: Types.ObjectId) {
    const db = this.connection.db!;
    await db.collection<any>('members').updateOne({ _id: memberId, currencyChangeLock: true, currencyChangeLockAt: { $lt: new Date(Date.now() - 120_000) } },
      { $unset: { currencyChangeLock: '', currencyChangeLockAt: '' } });
    const member = await db.collection<any>('members').findOne({ _id: memberId });
    if (!member) throw new NotFoundException('مشتری پیدا نشد.');
    const [wallet, lotRows, activeRate] = await Promise.all([
      db.collection<any>('financial_wallets').findOne({ memberId }),
      db.collection<any>('karsha_wallet_lots').aggregate([
        { $match: { memberId, remainingAmount: { $gt: 0 } } },
        { $group: { _id: null, balance: { $sum: '$remainingAmount' } } },
      ]).toArray(),
      db.collection<any>('financial_rate_versions').findOne({ status: 'active' }, { sort: { effectiveFrom: -1 } }),
    ]);
    const balanceKarsa = Number(member.karshaBalance ?? 0);
    const reservedKarsa = Number(wallet?.reservedKarsa ?? 0);
    const activeLotBalanceKarsa = Number(lotRows[0]?.balance ?? 0);
    const rateTomanPerKarsha = Number(activeRate?.rateTomanPerKarsha) > 0 ? Number(activeRate.rateTomanPerKarsha) : null;
    return {
      currencyPreference: member.currencyPreference || 'KARSA', balanceKarsa, reservedKarsa, activeLotBalanceKarsa,
      canChange: balanceKarsa === 0 && reservedKarsa === 0 && activeLotBalanceKarsa === 0 && !member.currencyChangeLock,
      rateTomanPerKarsha, rateRialPerKarsha: rateTomanPerKarsha == null ? null : rateTomanPerKarsha * 10,
      equivalentRial: rateTomanPerKarsha == null ? null : Math.ceil(balanceKarsa * rateTomanPerKarsha * 10),
    };
  }

  async currencyPreference(authorization?: string) {
    const member = await this.requireMember(authorization);
    return this.currencyPreferenceSnapshot(member._id);
  }

  async changeCurrencyPreference(authorization: string | undefined, target: 'KARSA' | 'IRR') {
    if (!['KARSA', 'IRR'].includes(target)) throw new BadRequestException('واحد حساب معتبر نیست.');
    const member = await this.requireMember(authorization);
    const memberId = member._id;
    const db = this.connection.db!;
    const members = db.collection<any>('members');
    const current = member.currencyPreference || 'KARSA';
    await members.updateOne({ _id: memberId, currencyChangeLock: true, currencyChangeLockAt: { $lt: new Date(Date.now() - 120_000) } },
      { $unset: { currencyChangeLock: '', currencyChangeLockAt: '' } });
    if (current === target) return { ...(await this.currencyPreferenceSnapshot(memberId)), changed: false };
    const locked = await members.updateOne(
      { _id: memberId, currencyChangeLock: { $ne: true }, karshaBalance: { $in: [0, null] } },
      { $set: { currencyChangeLock: true, currencyChangeLockAt: new Date(), updatedAt: new Date() } },
    );
    if (!locked.modifiedCount) throw new ConflictException('برای تغییر واحد حساب، موجودی کیف پول باید صفر باشد و عملیات مالی هم‌زمانی در جریان نباشد.');
    try {
      const [wallet, lotRows, activeRate] = await Promise.all([
        db.collection<any>('financial_wallets').findOne({ memberId }),
        db.collection<any>('karsha_wallet_lots').aggregate([
          { $match: { memberId, remainingAmount: { $gt: 0 } } },
          { $group: { _id: null, balance: { $sum: '$remainingAmount' } } },
        ]).toArray(),
        db.collection<any>('financial_rate_versions').findOne({ status: 'active' }, { sort: { effectiveFrom: -1 } }),
      ]);
      const reservedKarsa = Number(wallet?.reservedKarsa ?? 0);
      const activeLotBalanceKarsa = Number(lotRows[0]?.balance ?? 0);
      if (reservedKarsa !== 0 || activeLotBalanceKarsa !== 0) throw new ConflictException('برای تغییر واحد حساب، موجودی رزروشده و سهمیه‌های فعال کارسا نیز باید صفر باشند.');
      const rateTomanPerKarsha = Number(activeRate?.rateTomanPerKarsha) > 0 ? Number(activeRate.rateTomanPerKarsha) : null;
      if (target === 'IRR' && rateTomanPerKarsha == null) throw new ConflictException('برای انتخاب نمایش ریالی، ابتدا باید نرخ معتبر کارسا منتشر شده باشد.');
      const now = new Date();
      const changed = await members.updateOne({ _id: memberId, currencyChangeLock: true, karshaBalance: { $in: [0, null] } }, {
        $set: { currencyPreference: target, currencyPreferenceUpdatedAt: now, updatedAt: now },
      });
      if (!changed.modifiedCount) throw new ConflictException('وضعیت کیف پول هم‌زمان تغییر کرده است؛ دوباره تلاش کنید.');
      const log = { _id: new Types.ObjectId(), memberId, fromCurrency: current, toCurrency: target, balanceKarsa: 0,
        reservedKarsa, activeLotBalanceKarsa, rateTomanPerKarsha, rateVersionId: activeRate?._id ?? null,
        actorId: memberId.toString(), source: 'self_service', createdAt: now };
      await db.collection<any>('member_currency_preference_logs').insertOne(log);
      await db.collection<any>('audit_logs').insertOne({ eventId: randomUUID(), eventName: 'currency_preference_changed',
        actorType: 'marketplace_member', actorId: memberId.toString(), occurredAt: now, createdAt: now,
        metadata: { fromCurrency: current, toCurrency: target, balanceKarsa: 0, reservedKarsa, activeLotBalanceKarsa, rateTomanPerKarsha, rateVersionId: activeRate?._id ?? null } }).catch(() => undefined);
      const unlocked = await members.updateOne({ _id: memberId, currencyChangeLock: true }, { $unset: { currencyChangeLock: '', currencyChangeLockAt: '' }, $set: { updatedAt: new Date() } });
      if (!unlocked.modifiedCount) throw new ConflictException('تغییر واحد حساب ثبت شد اما قفل کیف پول آزاد نشد؛ پشتیبانی باید وضعیت را بررسی کند.');
      return { ...(await this.currencyPreferenceSnapshot(memberId)), changed: true, changedAt: now };
    } catch (error) {
      await members.updateOne({ _id: memberId, currencyChangeLock: true }, { $set: { currencyPreference: current, updatedAt: new Date() }, $unset: { currencyChangeLock: '', currencyChangeLockAt: '' } }).catch(() => undefined);
      throw error;
    }
  }

  async listCurrencyPreferenceChanges() {
    const items = await this.connection.db!.collection<any>('member_currency_preference_logs').aggregate([
      { $sort: { createdAt: -1, _id: -1 } }, { $limit: 100 },
      { $lookup: { from: 'members', localField: 'memberId', foreignField: '_id', as: 'member' } },
      { $unwind: { path: '$member', preserveNullAndEmptyArrays: true } },
      { $project: { memberId: 1, fromCurrency: 1, toCurrency: 1, balanceKarsa: 1, reservedKarsa: 1, activeLotBalanceKarsa: 1,
        rateTomanPerKarsha: 1, rateVersionId: 1, actorId: 1, source: 1, createdAt: 1,
        'member.fullName': 1, 'member.phone': 1, 'member.organization': 1 } },
    ]).toArray();
    return { items };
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
      return await this.view(await member.save());
    } catch (error) {
      if (error instanceof MongoError.VersionError) throw new ConflictException('پروفایل تغییر کرده است. دوباره بارگذاری کنید.');
      throw error;
    }
  }
}
