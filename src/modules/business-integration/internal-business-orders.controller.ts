import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  Post,
  Query,
  UseGuards,
  OnModuleInit,
} from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { ApiExcludeController } from '@nestjs/swagger';
import { Connection, Types, isObjectIdOrHexString } from 'mongoose';
import { BusinessTenantRegistryService } from '../businesses/business-tenant-registry.service';
import { InventoryWorkflowService } from '../members/inventory-workflow.service';
import { InternalServiceGuard } from './internal-service.guard';

@ApiExcludeController()
@Controller('internal/business-orders')
@UseGuards(InternalServiceGuard)
export class InternalBusinessOrdersController implements OnModuleInit {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    private readonly businessTenants: BusinessTenantRegistryService,
    private readonly inventory: InventoryWorkflowService,
  ) {}

  private get db() {
    if (!this.connection.db) throw new Error('MongoDB is not connected.');
    return this.connection.db;
  }

  async onModuleInit() {
    const db = this.connection.db;
    if (!db) return;
    await db.collection('orderItems').createIndex(
      { sellerId: 1, offerId: 1, orderId: 1 },
      { name: 'idx_business_marketplace_offer_orders' },
    );
    await db.collection('orderItems').createIndex(
      { sellerId: 1, businessId: 1, orderId: 1 },
      { name: 'idx_business_marketplace_snapshot_orders', sparse: true },
    );
  }

  private async resolveBusiness(businessId: string) {
    if (!isObjectIdOrHexString(businessId)) throw new BadRequestException('شناسه کسب‌وکار معتبر نیست.');
    const descriptor = await this.businessTenants.resolve({ businessId });
    const coreMemberId = String(descriptor.business?.coreMemberId ?? '');
    if (!isObjectIdOrHexString(coreMemberId)) throw new ForbiddenException('حساب مالک کسب‌وکار در دهات معتبر نیست.');
    await this.businessTenants.assertTenantOwner(businessId, coreMemberId);
    return { descriptor, coreMemberId };
  }

  private async getBusinessOfferIds(businessId: string, coreMemberId: string) {
    const filter: any = {
      section: 'products',
      memberId: new Types.ObjectId(coreMemberId),
      $or: [
        { 'offer.businessId': businessId },
        ...(businessId === coreMemberId ? [{ 'offer.businessId': { $exists: false } }] : []),
      ],
    };
    const rows = await this.db.collection<any>('web_workspace_entries')
      .find(filter, { projection: { _id: 1, offer: 1 } }).toArray();
    return rows;
  }

  private async assertOrderBelongsToBusiness(orderId: string, businessId: string, coreMemberId: string, offerIds: string[]) {
    const lineFilter: any = {
      orderId,
      sellerId: coreMemberId,
      $or: [
        ...(offerIds.length ? [{ offerId: { $in: offerIds } }] : []),
        { businessId },
      ],
    };
    const count = await this.db.collection<any>('orderItems').countDocuments(lineFilter);
    if (!count) throw new NotFoundException('این سفارش برای کسب‌وکار انتخاب‌شده ثبت نشده است.');
    return count;
  }

  @Get(':businessId/diagnostics')
  async diagnostics(@Param('businessId') businessId: string, @Query('orderNumber') orderNumber?: string) {
    const { coreMemberId } = await this.resolveBusiness(businessId);
    const value = String(orderNumber ?? '').trim();
    if (!/^[a-zA-Z0-9-]{1,80}$/.test(value)) {
      throw new BadRequestException('شماره سفارش برای ردیابی معتبر نیست.');
    }
    const order = await this.db.collection<any>('orders').findOne(
      { orderNumber: value },
      { projection: { orderNumber: 1, status: 1, createdAt: 1, updatedAt: 1 } },
    );
    if (!order) {
      return { found: false, orderNumber: value, reason: 'order_not_found_in_core' };
    }

    const orderId = String(order._id);
    const offerRows = await this.getBusinessOfferIds(businessId, coreMemberId);
    const offerById = new Map(offerRows.map(row => [String(row._id), row]));
    const offerIds = new Set(offerById.keys());
    const [lines, meta] = await Promise.all([
      this.db.collection<any>('orderItems').find({ orderId }).sort({ lineNumber: 1 }).toArray(),
      this.db.collection<any>('orderMeta').findOne({ _id: orderId }),
    ]);
    const sellerLines = lines.filter(line => String(line.sellerId ?? '') === coreMemberId);
    const candidateLines = sellerLines.filter(line =>
      offerIds.has(String(line.offerId ?? '')) || String(line.businessId ?? '') === businessId);
    const mappedLines = candidateLines.filter(line => {
      const offer = offerById.get(String(line.offerId ?? ''))?.offer ?? {};
      const lineBusinessId = String(line.businessId ?? offer.businessId ?? '');
      return !lineBusinessId || lineBusinessId === businessId;
    });
    const paymentStatus = String(meta?.payment?.status ?? 'unknown');
    const settlementStatus = String(meta?.payment?.settlementStatus ?? 'unknown');
    const businessSyncStatus = String(meta?.businessSync?.[businessId]?.status ?? 'not_synced');
    const orderStatus = String(order.status ?? 'unknown');
    const terminal = ['creating', 'cancelled', 'canceled', 'returned', 'refunded', 'completed'].includes(orderStatus);
    const coreReasons: string[] = [];
    if (!sellerLines.length) coreReasons.push('seller_line_missing');
    else if (!candidateLines.length) coreReasons.push('business_offer_not_matched');
    else if (!mappedLines.length) coreReasons.push('business_items_not_mappable');
    if (businessSyncStatus === 'synced') coreReasons.push('business_sync_already_completed');
    if (terminal) coreReasons.push('terminal_order_status');
    if (paymentStatus !== 'paid') coreReasons.push('payment_not_paid');

    const itemChecks = mappedLines.map(line => {
      const offer = offerById.get(String(line.offerId ?? ''))?.offer ?? {};
      const businessProductId = String(line.businessProductId ?? offer.businessProductId ?? '');
      const pickup = line.pickupLocation ?? offer.pickupLocation ?? null;
      const sourcePriceMinor = Number(line.producerPriceMinor ?? offer.sourcePriceMinor);
      const sourceCurrencyCode = String(line.producerCurrencyCode ?? offer.sourceCurrencyCode ?? '').toUpperCase();
      return {
        lineNumber: Number(line.lineNumber ?? 0),
        productName: String(line.name ?? offer.name ?? 'محصول'),
        businessProductLinked: isObjectIdOrHexString(businessProductId),
        pickupWarehouseLinked: isObjectIdOrHexString(String(pickup?.id ?? '')),
        sourcePriceValid: Number.isSafeInteger(sourcePriceMinor) && sourcePriceMinor > 0,
        sourceCurrencyCode,
        sourceCurrencyValid: sourceCurrencyCode === 'IRR',
      };
    });
    const payloadReasons: string[] = [];
    if (itemChecks.some(item => !item.businessProductLinked)) payloadReasons.push('business_product_link_missing');
    if (itemChecks.some(item => !item.pickupWarehouseLinked)) payloadReasons.push('pickup_warehouse_missing');
    if (itemChecks.some(item => !item.sourcePriceValid)) payloadReasons.push('source_price_invalid');
    if (itemChecks.some(item => !item.sourceCurrencyValid)) payloadReasons.push('source_currency_not_irr');

    return {
      found: true,
      orderNumber: order.orderNumber ?? value,
      orderStatus,
      createdAt: order.createdAt ?? null,
      updatedAt: order.updatedAt ?? null,
      totalLineCount: lines.length,
      sellerLineCount: sellerLines.length,
      businessCandidateLineCount: candidateLines.length,
      mappedItemCount: mappedLines.length,
      paymentStatus,
      settlementStatus,
      businessSyncStatus,
      eligibleForCoreSync: coreReasons.length === 0,
      coreReasons,
      businessAccountingPayloadReady: payloadReasons.length === 0 && mappedLines.length > 0,
      payloadReasons,
      itemChecks,
    };
  }

  @Get(':businessId')
  async list(@Param('businessId') businessId: string, @Query('limit') limitText = '100') {
    const { coreMemberId } = await this.resolveBusiness(businessId);
    const safeLimit = /^\d+$/.test(limitText) ? Math.min(100, Math.max(1, Number(limitText))) : 100;
    const offerRows = await this.getBusinessOfferIds(businessId, coreMemberId);
    const offerIds = offerRows.map(row => String(row._id));
    const offerById = new Map(offerRows.map(row => [String(row._id), row]));
    const lineFilter: any = {
      sellerId: coreMemberId,
      $or: [
        ...(offerIds.length ? [{ offerId: { $in: offerIds } }] : []),
        { businessId },
      ],
    };
    const lines = await this.db.collection<any>('orderItems')
      .find(lineFilter).sort({ createdAt: 1, orderId: 1, lineNumber: 1 }).limit(5000).toArray();
    const linesByOrder = new Map<string, any[]>();
    for (const line of lines) {
      const orderId = String(line.orderId);
      const bucket = linesByOrder.get(orderId) ?? [];
      bucket.push(line);
      linesByOrder.set(orderId, bucket);
    }
    const orderIds = [...linesByOrder.keys()];
    if (!orderIds.length) return { items: [], total: 0 };

    const metaPath = 'businessSync.' + businessId + '.status';
    const metaRows = await this.db.collection<any>('orderMeta').find({
      _id: { $in: orderIds },
      [metaPath]: { $ne: 'synced' },
    }).toArray();
    const metaByOrder = new Map(metaRows.map(row => [String(row._id), row]));
    const eligibleOrderIds = orderIds.filter(orderId => metaByOrder.get(orderId)?.businessSync?.[businessId]?.status !== 'synced');
    if (!eligibleOrderIds.length) return { items: [], total: 0 };

    const orders = await this.db.collection<any>('orders').find({
      _id: { $in: eligibleOrderIds },
      status: { $nin: ['creating', 'cancelled', 'canceled', 'returned', 'refunded', 'completed'] },
    }).sort({ createdAt: 1, _id: 1 }).limit(safeLimit).toArray();
    if (!orders.length) return { items: [], total: 0 };

    const buyerIds = [...new Set(orders.map(order => String(order.memberId)).filter(isObjectIdOrHexString))];
    const buyerObjectIds = buyerIds.map(id => new Types.ObjectId(id));
    const buyers = buyerObjectIds.length
      ? await this.db.collection<any>('members').find({ _id: { $in: buyerObjectIds } },
          { projection: { fullName: 1, organization: 1, phone: 1, email: 1, city: 1, province: 1, address: 1 } }).toArray()
      : [];
    const buyerById = new Map(buyers.map(row => [String(row._id), row]));
    const items: any[] = [];

    for (const order of orders) {
      const orderId = String(order._id);
      const meta = metaByOrder.get(orderId);
      if (meta?.businessSync?.[businessId]?.status === 'synced') continue;
      if (meta?.payment?.status !== 'paid') continue;
      const buyer = buyerById.get(String(order.memberId));
      const orderLines = linesByOrder.get(orderId) ?? [];
      const mappedItems = orderLines.flatMap(line => {
        const offer = offerById.get(String(line.offerId))?.offer ?? {};
        const lineBusinessId = String(line.businessId ?? offer.businessId ?? '');
        if (lineBusinessId && lineBusinessId !== businessId) return [];
        const businessProductId = String(line.businessProductId ?? offer.businessProductId ?? '');
        const sourcePriceMinor = Number(line.producerPriceMinor ?? offer.sourcePriceMinor);
        const sourceCurrencyCode = String(line.producerCurrencyCode ?? offer.sourceCurrencyCode ?? '').toUpperCase();
        const pickup = line.pickupLocation ?? offer.pickupLocation ?? null;
        return [{
          lineNumber: Number(line.lineNumber),
          coreProductId: String(line.productId),
          businessProductId,
          offerId: String(line.offerId),
          sellerId: String(line.sellerId),
          quantity: Number(line.quantity),
          baseQuantity: Number(line.baseQuantity ?? line.quantity),
          unitId: String(line.unitId ?? 'unit'),
          unitName: String(line.unitName ?? offer.unit ?? 'واحد'),
          unitsPerPack: Number(line.unitsPerPack ?? 1),
          name: String(line.name ?? offer.name ?? 'محصول'),
          sku: String(line.sku ?? offer.sku ?? ''),
          sourcePriceMinor: Number.isSafeInteger(sourcePriceMinor) ? sourcePriceMinor : null,
          sourceCurrencyCode,
          pickupLocation: pickup ? {
            id: String(pickup.id ?? ''),
            title: pickup.title ?? null,
            details: pickup.details ?? null,
            address: pickup.address ?? null,
            city: pickup.city ?? null,
            province: pickup.province ?? null,
            latitude: pickup.latitude ?? null,
            longitude: pickup.longitude ?? null,
          } : null,
        }];
      });
      if (!mappedItems.length) continue;
      items.push({
        orderId,
        orderNumber: String(order.orderNumber ?? orderId),
        status: String(order.status),
        createdAt: order.createdAt,
        updatedAt: order.updatedAt,
        businessId,
        customer: {
          memberId: String(order.memberId),
          name: buyer?.organization || buyer?.fullName || 'مشتری دهات',
          phone: buyer?.phone ?? null,
          email: buyer?.email ?? null,
          address: buyer?.address ?? null,
          city: buyer?.city ?? order.delivery?.addressSnapshot?.city ?? null,
          province: buyer?.province ?? order.delivery?.addressSnapshot?.province ?? null,
        },
        delivery: order.delivery ?? null,
        payment: {
          method: meta?.payment?.method ?? null,
          status: meta?.payment?.status ?? null,
          settlementStatus: meta?.payment?.settlementStatus ?? null,
        },
        items: mappedItems,
      });
    }
    return { items, total: items.length };
  }

  @Post(':businessId/:orderId/reserve')
  async reserve(@Param('businessId') businessId: string, @Param('orderId') orderId: string) {
    const { coreMemberId } = await this.resolveBusiness(businessId);
    if (!/^[a-f\d]{64}$/i.test(orderId)) throw new BadRequestException('شناسه سفارش معتبر نیست.');
    const offerRows = await this.getBusinessOfferIds(businessId, coreMemberId);
    const offerIds = offerRows.map(row => String(row._id));
    await this.assertOrderBelongsToBusiness(orderId, businessId, coreMemberId, offerIds);
    const actor = { id: coreMemberId, type: 'system' as const };
    return this.inventory.stageOrder(orderId, actor, 'business-reserve:' + businessId + ':' + orderId);
  }

  @Post(':businessId/:orderId/ack')
  async acknowledge(
    @Param('businessId') businessId: string,
    @Param('orderId') orderId: string,
    @Body() input: { externalDocumentId?: string },
  ) {
    const { coreMemberId } = await this.resolveBusiness(businessId);
    if (!/^[a-f\d]{64}$/i.test(orderId)) throw new BadRequestException('شناسه سفارش معتبر نیست.');
    const externalDocumentId = String(input?.externalDocumentId ?? '').trim();
    if (!externalDocumentId || externalDocumentId.length > 120) {
      throw new BadRequestException('شناسه فاکتور کسب‌وکار الزامی و معتبر است.');
    }
    const offerRows = await this.getBusinessOfferIds(businessId, coreMemberId);
    const offerIds = offerRows.map(row => String(row._id));
    await this.assertOrderBelongsToBusiness(orderId, businessId, coreMemberId, offerIds);
    const actor = { id: coreMemberId, type: 'system' as const };
    const result = await this.inventory.confirmBusinessAccountingPosting(
      orderId, businessId, coreMemberId, externalDocumentId, actor,
      'business-accounting:' + businessId + ':' + orderId,
    );
    await this.db.collection<any>('orderMeta').updateOne(
      { _id: orderId },
      { $set: {
        ['businessSync.' + businessId]: {
          status: 'synced',
          externalDocumentId,
          syncedAt: new Date(),
        },
        updatedAt: new Date(),
      } },
    );
    return result;
  }
}
