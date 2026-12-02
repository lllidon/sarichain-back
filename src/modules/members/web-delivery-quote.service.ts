import { Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection } from 'mongoose';
import { DeliveryQuoteRequestDto } from './dto/web-order.dto';
import { deliveryOptions, quoteBasketDelivery, selfPickupDeliveryOption } from './web-delivery';

@Injectable()
export class WebDeliveryQuoteService {
  constructor(@InjectConnection() private readonly connection: Connection) {}

  options() { return { methods: [...deliveryOptions(), selfPickupDeliveryOption()] }; }

  async quote(input: DeliveryQuoteRequestDto) {
    const methods = await quoteBasketDelivery(this.connection.db!, input.items, input.destination);
    return { methods };
  }
}
