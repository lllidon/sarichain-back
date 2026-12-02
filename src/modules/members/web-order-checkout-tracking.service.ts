import { Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection } from 'mongoose';
import { randomUUID } from 'node:crypto';
import { CartService } from '../cart/cart.service';
import { OrderPersistenceService } from './order-persistence.service';
import { WebOrderDto } from './dto/web-order.dto';
import { PreparedWebCheckout } from './web-order-checkout.types';
import { StringIdDocument } from './web-order.types';

@Injectable()
export class WebOrderCheckoutTrackingService {
  constructor(
    private readonly cart: CartService,
    private readonly orderPersistence: OrderPersistenceService,
    @InjectConnection() private readonly connection: Connection,
  ) {}

  async recordOrderCreated(member: any, visitorId: string | undefined, sessionId: string | undefined, prepared: PreparedWebCheckout) {
    if (!visitorId || !sessionId ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(visitorId) ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(sessionId)) return;
    const session = await this.connection.db!.collection<StringIdDocument>('web_sessions').findOne({
      _id: sessionId, visitorId, memberId: member._id.toString(), actorType: 'member',
    });
    if (!session) return;
    const occurredAt = new Date();
    await this.connection.db!.collection<StringIdDocument>('activity_events').insertOne({
      _id: randomUUID(), eventId: randomUUID(), schemaVersion: 1, eventName: 'order_created',
      visitorId, sessionId, memberId: member._id.toString(),
      occurredAt, receivedAt: occurredAt, createdAt: occurredAt,
      properties: { orderId: prepared.id, cartType: prepared.fromCart ? 'regular' : 'direct', itemCount: prepared.items?.length ?? 0 },
    }).catch(() => undefined);
  }

  async clearCart(member: any, input: WebOrderDto, prepared: PreparedWebCheckout) {
    if (!prepared.fromCart) return;
    await this.cart.clear(member._id, input.cartRevision);
    await this.orderPersistence.recordWorkflowLog({ orderId: prepared.id, stage: 'checkout.cart.cleared', status: 'succeeded', actorId: member._id, correlationId: input.requestId });
  }
}
