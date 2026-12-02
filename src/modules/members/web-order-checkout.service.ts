import { Injectable } from '@nestjs/common';
import { OrderPersistenceService } from './order-persistence.service';
import { WebOrderDto } from './dto/web-order.dto';
import { WebOrderCheckoutPaymentService } from './web-order-checkout-payment.service';
import { WebOrderCheckoutPreparationService } from './web-order-checkout-preparation.service';
import { WebOrderCheckoutTrackingService } from './web-order-checkout-tracking.service';

@Injectable()
export class WebOrderCheckoutService {
  constructor(
    private readonly preparation: WebOrderCheckoutPreparationService,
    private readonly payment: WebOrderCheckoutPaymentService,
    private readonly tracking: WebOrderCheckoutTrackingService,
    private readonly orderPersistence: OrderPersistenceService,
  ) {}

  async create(member: any, visitorId: string | undefined, sessionId: string | undefined, input: WebOrderDto) {
    let workflowOrderId = 'request:' + input.requestId;
    try {
      const context = this.preparation.createRequestContext(member, input);
      workflowOrderId = context.id;
      const prepared = await this.preparation.prepare(member, input, context);
      if (prepared.existing) {
        await this.tracking.clearCart(member, input, prepared);
        return prepared.existing;
      }
      const saved = await this.payment.persist(member, prepared, input);
      await this.tracking.recordOrderCreated(member, visitorId, sessionId, prepared);
      await this.tracking.clearCart(member, input, prepared);
      return saved;
    } catch (error: any) {
      await this.orderPersistence.recordWorkflowLog({
        orderId: workflowOrderId, stage: 'checkout.failed', status: 'failed',
        actorId: member._id, correlationId: input.requestId,
        error: String(error?.message ?? error),
      }).catch(() => undefined);
      throw error;
    }
  }
}
