import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types, isObjectIdOrHexString } from 'mongoose';
import { TransportZoneTariffsDto, TransportZoneTariffRecord, defaultTransportZoneTariffs, zoneDefinitions, speedDefinitions, findEligibleTransportCarriers, quoteTransportOrder } from '../members/transport-orders';
import { CatalogQueryDto } from '../catalog/catalog-query.dto';
import { TransportOrderReviewDto } from './dto/organization.dto';

@Injectable()
export class OrganizationTransportService {
  constructor(@InjectConnection() private readonly connection: Connection) {}

  async listTransportOrders({ page, limit, search }: CatalogQueryDto) {
    const escaped = [...(search ?? '').trim()].map(char => '.^$*+?()[]{}|\\'.includes(char) ? '\\' + char : char).join('');
    const filter = escaped ? { $or: [{ goodsType: new RegExp(escaped, 'i') }, { 'customer.fullName': new RegExp(escaped, 'i') }, { 'customer.phone': new RegExp(escaped, 'i') }] } : {};
    const orders = this.connection.db!.collection('transport_orders');
    const [items, total] = await Promise.all([
      orders.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).toArray(),
      orders.countDocuments(filter),
    ]);
    const zoneTariffs = await this.readZoneTariffs();
    const enriched = await Promise.all(items.map(async order => ({
      ...order,
      ...(order.status === 'pending_review' || order.status === 'approved' ? {
        quote: await quoteTransportOrder(order.stops, order.weightKg, order.volumeM3, order.urgency, zoneTariffs),
        candidates: await findEligibleTransportCarriers(this.connection.db!, order.weightKg, order.volumeM3, order.stops, zoneTariffs.densityKgPerM3),
      } : { candidates: [] }),
    })));
    return { items: enriched, total, page, limit };
  }

  async reviewTransportOrder(id: string, input: TransportOrderReviewDto) {
    if (!isObjectIdOrHexString(id)) throw new BadRequestException('شناسه سفارش معتبر نیست.');
    const orders = this.connection.db!.collection('transport_orders');
    const order = await orders.findOne({ _id: new Types.ObjectId(id) });
    if (!order) throw new NotFoundException('سفارش حمل پیدا نشد.');
    if (order.status !== 'pending_review' && order.status !== 'approved') throw new ConflictException('وضعیت این سفارش قابل بررسی مجدد نیست.');
    if (input.status === 'rejected') {
      const rejected = await orders.updateOne({ _id: order._id, status: { $in: ['pending_review', 'approved'] } }, { $set: { status: 'rejected', reviewedAt: new Date(), updatedAt: new Date() }, $unset: { matchedCarrierIds: '', specialCarrierIds: '' } });
      if (!rejected.matchedCount) throw new ConflictException('وضعیت سفارش هم‌زمان تغییر کرده است. دوباره بارگذاری کنید.');
      return { id, status: 'rejected' };
    }
    const zoneTariffs = await this.readZoneTariffs();
    const candidates = await findEligibleTransportCarriers(this.connection.db!, order.weightKg, order.volumeM3, order.stops, zoneTariffs.densityKgPerM3);
    if (!candidates.length) throw new BadRequestException('برای این سفارش همکار راننده واجد شرایط پیدا نشد.');
    const eligible = new Set(candidates.map(candidate => candidate.memberId));
    const special = (input.specialCarrierIds ?? []).map(value => value.toLowerCase());
    if (special.some(value => !eligible.has(value))) throw new BadRequestException('راننده ویژه باید از میان همکاران واجد شرایط انتخاب شود.');
    const matchedCarrierIds = candidates.map(candidate => new Types.ObjectId(candidate.memberId));
    const specialCarrierIds = special.map(value => new Types.ObjectId(value));
    const quote = await quoteTransportOrder(order.stops, order.weightKg, order.volumeM3, order.urgency, zoneTariffs);
    if (quote.routingPending) throw new BadRequestException('مسافت جاده‌ای در دسترس نیست؛ تا اتصال سرویس مسیریابی، تأیید و انتشار سفارش ممکن نیست.');
    const approved = await orders.updateOne({ _id: order._id, status: { $in: ['pending_review', 'approved'] } }, { $set: { status: 'approved', matchedCarrierIds, specialCarrierIds, quote, reviewedAt: new Date(), updatedAt: new Date() } });
    if (!approved.matchedCount) throw new ConflictException('وضعیت سفارش هم‌زمان تغییر کرده است. دوباره بارگذاری کنید.');
    return { id, status: 'approved', matchedCount: matchedCarrierIds.length, specialCount: specialCarrierIds.length };
  }

  private async readZoneTariffs(): Promise<TransportZoneTariffRecord> {
    const collection = this.connection.db!.collection<TransportZoneTariffRecord>('transport_zone_tariffs');
    await collection.updateOne({ _id: 'default' }, { $setOnInsert: defaultTransportZoneTariffs }, { upsert: true });
    const stored = await collection.findOne({ _id: 'default' });
    // Merge defaults so records created by the former 24-row tariff editor remain readable.
    return { ...defaultTransportZoneTariffs, ...(stored ?? {}) };
  }

  async getTransportZoneTariffs() {
    const stored = await this.readZoneTariffs();
    return { ...stored, zones: zoneDefinitions, speeds: speedDefinitions };
  }

  async saveTransportZoneTariffs(input: TransportZoneTariffsDto) {
    const now = new Date();
    const collection = this.connection.db!.collection<TransportZoneTariffRecord>('transport_zone_tariffs');
    const current = await collection.findOne({ _id: 'default' });
    const currentSettings: Partial<TransportZoneTariffRecord> = current ? { ...current } : {};
    delete currentSettings.createdAt;
    delete currentSettings.updatedAt;
    const supplied = Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<TransportZoneTariffRecord>;
    const record: TransportZoneTariffRecord = {
      ...defaultTransportZoneTariffs, ...currentSettings, ...supplied, _id: 'default', updatedAt: now,
    };
    const { _id: recordId, createdAt, ...settings } = record;
    await collection.updateOne({ _id: 'default' }, { $set: settings, $setOnInsert: { createdAt: now } }, { upsert: true });
    return this.getTransportZoneTariffs();
  }

  async listTransportVehicles({ page, limit, search }: CatalogQueryDto) {
    const escaped = [...(search ?? '').trim()].map(char => '.^$*+?()[]{}|\\'.includes(char) ? '\\' + char : char).join('');
    const pipeline: Record<string, unknown>[] = [
      { $lookup: { from: 'members', localField: 'memberId', foreignField: '_id', as: 'member' } },
      { $unwind: { path: '$member', preserveNullAndEmptyArrays: true } },
    ];
    if (escaped) {
      const pattern = new RegExp(escaped, 'i');
      pipeline.push({ $match: { $or: [
        { model: pattern }, { plate: pattern }, { license: pattern },
        { 'member.fullName': pattern }, { 'member.phone': pattern }, { 'member.organization': pattern },
      ] } });
    }
    pipeline.push({ $facet: {
      items: [
        { $sort: { updatedAt: -1, _id: -1 } },
        { $skip: (page - 1) * limit },
        { $limit: limit },
        { $project: {
          type: 1, className: 1, model: 1, year: 1, capacityKg: 1, plate: 1,
          license: 1, licenseClass: 1, bodyType: 1, insuranceExpiry: 1,
          technicalInspectionExpiry: 1, description: 1, createdAt: 1, updatedAt: 1, memberId: 1,
          member: { _id: '$member._id', fullName: '$member.fullName', phone: '$member.phone',
            organization: '$member.organization', city: '$member.city', serviceTypes: '$member.serviceTypes',
            isActive: '$member.isActive' },
        } },
      ],
      total: [{ $count: 'value' }],
    } });
    const [result] = await this.connection.db!.collection('member_vehicles').aggregate(pipeline).toArray();
    return { items: result?.items ?? [], total: result?.total?.[0]?.value ?? 0, page, limit };
  }
}
