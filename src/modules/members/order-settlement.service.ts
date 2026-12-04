import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';
import { KarshaLedgerService } from './karsha-ledger.service';

const fromMinor = (value: unknown) => typeof value === 'number' ? value / 1_000_000 : 0;
const toMinor = (value: number) => {
  const result = Math.round(value * 1_000_000);
  if (!Number.isSafeInteger(result) || result < 0) throw new ConflictException('مبلغ تسویه سفارش معتبر نیست.');
  return result;
};

@Injectable()
export class OrderSettlementService {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    private readonly karsha: KarshaLedgerService,
  ) {}

  private get db() { return this.connection.db!; }

  async settle(orderId: string, driverId: Types.ObjectId) {
    return this.settleInternal(orderId, driverId, 'driver');
  }

  async settleCustomerPickup(orderId: string, customerId: Types.ObjectId) {
    return this.settleInternal(orderId, customerId, 'customer_pickup');
  }

  private async settleInternal(orderId: string, actorId: Types.ObjectId, mode: 'driver' | 'customer_pickup') {
    const selfPickup = mode === 'customer_pickup';
    const orders = this.db.collection<any>('orders');
    const order = await orders.findOne({ _id: orderId });
    if (!order) throw new NotFoundException('سفارش پیدا نشد.');
    const settlements = this.db.collection<any>('orderSettlements');
    const existing = await settlements.findOne({ _id: orderId });
    if (existing?.status === 'settled') {
      const businessSettlementCollection = this.db.collection<any>('businessMarketplaceSettlements');
      for (const businessSettlement of existing.businessSettlements ?? []) {
        const { _id, ...fields } = businessSettlement;
        await businessSettlementCollection.updateOne(
          { _id },
          { $setOnInsert: { ...fields, _id, status: 'pending', createdAt: existing.settledAt ?? new Date(), updatedAt: new Date() } },
          { upsert: true },
        );
      }
      const pendingBusinessCount = await businessSettlementCollection.countDocuments({ orderId, status: 'pending' });
      await this.db.collection<any>('orderMeta').updateOne({ _id: orderId },
        { $set: {
          'payment.settlementStatus': 'settled',
          'payment.settledAt': existing.settledAt,
          'payment.categoryCommissionTotal': existing.categoryCommissionTotal ?? 0,
          'payment.sellerPayoutTotal': existing.sellerPayoutTotal ?? existing.producerTotal ?? 0,
          'payment.businessSettlementStatus': pendingBusinessCount ? 'pending' : (existing.businessSettlements?.length ? 'settled' : 'not_applicable'),
          updatedAt: new Date(),
        } });
      return {
        orderId, status: 'settled', idempotent: true,
        allocations: existing.allocations, categoryCommissions: existing.categoryCommissions ?? [],
        businessSettlements: existing.businessSettlements ?? [],
      };
    }
    if (selfPickup
      ? order.status !== 'ready_for_pickup' || order.delivery?.method !== 'pickup_at_farm' || String(order.memberId) !== String(actorId)
      : order.status !== 'in_transit' || !order.delivery?.driverId || String(order.delivery.driverId) !== String(actorId)) {
      throw new ConflictException(selfPickup
        ? 'این سفارش برای دریافت مستقیم توسط مشتری آماده نیست.'
        : 'این سفارش در وضعیت قابل تسویه برای راننده فعلی نیست.');
    }

    const meta = await this.db.collection<any>('orderMeta').findOne({ _id: orderId });
    const payment = meta?.payment;
    if (payment?.status !== 'paid' || payment?.settlementStatus !== 'held' || !payment?.escrowAccountCode) {
      throw new ConflictException('اعتبار سفارش در حساب واسط موجود یا قابل تسویه نیست.');
    }

    const lines = await this.db.collection<any>('orderItems').find({ orderId }).sort({ lineNumber: 1 }).toArray();
    if (!lines.length) throw new ConflictException('سفارش فاقد اقلام قابل تسویه است.');
    const sellerGrossTotals = new Map<string, number>();
    const sellerCommissionTotals = new Map<string, number>();
    const sellerPayoutTotals = new Map<string, number>();
    const nonBusinessSellerPayoutTotals = new Map<string, number>();
    const businessKarshaPayoutTotals = new Map<string, number>();
    const businessSettlementTotals = new Map<string, {
      businessId: string;
      grossAmountMinor: number;
      commissionAmountMinor: number;
      payoutAmountMinor: number;
      karshaPayoutMinor: number;
      exchangeRates: Set<number>;
      categories: Map<string, { categoryId: string | null; categoryName: string; rateBps: number; policyVersion: number; grossAmountMinor: number; commissionAmountMinor: number }>;
    }>();
    const categoryTotals = new Map<string, {
      categoryId: string | null;
      categoryName: string;
      sourceCategoryId: string | null;
      sourceCategoryName: string | null;
      rateBps: number;
      policyVersion: number;
      grossAmountMinor: number;
      commissionAmountMinor: number;
    }>();

    for (const line of lines) {
      const sellerId = String(line.sellerId || '');
      if (!Types.ObjectId.isValid(sellerId)) throw new ConflictException('شناسه یکی از تولیدکنندگان سفارش معتبر نیست.');
      const producerMinor = typeof line.producerLineSubtotal === 'number'
        ? line.producerLineSubtotal
        : line.lineSubtotal?.max ?? line.lineSubtotal?.min;
      if (!Number.isSafeInteger(producerMinor) || producerMinor < 0) {
        throw new ConflictException('سهم تولیدکننده برای یکی از اقلام معتبر نیست.');
      }

      // Old orders have no commission snapshot and therefore remain commission-free.
      const rateBps = line.commissionRateBps == null ? 0 : Number(line.commissionRateBps);
      if (!Number.isSafeInteger(rateBps) || rateBps < 0 || rateBps > 10_000) {
        throw new ConflictException('نرخ پورسانت ثبت‌شده برای یکی از اقلام معتبر نیست.');
      }
      // Integer arithmetic avoids floating-point drift in the six-decimal Karsa minor unit.
      const commissionMinor = Number((BigInt(producerMinor) * BigInt(rateBps) + 5_000n) / 10_000n);
      if (!Number.isSafeInteger(commissionMinor) || commissionMinor < 0 || commissionMinor > producerMinor) {
        throw new ConflictException('مبلغ پورسانت یکی از اقلام معتبر نیست.');
      }
      const payoutMinor = producerMinor - commissionMinor;
      sellerGrossTotals.set(sellerId, (sellerGrossTotals.get(sellerId) ?? 0) + producerMinor);
      sellerCommissionTotals.set(sellerId, (sellerCommissionTotals.get(sellerId) ?? 0) + commissionMinor);
      sellerPayoutTotals.set(sellerId, (sellerPayoutTotals.get(sellerId) ?? 0) + payoutMinor);

      const businessId = String(line.businessId ?? '');
      if (businessId) {
        const sourceCurrencyCode = String(line.producerCurrencyCode ?? '').toUpperCase();
        const sourcePriceMinor = Number(line.producerPriceMinor);
        const baseQuantity = Number(line.baseQuantity ?? line.quantity);
        const storedExchangeRate = Number(line.exchangeRateTomanPerKarsha);
        const producerUnitPrice = Number(line.producerUnitPrice);
        const exchangeRate = Number.isFinite(storedExchangeRate) && storedExchangeRate > 0
          ? storedExchangeRate
          : (Number.isFinite(producerUnitPrice) && producerUnitPrice > 0 ? (sourcePriceMinor / 10) / (producerUnitPrice / 1_000_000) : NaN);
        if (!Types.ObjectId.isValid(businessId) || sourceCurrencyCode !== 'IRR' ||
            !Number.isSafeInteger(sourcePriceMinor) || sourcePriceMinor <= 0 ||
            !Number.isFinite(baseQuantity) || baseQuantity <= 0 || baseQuantity > 1_000_000_000 ||
            Math.abs(baseQuantity * 1_000_000 - Math.round(baseQuantity * 1_000_000)) > 0.000001 ||
            !Number.isFinite(exchangeRate) || exchangeRate <= 0) {
          throw new ConflictException('اطلاعات ریالی و نرخ تبدیل ثبت‌شده برای تسویه کسب‌وکار معتبر نیست.');
        }
        const grossIrrMinor = Math.round(sourcePriceMinor * baseQuantity);
        if (!Number.isSafeInteger(grossIrrMinor) || grossIrrMinor <= 0) {
          throw new ConflictException('مبلغ ریالی سفارش کسب‌وکار بیش از حد مجاز است.');
        }
        const commissionIrrMinor = Number((BigInt(grossIrrMinor) * BigInt(rateBps) + 5_000n) / 10_000n);
        if (!Number.isSafeInteger(commissionIrrMinor) || commissionIrrMinor < 0 || commissionIrrMinor > grossIrrMinor) {
          throw new ConflictException('پورسانت ریالی سفارش کسب‌وکار معتبر نیست.');
        }
        const aggregate = businessSettlementTotals.get(businessId) ?? {
          businessId, grossAmountMinor: 0, commissionAmountMinor: 0, payoutAmountMinor: 0,
          karshaPayoutMinor: 0, exchangeRates: new Set<number>(),
          categories: new Map<string, { categoryId: string | null; categoryName: string; rateBps: number; policyVersion: number; grossAmountMinor: number; commissionAmountMinor: number }>(),
        };
        aggregate.grossAmountMinor += grossIrrMinor;
        aggregate.commissionAmountMinor += commissionIrrMinor;
        aggregate.payoutAmountMinor += grossIrrMinor - commissionIrrMinor;
        aggregate.karshaPayoutMinor += payoutMinor;
        aggregate.exchangeRates.add(exchangeRate);
        const businessCategoryKey = [line.commissionCategoryId ?? 'uncategorized', rateBps, line.commissionPolicyVersion ?? 0].join(':');
        const businessCategory = aggregate.categories.get(businessCategoryKey) ?? {
          categoryId: typeof line.commissionCategoryId === 'string' ? line.commissionCategoryId : null,
          categoryName: String(line.commissionCategoryName || 'دسته‌بندی نامشخص'),
          rateBps, policyVersion: Number.isSafeInteger(line.commissionPolicyVersion) ? line.commissionPolicyVersion : 0,
          grossAmountMinor: 0, commissionAmountMinor: 0,
        };
        businessCategory.grossAmountMinor += grossIrrMinor;
        businessCategory.commissionAmountMinor += commissionIrrMinor;
        aggregate.categories.set(businessCategoryKey, businessCategory);
        businessSettlementTotals.set(businessId, aggregate);
        businessKarshaPayoutTotals.set(businessId, (businessKarshaPayoutTotals.get(businessId) ?? 0) + payoutMinor);
      } else {
        nonBusinessSellerPayoutTotals.set(sellerId, (nonBusinessSellerPayoutTotals.get(sellerId) ?? 0) + payoutMinor);
      }

      const categoryId = typeof line.commissionCategoryId === 'string' ? line.commissionCategoryId : null;
      const sourceCategoryId = typeof line.commissionSourceCategoryId === 'string' ? line.commissionSourceCategoryId : null;
      const categoryName = String(line.commissionCategoryName || 'دسته‌بندی نامشخص');
      const sourceCategoryName = typeof line.commissionSourceCategoryName === 'string' ? line.commissionSourceCategoryName : null;
      const policyVersion = Number.isSafeInteger(line.commissionPolicyVersion) ? line.commissionPolicyVersion : 0;
      const key = [categoryId ?? 'uncategorized', rateBps, sourceCategoryId ?? '', policyVersion].join(':');
      const aggregate = categoryTotals.get(key) ?? {
        categoryId, categoryName, sourceCategoryId, sourceCategoryName, rateBps, policyVersion,
        grossAmountMinor: 0, commissionAmountMinor: 0,
      };
      aggregate.grossAmountMinor += producerMinor;
      aggregate.commissionAmountMinor += commissionMinor;
      categoryTotals.set(key, aggregate);
    }

    const producerTotalMinor = [...sellerGrossTotals.values()].reduce((sum, amount) => sum + amount, 0);
    const categoryCommissionTotalMinor = [...sellerCommissionTotals.values()].reduce((sum, amount) => sum + amount, 0);
    const sellerPayoutTotalMinor = [...sellerPayoutTotals.values()].reduce((sum, amount) => sum + amount, 0);
    const customerSubtotalMinor = order.subtotal?.max ?? order.subtotal?.min;
    const totalMinor = order.total;
    const shippingFee = selfPickup ? 0 : Number(order.delivery?.fee ?? 0);
    const customerShippingMinor = toMinor(shippingFee);
    const driverShippingKar = selfPickup ? 0 : order.logistics?.mode === 'consolidated'
      ? Number(order.logistics.driverCostShareKar ?? shippingFee) : shippingFee;
    const driverShippingMinor = toMinor(driverShippingKar);
    const logisticsMarginMinor = customerShippingMinor - driverShippingMinor;
    const legacyPriceMarginMinor = customerSubtotalMinor - producerTotalMinor;
    if (!Number.isSafeInteger(producerTotalMinor) || !Number.isSafeInteger(categoryCommissionTotalMinor) ||
        !Number.isSafeInteger(sellerPayoutTotalMinor) || !Number.isSafeInteger(customerSubtotalMinor) ||
        !Number.isSafeInteger(totalMinor) || legacyPriceMarginMinor < 0 ||
        sellerPayoutTotalMinor + categoryCommissionTotalMinor !== producerTotalMinor ||
        driverShippingMinor > customerShippingMinor || producerTotalMinor + customerShippingMinor > totalMinor) {
      throw new ConflictException('مجموع سهم فروشنده، پورسانت، حمل و مبلغ پرداخت‌شده با هم سازگار نیست.');
    }
    // Preserve the historic price spread for already-created orders; new orders have no markup.
    const platformMarginMinor = legacyPriceMarginMinor + categoryCommissionTotalMinor;
    if (sellerPayoutTotalMinor + platformMarginMinor + customerShippingMinor !== totalMinor ||
        driverShippingMinor + logisticsMarginMinor !== customerShippingMinor) {
      throw new ConflictException('تخصیص کارسای سفارش با مبلغ امانی تطبیق ندارد.');
    }

    const escrowAccountCode = String(payment.escrowAccountCode);
    const allocations: Array<{ accountType: string; accountId: string; amount: number }> = [];
    for (const [sellerId, amountMinor] of [...nonBusinessSellerPayoutTotals.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      const amount = fromMinor(amountMinor);
      if (amount <= 0) continue;
      await this.karsha.credit(sellerId, amount, {
        kind: 'sale_income', reason: 'درآمد خالص فروش پس از پورسانت سفارش ' + order.orderNumber,
        idempotencyKey: 'order-settlement:seller:' + orderId + ':' + sellerId,
        counterAccountCode: escrowAccountCode, actor: String(actorId),
      });
      allocations.push({ accountType: 'seller', accountId: sellerId, amount: amountMinor });
    }
    for (const [businessId, amountMinor] of [...businessKarshaPayoutTotals.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      const amount = fromMinor(amountMinor);
      if (amount > 0) {
        await this.karsha.transferEscrowToAccount(amount, {
          fromAccountCode: escrowAccountCode, toAccountCode: 'marketplace_business_settlement',
          reason: 'طلب تسویه ریالی کسب‌وکار بابت سفارش ' + order.orderNumber,
          idempotencyKey: 'order-settlement:business:' + orderId + ':' + businessId,
          actor: String(actorId),
        });
        allocations.push({ accountType: 'business_settlement', accountId: businessId, amount: amountMinor });
      }
    }

    if (!selfPickup && driverShippingMinor > 0) {
      await this.karsha.credit(String(actorId), fromMinor(driverShippingMinor), {
        kind: 'delivery_income', reason: 'هزینه حمل سفارش ' + order.orderNumber,
        idempotencyKey: 'order-settlement:driver:' + orderId,
        counterAccountCode: escrowAccountCode, actor: String(actorId),
      });
      allocations.push({ accountType: 'driver', accountId: String(actorId), amount: driverShippingMinor });
    }

    if (platformMarginMinor > 0) {
      await this.karsha.transferEscrowToAccount(fromMinor(platformMarginMinor), {
        fromAccountCode: escrowAccountCode, toAccountCode: 'marketplace_platform_revenue',
        reason: 'درآمد بازارگاه و پورسانت دسته‌بندی سفارش ' + order.orderNumber,
        idempotencyKey: 'order-settlement:platform:' + orderId, actor: String(actorId),
      });
      allocations.push({ accountType: 'platform', accountId: 'marketplace_platform_revenue', amount: platformMarginMinor });
    }

    if (logisticsMarginMinor > 0) {
      await this.karsha.transferEscrowToAccount(fromMinor(logisticsMarginMinor), {
        fromAccountCode: escrowAccountCode, toAccountCode: 'marketplace_logistics_revenue',
        reason: 'صرفه‌جویی حمل تجمیعی سفارش ' + order.orderNumber,
        idempotencyKey: 'order-settlement:logistics:' + orderId, actor: String(actorId),
      });
      allocations.push({ accountType: 'logistics_platform', accountId: 'marketplace_logistics_revenue', amount: logisticsMarginMinor });
    }

    const categoryCommissions = [...categoryTotals.values()].map(item => ({
      ...item, ratePercent: item.rateBps / 100,
    }));
    const now = new Date();
    const businessSettlementSnapshots = [...businessSettlementTotals.values()].map(item => ({
      _id: orderId + ':' + item.businessId,
      orderId, orderNumber: order.orderNumber, businessId: item.businessId,
      status: 'pending', currencyCode: 'IRR',
      grossAmountMinor: item.grossAmountMinor,
      commissionAmountMinor: item.commissionAmountMinor,
      payoutAmountMinor: item.payoutAmountMinor,
      karshaPayoutMinor: item.karshaPayoutMinor,
      exchangeRateTomanPerKarsha: item.exchangeRates.size ? [...item.exchangeRates][0] : null,
      exchangeRateSnapshots: [...item.exchangeRates].sort((a, b) => a - b),
      categories: [...item.categories.values()],
      deliveredAt: now, createdAt: now, schemaVersion: 1,
    }));
    const businessKarshaPayoutTotalMinor = [...businessKarshaPayoutTotals.values()].reduce((sum, amount) => sum + amount, 0);
    const nonBusinessKarshaPayoutTotalMinor = [...nonBusinessSellerPayoutTotals.values()].reduce((sum, amount) => sum + amount, 0);
    if (businessKarshaPayoutTotalMinor + nonBusinessKarshaPayoutTotalMinor !== sellerPayoutTotalMinor) {
      throw new ConflictException('تخصیص سهم فروشندگان عادی و کسب‌وکار با مبلغ امانی تطبیق ندارد.');
    }
    const settlement = {
      _id: orderId, orderId, orderNumber: order.orderNumber, status: 'settled',
      customerId: String(order.memberId), driverId: selfPickup ? null : String(actorId),
      ...(selfPickup && { pickupConfirmedBy: String(actorId) }),
      currency: 'KAR', escrowAccountCode, producerTotal: producerTotalMinor,
      sellerPayoutTotal: sellerPayoutTotalMinor, categoryCommissionTotal: categoryCommissionTotalMinor,
      categoryCommissions, legacyPriceMargin: legacyPriceMarginMinor,
      customerSubtotal: customerSubtotalMinor, platformMargin: platformMarginMinor,
      deliveryFee: customerShippingMinor, driverDeliveryPayout: driverShippingMinor,
      logisticsPlatformMargin: logisticsMarginMinor, total: totalMinor, allocations,
      businessSettlements: businessSettlementSnapshots,
      settledAt: now, createdAt: existing?.createdAt ?? now, schemaVersion: 3,
    };
    const { _id: settlementId, ...settlementFields } = settlement;
    await settlements.updateOne(
      { _id: orderId },
      { $set: settlementFields, $setOnInsert: { _id: settlementId } },
      { upsert: true },
    );
    const businessSettlementCollection = this.db.collection<any>('businessMarketplaceSettlements');
    for (const businessSettlement of businessSettlementSnapshots) {
      const { _id, ...fields } = businessSettlement;
      await businessSettlementCollection.updateOne(
        { _id },
        { $setOnInsert: { ...fields, _id, status: 'pending', createdAt: now, updatedAt: now } },
        { upsert: true },
      );
    }
    await this.db.collection<any>('orderMeta').updateOne({ _id: orderId, 'payment.settlementStatus': 'held' },
      { $set: {
        'payment.settlementStatus': 'settled',
        'payment.settledAt': now,
        'payment.categoryCommissionTotal': categoryCommissionTotalMinor,
        'payment.sellerPayoutTotal': sellerPayoutTotalMinor,
        'payment.businessSettlementStatus': businessSettlementSnapshots.length ? 'pending' : 'not_applicable',
        updatedAt: now,
      } });
    return { orderId, status: 'settled', allocations, categoryCommissions };
  }
}
