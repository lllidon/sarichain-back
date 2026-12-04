import { Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';
import { randomUUID } from 'node:crypto';
import { OrderPersistenceBaseService } from './order-persistence.base';

@Injectable()
export class OrderPersistenceQueryService extends OrderPersistenceBaseService {
  constructor(@InjectConnection() connection: Connection) { super(connection); }

  async list(memberId: Types.ObjectId, page: number, limit: number, status?: string) {
    await this.ensureIndexes();
    const orders = this.db.collection<any>('orders');
    const allOrdersFilter = { memberId, status: { $ne: 'creating' } };
    const filter: Record<string, any> = { ...allOrdersFilter };
    if (status === 'current') filter.status = { $nin: ['creating', 'completed', 'returned', 'refunded', 'cancelled', 'canceled'] };
    else if (status === 'completed') filter.status = 'completed';
    else if (status === 'returned') filter.status = { $in: ['returned', 'refunded'] };
    else if (status === 'cancelled') filter.status = { $in: ['cancelled', 'canceled'] };
    const [headers, total, grouped] = await Promise.all([
      orders.find(filter, { projection: { signature: 0, memberId: 0 } })
        .sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).toArray(),
      orders.countDocuments(filter),
      orders.aggregate([
        { $match: allOrdersFilter },
        { $group: { _id: '$status', count: { $sum: 1 } } },
      ]).toArray(),
    ]);
    const ids = headers.map(order => String(order._id));
    const lines = ids.length ? await this.db.collection<any>('orderItems')
      .find({ orderId: { $in: ids } }).sort({ orderId: 1, lineNumber: 1 }).toArray() : [];
    const productIds = [...new Set(lines.map(line => String(line.productId)).filter(id => Types.ObjectId.isValid(id)))];
    const products = productIds.length ? await this.db.collection<any>('products')
      .find({ _id: { $in: productIds.map(id => new Types.ObjectId(id)) } },
        { projection: { name: 1, imageUrl: 1, thumbnailUrl: 1, gallery: 1, sku: 1, saleUnit: 1 } }).toArray() : [];
    const productById = new Map(products.map(product => [String(product._id), product]));
    const byOrder = new Map<string, any[]>();
    for (const line of lines) {
      const key = String(line.orderId);
      const group = byOrder.get(key) ?? [];
      const product = productById.get(String(line.productId));
      const { producerUnitPrice, producerLineSubtotal, ...customerLine } = line;
      group.push({
        ...customerLine,
        image: product?.thumbnailUrl || product?.imageUrl || product?.gallery?.[0] || null,
        sku: product?.sku || null,
        unitPrice: { min: line.unitPrice.min / 1_000_000, max: line.unitPrice.max / 1_000_000 },
        lineSubtotal: { min: line.lineSubtotal.min / 1_000_000, max: line.lineSubtotal.max / 1_000_000 },
      });
      byOrder.set(key, group);
    }
    const counts = grouped.reduce((result, row) => {
      result[row._id] = row.count;
      return result;
    }, {} as Record<string, number>);
    const terminal = new Set(['creating', 'completed', 'returned', 'refunded', 'cancelled', 'canceled']);
    const current = Object.entries(counts).reduce((sum, [key, value]) => sum + (terminal.has(key) ? 0 : value), 0);
    await this.db.collection<any>('orderListDiagnostics').insertOne({
      queryId: randomUUID(), memberId, status: status ?? 'all', page, limit,
      returnedCount: headers.length, total,
      returnedOrderNumbers: headers.map(order => order.orderNumber).filter((value): value is string => typeof value === 'string'),
      statusCounts: counts, queriedAt: new Date(),
    }).catch(error => {
      console.error('[order-list-trace] failed to persist list diagnostic:', error?.message ?? error);
    });
    return {
      items: headers.map(order => {
        const { producerSubtotal, delivery, ...customerOrder } = order;
        const customerDelivery = delivery ? { ...delivery } : delivery;
        if (customerDelivery) {
          delete customerDelivery.driverId;
          delete customerDelivery.confirmationCodeHash;
          delete customerDelivery.confirmationAttempts;
          delete customerDelivery.lastConfirmationAttemptAt;
          if (order.status !== 'in_transit') delete customerDelivery.confirmationCode;
        }
        return {
          ...customerOrder, delivery: customerDelivery, total: order.total / 1_000_000,
          subtotal: { min: order.subtotal.min / 1_000_000, max: order.subtotal.max / 1_000_000 },
          price: { min: order.price.min / 1_000_000, max: order.price.max / 1_000_000 },
          items: byOrder.get(String(order._id)) ?? [],
        };
      }),
      counts: {
        current, completed: counts.completed || 0,
        returned: (counts.returned || 0) + (counts.refunded || 0),
        cancelled: (counts.cancelled || 0) + (counts.canceled || 0),
        total,
      },
      total, page, limit,
    };
  }

  async diagnostics(memberId: Types.ObjectId) {
    await this.ensureIndexes();
    const actorFilter = {
      $or: [{ 'actor.id': memberId }, { 'actor.id': memberId.toString() }],
      'actor.type': 'member',
    };
    const [logs, latestOrders, lastListQuery] = await Promise.all([
      this.db.collection<any>('orderProcessingLogs')
        .find(actorFilter).sort({ occurredAt: -1, _id: -1 }).limit(200).toArray(),
      this.db.collection<any>('orders')
        .find({ memberId }, { projection: { orderNumber: 1, status: 1, createdAt: 1, updatedAt: 1 } })
        .sort({ createdAt: -1, _id: -1 }).limit(8).toArray(),
      this.db.collection<any>('orderListDiagnostics')
        .findOne({ memberId }, { sort: { queriedAt: -1 } }),
    ]);

    const groups = new Map<string, any[]>();
    for (const log of logs) {
      const key = String(log.correlationId || log.orderId || 'unknown');
      const group = groups.get(key) ?? [];
      group.push(log);
      groups.set(key, group);
    }
    const orderIds = [...new Set(logs.map(log => String(log.orderId || ''))
      .filter(id => /^[a-f\\d]{64}$/i.test(id)))];
    const persistedOrders = orderIds.length
      ? await this.db.collection<any>('orders').find(
          { _id: { $in: orderIds }, memberId },
          { projection: { orderNumber: 1, status: 1, createdAt: 1, updatedAt: 1 } },
        ).toArray()
      : [];
    const orderById = new Map(persistedOrders.map(order => [String(order._id), order]));
    const attempts = [...groups.values()].map(group => {
      const chronological = [...group].sort((a, b) =>
        new Date(a.occurredAt || 0).getTime() - new Date(b.occurredAt || 0).getTime());
      const first = chronological[0];
      const last = chronological[chronological.length - 1];
      const order = orderById.get(String(first.orderId || ''));
      const failed = [...chronological].reverse().find(log => log.status === 'failed');
      return {
        orderNumber: order?.orderNumber ?? null,
        orderStatus: order?.status ?? null,
        state: failed ? 'failed' : order ? 'saved' : 'in_progress',
        startedAt: first.occurredAt,
        lastEventAt: last.occurredAt,
        error: failed?.error ?? null,
        stages: chronological.slice(-20).map(log => ({
          stage: String(log.stage || 'unknown'),
          status: String(log.status || 'unknown'),
          occurredAt: log.occurredAt,
          error: log.status === 'failed' ? log.error ?? null : null,
        })),
      };
    }).sort((a, b) =>
      new Date(b.lastEventAt || 0).getTime() - new Date(a.lastEventAt || 0).getTime()
    ).slice(0, 8);

    return {
      attempts,
      latestOrders: latestOrders.map(order => ({
        orderNumber: order.orderNumber ?? null,
        status: order.status ?? 'unknown',
        createdAt: order.createdAt,
        updatedAt: order.updatedAt,
      })),
      lastListQuery: lastListQuery ? {
        status: lastListQuery.status,
        page: lastListQuery.page,
        limit: lastListQuery.limit,
        returnedCount: lastListQuery.returnedCount,
        total: lastListQuery.total,
        returnedOrderNumbers: lastListQuery.returnedOrderNumbers ?? [],
        statusCounts: lastListQuery.statusCounts ?? {},
        queriedAt: lastListQuery.queriedAt,
      } : null,
    };
  }

  async getOrder(memberId: Types.ObjectId, orderId: string) {
    await this.ensureIndexes();
    const order = await this.db.collection<any>('orders').findOne({ _id: orderId, memberId },
      { projection: { signature: 0, memberId: 0 } });
    if (!order) return null;
    const [lines, meta, events, fulfillmentEvents, logs] = await Promise.all([
      this.db.collection<any>('orderItems').find({ orderId }).sort({ lineNumber: 1 }).toArray(),
      this.db.collection<any>('orderMeta').findOne({ _id: orderId }),
      this.db.collection<any>('orderEvents').find({ orderId }).sort({ occurredAt: 1, _id: 1 }).toArray(),
      this.db.collection<any>('sellerOrderFulfillmentEvents').find({ orderId }).sort({ occurredAt: 1, _id: 1 }).toArray(),
      this.db.collection<any>('orderProcessingLogs').find({ orderId, status: 'succeeded' })
        .sort({ occurredAt: 1, _id: 1 }).toArray(),
    ]);
    const productIds = [...new Set(lines.map(line => String(line.productId)).filter(id => Types.ObjectId.isValid(id)))];
    const products = productIds.length ? await this.db.collection<any>('products')
      .find({ _id: { $in: productIds.map(id => new Types.ObjectId(id)) } },
        { projection: { name: 1, imageUrl: 1, thumbnailUrl: 1, gallery: 1, sku: 1, saleUnit: 1, description: 1, options: 1 } }).toArray() : [];
    const productById = new Map(products.map(product => [String(product._id), product]));
    const items = lines.map(line => {
      const product = productById.get(String(line.productId));
      const { producerUnitPrice, producerLineSubtotal, ...customerLine } = line;
      return {
        ...customerLine,
        image: product?.thumbnailUrl || product?.imageUrl || product?.gallery?.[0] || null,
        sku: product?.sku || null,
        specifications: product?.options || [],
        unitPrice: { min: line.unitPrice.min / 1_000_000, max: line.unitPrice.max / 1_000_000 },
        lineSubtotal: { min: line.lineSubtotal.min / 1_000_000, max: line.lineSubtotal.max / 1_000_000 },
      };
    });
    const { producerSubtotal, delivery, ...customerOrder } = order;
    const customerDelivery = delivery ? (({
      driverId, confirmationCodeHash, confirmationAttempts, lastConfirmationAttemptAt, ...safeDelivery
    }) => safeDelivery)(delivery) : delivery;
    if (customerDelivery && order.status !== 'in_transit') delete customerDelivery.confirmationCode;
    const asMoney = (range: any) => range ? { min: range.min / 1_000_000, max: range.max / 1_000_000 } : undefined;
    const customerMeta = meta ? {
      ...meta,
      payment: meta.payment ? {
        method: meta.payment.method, status: meta.payment.status, currency: meta.payment.currency,
        paidAt: meta.payment.paidAt, settlementStatus: meta.payment.settlementStatus,
        settledAt: meta.payment.settledAt, refundedAt: meta.payment.refundedAt,
      } : meta.payment,
    } : meta;
    return {
      ...customerOrder,
      delivery: customerDelivery,
      total: order.total / 1_000_000,
      subtotal: asMoney(order.subtotal),
      price: asMoney(order.price),
      items, meta: customerMeta,
      events: [
        ...events.map(event => ({ type: event.type, fromStatus: event.fromStatus, toStatus: event.toStatus, occurredAt: event.occurredAt, payload: event.payload })),
        ...fulfillmentEvents.map(event => ({ type: 'seller.fulfillment_status_changed', fromStatus: event.fromStatus,
          toStatus: event.toStatus, occurredAt: event.occurredAt, payload: { sellerId: event.sellerId, actorId: event.actorId } })),
      ].sort((a, b) => new Date(a.occurredAt || 0).getTime() - new Date(b.occurredAt || 0).getTime()),
      timeline: logs.map(log => ({ stage: log.stage, occurredAt: log.occurredAt, details: log.details })),
    };
  }
}
