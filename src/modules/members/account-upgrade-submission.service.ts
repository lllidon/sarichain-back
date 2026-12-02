import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types, isObjectIdOrHexString } from 'mongoose';
import { AccountUpgradeBaseService } from './account-upgrade.base';
import { AccountUpgradeSubmitDto, RequestProducerCategoriesDto } from './dto/account-upgrade.dto';
import { documentKinds, MAX_ACCOUNT_DOCUMENT_BYTES, requestKinds } from './account-upgrades.constants';

@Injectable()
export class AccountUpgradeSubmissionService extends AccountUpgradeBaseService {
  constructor(@InjectConnection() connection: Connection) { super(connection); }

  async submit(
    member: any,
    body: AccountUpgradeSubmitDto,
    files: Record<string, Array<{ originalname: string; mimetype: string; buffer: Buffer }>>,
  ) {
    const kind = body.kind;
    if (typeof kind !== 'string' || !requestKinds.includes(kind as typeof requestKinds[number])) {
      throw new BadRequestException('نوع درخواست ارتقا معتبر نیست.');
    }
    const required = kind === 'transport' ? ['nationalId', 'driverLicense', 'vehicleCard'] : ['nationalId', 'productionProof'];
    const documents: Array<{ type: string; fileName: string; mimeType: string; data: string }> = [];
    for (const type of documentKinds) {
      const file = files?.[type]?.[0];
      if (required.includes(type) && !file) throw new BadRequestException('تمام مدارک الزامی را بارگذاری کنید.');
      if (!file) continue;
      if (!['image/jpeg', 'image/png', 'image/webp', 'application/pdf'].includes(file.mimetype) ||
        !file.buffer || file.buffer.length > MAX_ACCOUNT_DOCUMENT_BYTES || !this.validDocument(file)) throw new BadRequestException('نوع یا حجم یکی از مدارک معتبر نیست.');
      documents.push({ type, fileName: file.originalname.slice(0, 120), mimeType: file.mimetype, ...this.encryptDocument(file.buffer) });
    }
    let vehicle: Record<string, unknown> | undefined;
    let producerType: string | undefined;
    let requestedCategoryIds: string[] = [];
    let requestedCategoryLabels: string[] = [];
    if (kind === 'transport') {
      try { vehicle = typeof body.vehicle === 'string' ? JSON.parse(body.vehicle) : undefined; } catch { vehicle = undefined; }
      const validTypes = ['motorcycle', 'car', 'pickup', 'van', 'truckette', 'truck'];
      if (!vehicle || typeof vehicle.type !== 'string' || !validTypes.includes(vehicle.type) ||
        typeof vehicle.model !== 'string' || vehicle.model.trim().length < 2 || vehicle.model.length > 100 ||
        !Number.isInteger(vehicle.year) || Number(vehicle.year) < 1300 || Number(vehicle.year) > 1500 ||
        !Number.isInteger(vehicle.capacityKg) || Number(vehicle.capacityKg) < 1 || Number(vehicle.capacityKg) > 100000 ||
        (vehicle.capacityM3 !== undefined && (!Number.isFinite(Number(vehicle.capacityM3)) || Number(vehicle.capacityM3) <= 0)) ||
        typeof vehicle.plate !== 'string' || vehicle.plate.trim().length < 3 || vehicle.plate.length > 40 ||
        typeof vehicle.license !== 'string' || vehicle.license.trim().length < 3 || vehicle.license.length > 80) {
        throw new BadRequestException('مشخصات وسیله نقلیه را کامل و صحیح وارد کنید.');
      }
      vehicle = { ...vehicle, model: vehicle.model.trim(), plate: vehicle.plate.trim(), license: vehicle.license.trim() };
    } else {
      producerType = typeof body.producerType === 'string' ? body.producerType : '';
      if (!['orchard', 'farm', 'dairy', 'greenhouse', 'other'].includes(producerType)) {
        throw new BadRequestException('نوع فعالیت تولیدی را انتخاب کنید.');
      }
      try {
        const raw = typeof body.requestedCategoryIds === 'string' ? JSON.parse(body.requestedCategoryIds) : [];
        if (Array.isArray(raw)) requestedCategoryIds = [...new Set(raw.filter((id): id is string => typeof id === 'string'))];
      } catch { requestedCategoryIds = []; }
      if (!requestedCategoryIds.length || requestedCategoryIds.length > 100 || requestedCategoryIds.some(id => !isObjectIdOrHexString(id))) {
        throw new BadRequestException('حداقل یک دسته‌بندی محصول معتبر انتخاب کنید.');
      }
      const categoryRows = await this.connection.db!.collection('categories').find(
        { _id: { $in: requestedCategoryIds.map(id => new Types.ObjectId(id)) }, level: { $in: [2, 3] }, isActive: { $ne: false } }, { projection: { name: 1 } },
      ).toArray();
      if (categoryRows.length !== requestedCategoryIds.length) throw new BadRequestException('یکی از دسته‌بندی‌های انتخاب‌شده معتبر نیست.');
      requestedCategoryLabels = categoryRows.map(row => String(row.name || ''));
    }

    await this.requests.createIndex({ memberId: 1, kind: 1 }, {
      unique: true, partialFilterExpression: { status: 'pending' }, name: 'uniq_pending_member_upgrade_kind',
    });
    if (await this.requests.findOne({ memberId: member._id, kind, status: 'pending' })) {
      throw new BadRequestException('برای این نوع ارتقا، درخواست در حال بررسی دارید.');
    }
    const now = new Date();
    const record = {
      memberId: member._id, kind, status: 'pending', documents,
      ...(kind === 'producer' && { producerType, requestedCategoryIds, requestedCategoryLabels }),
      ...(kind === 'transport' && { vehicle }),
      memberSnapshot: { fullName: member.fullName, phone: member.phone, organization: member.organization },
      createdAt: now, updatedAt: now,
    };
    try {
      const result = await this.requests.insertOne(record);
      return { id: result.insertedId, status: 'pending' };
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 11000) {
        throw new BadRequestException('برای این نوع ارتقا، درخواست در حال بررسی دارید.');
      }
      throw error;
    }
  }

  async requestProducerCategories(member: any, body: RequestProducerCategoriesDto) {
    if (!member.producerType || member.sellerReview?.status !== 'approved') {
      throw new BadRequestException('این امکان فقط برای حساب تولیدکننده تأییدشده فعال است.');
    }
    const raw = body.requestedCategoryIds;
    const requestedCategoryIds = Array.isArray(raw)
      ? [...new Set(raw.filter((id): id is string => typeof id === 'string'))]
      : [];
    if (!requestedCategoryIds.length || requestedCategoryIds.length > 100 ||
      requestedCategoryIds.some(id => !isObjectIdOrHexString(id))) {
      throw new BadRequestException('حداقل یک دسته‌بندی معتبر انتخاب کنید.');
    }
    const categoryRows = await this.connection.db!.collection('categories').find(
      { _id: { $in: requestedCategoryIds.map(id => new Types.ObjectId(id)) }, level: { $in: [2, 3] }, isActive: { $ne: false } },
      { projection: { name: 1 } },
    ).toArray();
    if (categoryRows.length !== requestedCategoryIds.length) {
      throw new BadRequestException('یکی از دسته‌بندی‌های انتخاب‌شده معتبر نیست.');
    }
    const currentCategoryIds = (member.allowedProductCategoryIds || []).map((id: Types.ObjectId | string) => String(id));
    if (currentCategoryIds.length === requestedCategoryIds.length &&
      currentCategoryIds.every((id: string) => requestedCategoryIds.includes(id))) {
      throw new BadRequestException('دسته‌بندی‌های انتخاب‌شده با مجوز فعلی تفاوتی ندارند.');
    }
    const currentRows = currentCategoryIds.length
      ? await this.connection.db!.collection('categories').find(
        { _id: { $in: currentCategoryIds.map((id: string) => new Types.ObjectId(id)) } },
        { projection: { name: 1 } },
      ).toArray()
      : [];
    await this.requests.createIndex({ memberId: 1, kind: 1 }, {
      unique: true, partialFilterExpression: { status: 'pending' },
      name: 'uniq_pending_member_upgrade_kind',
    });
    const now = new Date();
    try {
      const result = await this.requests.insertOne({
        memberId: member._id, kind: 'producer_categories', status: 'pending', documents: [],
        currentCategoryIds,
        currentCategoryLabels: currentCategoryIds.map((id: string) =>
          String(currentRows.find(row => String(row._id) === id)?.name || '')),
        requestedCategoryIds,
        requestedCategoryLabels: requestedCategoryIds.map((id: string) =>
          String(categoryRows.find(row => String(row._id) === id)?.name || '')),
        memberSnapshot: { fullName: member.fullName, phone: member.phone, organization: member.organization },
        createdAt: now, updatedAt: now,
      });
      return { id: result.insertedId, status: 'pending' };
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 11000) {
        throw new BadRequestException('درخواست تغییر دسته‌بندی شما در انتظار بررسی است.');
      }
      throw error;
    }
  }
}
