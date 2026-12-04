import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  NotFoundException,
  Patch,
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
import { SellerFulfillmentService } from '../members/seller-fulfillment.service';
import { deliverySlots } from '../members/web-delivery';
import { InternalServiceGuard } from './internal-service.guard';

@ApiExcludeController()
@Controller('internal/business-orders')
@UseGuards(InternalServiceGuard)
export class InternalBusinessOrdersController implements OnModuleInit {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    private readonly businessTenants: BusinessTenantRegistryService,
    private readonly inventory: InventoryWorkflowService,
    private readonly sellerFulfillment: SellerFulfillmentService,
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
    await db.collection('businessMarketplaceSettlements').createIndex(
      { businessId: 1, status: 1, deliveredAt: 1 },
      { name: 'idx_business_marketplace_settlements_pending' },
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

  @Get(':businessId/settlements/pending')
  async pendingSettlements(@Param('businessId') businessId: string, @Query('limit') limitText = '100') {
    await this.resolveBusiness(businessId);
    const limit = /^\d+$/.test(limitText) ? Math.min(100, Math.max(1, Number(limitText))) : 100;
    const items = await this.db.collection<any>('businessMarketplaceSettlements')
      .find({ businessId, status: 'pending' })
      .sort({ deliveredAt: 1, _id: 1 }).limit(limit).toArray();
    return { items, total: items.length };
  }

  @Post(':businessId/:orderId/settlements/ack')
  async acknowledgeSettlement(
    @Param('businessId') businessId: string,
    @Param('orderId') orderId: string,
    @Body() input: { externalDocumentId?: string; walletTransactionId?: string },
  ) {
    await this.resolveBusiness(businessId);
    if (!/^[a-f\d]{64}$/i.test(orderId)) throw new BadRequestException('شناسه سفارش معتبر نیست.');
    const externalDocumentId = String(input?.externalDocumentId ?? '').trim();
    const walletTransactionId = String(input?.walletTransactionId ?? '').trim();
    if (!externalDocumentId || externalDocumentId.length > 120 || !walletTransactionId || walletTransactionId.length > 180) {
      throw new BadRequestException('شناسه سند فاکتور و تراکنش کیف پول الزامی است.');
    }
    const settlements = this.db.collection<any>('businessMarketplaceSettlements');
    const id = orderId + ':' + businessId;
    const current = await settlements.findOne({ _id: id, orderId, businessId });
    if (!current) throw new NotFoundException('سند تسویه کسب‌وکار برای این سفارش پیدا نشد.');
    if (current.status === 'settled') {
      if (String(current.externalDocumentId) !== externalDocumentId) {
        throw new BadRequestException('این تسویه قبلاً با سند دیگری ثبت شده است.');
      }
      return { orderId, businessId, status: 'settled', idempotent: true };
    }
    const now = new Date();
    const changed = await settlements.updateOne(
      { _id: id, status: 'pending' },
      { $set: { status: 'settled', externalDocumentId, walletTransactionId, acknowledgedAt: now, updatedAt: now } },
    );
    if (!changed.modifiedCount) {
      const latest = await settlements.findOne({ _id: id });
      if (latest?.status !== 'settled' || String(latest.externalDocumentId) !== externalDocumentId) {
        throw new BadRequestException('وضعیت تسویه هم‌زمان تغییر کرده است؛ دوباره تلاش کنید.');
      }
    }
    const pendingCount = await settlements.countDocuments({ orderId, status: 'pending' });
    await this.db.collection<any>('orderMeta').updateOne({ _id: orderId },
      { $set: {
        'payment.businessSettlementStatus': pendingCount ? 'pending' : 'settled',
        updatedAt: now,
      } });
    await this.db.collection<any>('businessMarketplaceSettlementEvents').updateOne(
      { _id: id + ':settled' },
      { $setOnInsert: { orderId, businessId, type: 'business_settlement.acknowledged',
        externalDocumentId, walletTransactionId, occurredAt: now, schemaVersion: 1 } },
      { upsert: true },
    );
    return { orderId, businessId, status: 'settled', idempotent: false };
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

    const metaRows = await this.db.collection<any>('orderMeta').find({
      _id: { $in: orderIds },
    }).toArray();
    const metaByOrder = new Map(metaRows.map(row => [String(row._id), row]));
    const orders = await this.db.collection<any>('orders').find({
      _id: { $in: orderIds },
      status: { $nin: ['creating', 'cancelled', 'canceled', 'returned', 'refunded', 'completed'] },
    }).sort({ createdAt: 1, _id: 1 }).limit(safeLimit).toArray();
    if (!orders.length) return { items: [], total: 0 };
    const fulfillmentRows = await this.db.collection<any>('sellerOrderFulfillments').find({
      sellerId: coreMemberId, orderId: { $in: orders.map(order => String(order._id)) },
    }).toArray();
    const fulfillmentByOrder = new Map(fulfillmentRows.map(row => [String(row.orderId), row]));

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
          exchangeRateTomanPerKarsha: Number(line.exchangeRateTomanPerKarsha ?? offer.exchangeRateTomanPerKarsha) > 0
            ? Number(line.exchangeRateTomanPerKarsha ?? offer.exchangeRateTomanPerKarsha)
            : (sourcePriceMinor > 0 && Number(line.producerUnitPrice) > 0
              ? (sourcePriceMinor / 10) / (Number(line.producerUnitPrice) / 1_000_000) : null),
          commissionRateBps: Number(line.commissionRateBps ?? 0),
          commissionCategoryId: line.commissionCategoryId ?? null,
          commissionCategoryName: line.commissionCategoryName ?? null,
          commissionPolicyVersion: Number(line.commissionPolicyVersion ?? 0),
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
        fulfillmentStatus: String(fulfillmentByOrder.get(orderId)?.status ?? 'pending'),
        fulfillmentSchedule: fulfillmentByOrder.get(orderId)?.loadingDate ? {
          loadingDate: String(fulfillmentByOrder.get(orderId)?.loadingDate),
          loadingSlot: String(fulfillmentByOrder.get(orderId)?.loadingSlot ?? ''),
          acceptedAt: fulfillmentByOrder.get(orderId)?.acceptedAt ?? null,
          confirmedBy: fulfillmentByOrder.get(orderId)?.updatedBy ? String(fulfillmentByOrder.get(orderId)?.updatedBy) : null,
        } : null,
        businessSyncStatus: String(meta?.businessSync?.[businessId]?.status ?? 'not_synced'),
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
          businessSettlementStatus: meta?.payment?.businessSettlementStatus ?? null,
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
    return this.inventory.stageBusinessOrder(
      orderId, businessId, coreMemberId, offerIds, actor, 'business-reserve:' + businessId + ':' + orderId,
    );
  }

  @Patch(':businessId/:orderId/fulfillment')
  async updateFulfillment(
    @Param('businessId') businessId: string,
    @Param('orderId') orderId: string,
    @Body() input: { status?: string; loadingDate?: string; loadingSlot?: string },
  ) {
    const { coreMemberId } = await this.resolveBusiness(businessId);
    if (!/^[a-f\d]{64}$/i.test(orderId)) throw new BadRequestException('شناسه سفارش معتبر نیست.');
    const status = String(input?.status ?? '');
    if (!['accepted', 'preparing', 'ready'].includes(status)) {
      throw new BadRequestException('مرحله پردازش سفارش معتبر نیست.');
    }
    const loadingDate = String(input?.loadingDate ?? '').trim();
    const loadingSlot = String(input?.loadingSlot ?? '').trim();
    if (status === 'accepted') {
      const parsedDate = new Date(loadingDate + 'T00:00:00Z');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(loadingDate) ||
          Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== loadingDate) {
        throw new BadRequestException('تاریخ بارگیری معتبر نیست.');
      }
      if (!deliverySlots.some(slot => slot.id === loadingSlot)) {
        throw new BadRequestException('بازه زمانی بارگیری معتبر نیست.');
      }
    }
    const offerRows = await this.getBusinessOfferIds(businessId, coreMemberId);
    const offerIds = offerRows.map(row => String(row._id));
    await this.assertOrderBelongsToBusiness(orderId, businessId, coreMemberId, offerIds);
    return this.sellerFulfillment.update(new Types.ObjectId(coreMemberId), orderId, status, {
      source: 'business_panel',
      ...(status === 'accepted' ? { loadingDate, loadingSlot } : {}),
    });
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
    const canonicalExternalDocumentId = String((result as any)?.externalDocumentId ?? externalDocumentId);
    await this.db.collection<any>('orderMeta').updateOne(
      { _id: orderId },
      { $set: {
        ['businessSync.' + businessId]: {
          status: 'synced',
          externalDocumentId: canonicalExternalDocumentId,
          ...(canonicalExternalDocumentId !== externalDocumentId ? { requestedExternalDocumentId: externalDocumentId } : {}),
          syncedAt: new Date(),
        },
        updatedAt: new Date(),
      } },
    );
    return result;
  }
}
