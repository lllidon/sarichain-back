import { ConflictException, Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection } from 'mongoose';
import { KarshaLedgerService } from './karsha-ledger.service';
import { OrderPersistenceService } from './order-persistence.service';
import { WebOrderDto } from './dto/web-order.dto';
import { PreparedWebCheckout } from './web-order-checkout.types';

@Injectable()
export class WebOrderCheckoutPaymentService {
  constructor(
    private readonly karsha: KarshaLedgerService,
    private readonly orderPersistence: OrderPersistenceService,
    @InjectConnection() private readonly connection: Connection,
  ) {}

  async persist(member: any, prepared: PreparedWebCheckout, input: WebOrderDto) {
    const { id, total, items, subtotal, producerSubtotal, price, delivery, fromCart } = prepared;
    const escrowAccountCode = 'marketplace_order_escrow:' + id;
    await this.karsha.debit(member.id, total!, {
      type: 'purchase', reason: 'پرداخت و نگهداری اعتبار سفارش ' + id,
      idempotencyKey: 'order-payment:' + id, counterAccountCode: escrowAccountCode,
    });
    let saved: any;
    try {
      saved = await this.orderPersistence.create({
        id, memberId: member._id, customerPhone: member.phone, signature: prepared.signature,
        items: items!, subtotal: subtotal!, producerSubtotal: producerSubtotal!, price: price!, total: total!, currency: 'KAR',
        ...(delivery && { delivery }),
        payment: { method: 'karsha', status: 'paid', escrowAccountCode, paidAt: new Date() },
        source: { channel: 'web', requestId: input.requestId, ...(fromCart && { cartRevision: input.cartRevision }) },
      });
    } catch (persistenceError) {
      let refundFailed = false;
      try {
        await this.karsha.credit(member.id, total!, {
          kind: 'purchase_refund', reason: 'بازگشت خودکار اعتبار سفارش ثبت‌نشده ' + id,
          idempotencyKey: 'order-refund:creation-failed:' + id, counterAccountCode: escrowAccountCode,
        });
      } catch {
        refundFailed = true;
      }
      await this.connection.db!.collection<any>('orders').updateOne({ _id: id, status: { $in: ['creating', 'pending'] } },
        { $set: { status: 'cancelled', updatedAt: new Date() } }).catch(() => undefined);
      await this.connection.db!.collection<any>('orderMeta').updateOne({ _id: id },
        { $set: {
          'payment.status': refundFailed ? 'refund_pending' : 'refunded',
          'payment.settlementStatus': refundFailed ? 'refund_pending' : 'refunded',
          'payment.refundAttemptedAt': new Date(), updatedAt: new Date(),
        }, $setOnInsert: { orderId: id, createdAt: new Date() } }, { upsert: true }).catch(() => undefined);
      if (refundFailed) {
        throw new ConflictException('سفارش ثبت نشد و بازگشت کارسا نیازمند بررسی پشتیبانی است.');
      }
      throw persistenceError;
    }
    await this.orderPersistence.recordWorkflowLog({ orderId: id, stage: 'checkout.order.persisted', status: 'succeeded', actorId: member._id, correlationId: input.requestId, details: { status: saved.status } });
    return saved;
  }
}
