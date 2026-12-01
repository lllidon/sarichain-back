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
    const existing = await this.db.collection<any>('orderSettlements').findOne({ _id: orderId });
    if (existing?.status === 'settled') {
      await this.db.collection<any>('orderMeta').updateOne({ _id: orderId },
        { $set: { 'payment.settlementStatus': 'settled', 'payment.settledAt': existing.settledAt, updatedAt: new Date() } });
      return { orderId, status: 'settled', idempotent: true, allocations: existing.allocations };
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
    const sellerTotals = new Map<string, number>();
    for (const line of lines) {
      const sellerId = String(line.sellerId || '');
      if (!Types.ObjectId.isValid(sellerId)) throw new ConflictException('شناسه یکی از تولیدکنندگان سفارش معتبر نیست.');
      const producerMinor = typeof line.producerLineSubtotal === 'number'
        ? line.producerLineSubtotal
        : line.lineSubtotal?.max ?? line.lineSubtotal?.min;
      if (!Number.isSafeInteger(producerMinor) || producerMinor < 0) throw new ConflictException('سهم تولیدکننده برای یکی از اقلام معتبر نیست.');
      sellerTotals.set(sellerId, (sellerTotals.get(sellerId) ?? 0) + producerMinor);
    }

    const producerTotalMinor = [...sellerTotals.values()].reduce((sum, amount) => sum + amount, 0);
    const customerSubtotalMinor = order.subtotal?.max ?? order.subtotal?.min;
    const totalMinor = order.total;
    const shippingFee = selfPickup ? 0 : Number(order.delivery?.fee ?? 0);
    const customerShippingMinor = toMinor(shippingFee);
    const driverShippingKar = selfPickup ? 0 : order.logistics?.mode === 'consolidated'
      ? Number(order.logistics.driverCostShareKar ?? shippingFee) : shippingFee;
    const driverShippingMinor = toMinor(driverShippingKar);
    const logisticsMarginMinor = customerShippingMinor - driverShippingMinor;
    if (!Number.isSafeInteger(producerTotalMinor) || !Number.isSafeInteger(customerSubtotalMinor) || !Number.isSafeInteger(totalMinor) ||
        producerTotalMinor > customerSubtotalMinor || driverShippingMinor > customerShippingMinor ||
        producerTotalMinor + customerShippingMinor > totalMinor) {
      throw new ConflictException('مجموع سهم تولیدکننده، حمل و مبلغ پرداخت‌شده با هم سازگار نیست.');
    }
    const platformMarginMinor = customerSubtotalMinor - producerTotalMinor;
    if (producerTotalMinor + platformMarginMinor + customerShippingMinor !== totalMinor ||
        driverShippingMinor + logisticsMarginMinor !== customerShippingMinor) {
      throw new ConflictException('تخصیص کارسای سفارش با مبلغ امانی تطبیق ندارد.');
    }

    const escrowAccountCode = String(payment.escrowAccountCode);
    const allocations: Array<{ accountType: string; accountId: string; amount: number }> = [];
    for (const [sellerId, amountMinor] of [...sellerTotals.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      const amount = fromMinor(amountMinor);
      if (amount <= 0) continue;
      await this.karsha.credit(sellerId, amount, {
        kind: 'sale_income', reason: 'درآمد فروش سفارش ' + order.orderNumber,
        idempotencyKey: 'order-settlement:seller:' + orderId + ':' + sellerId,
        counterAccountCode: escrowAccountCode, actor: String(actorId),
      });
      allocations.push({ accountType: 'seller', accountId: sellerId, amount: amountMinor });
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
        reason: 'سهم خدمات بازارگاه از سفارش ' + order.orderNumber,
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

    const now = new Date();
    const settlement = {
      _id: orderId, orderId, orderNumber: order.orderNumber, status: 'settled',
      customerId: String(order.memberId), driverId: selfPickup ? null : String(actorId),
      ...(selfPickup && { pickupConfirmedBy: String(actorId) }),
      currency: 'KAR', escrowAccountCode, producerTotal: producerTotalMinor,
      customerSubtotal: customerSubtotalMinor, platformMargin: platformMarginMinor,
      deliveryFee: customerShippingMinor, driverDeliveryPayout: driverShippingMinor,
      logisticsPlatformMargin: logisticsMarginMinor, total: totalMinor, allocations,
      settledAt: now, createdAt: existing?.createdAt ?? now, schemaVersion: 1,
    };
    const { _id: settlementId, ...settlementFields } = settlement;
    await this.db.collection<any>('orderSettlements').updateOne(
      { _id: orderId },
      { $set: settlementFields, $setOnInsert: { _id: settlementId } },
      { upsert: true },
    );
    await this.db.collection<any>('orderMeta').updateOne({ _id: orderId, 'payment.settlementStatus': 'held' },
      { $set: { 'payment.settlementStatus': 'settled', 'payment.settledAt': now, updatedAt: now } });
    return { orderId, status: 'settled', allocations };
  }
}
