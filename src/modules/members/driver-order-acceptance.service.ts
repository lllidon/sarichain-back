import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection } from 'mongoose';
import { MarketplaceAccounts } from './marketplace-account.service';
import { LogisticsEngineService } from '../logistics/logistics-engine.service';
import { DriverScheduleDto } from './dto/driver-order.dto';
import { DriverOrderBaseService } from './driver-order.base';

@Injectable()
export class DriverOrderAcceptanceService extends DriverOrderBaseService {
  constructor(
    @InjectConnection() connection: Connection,
    accounts: MarketplaceAccounts,
    private readonly logistics: LogisticsEngineService,
  ) { super(connection, accounts); }

  async accept(authorization: string | undefined, orderId: string, input: DriverScheduleDto) {
    this.logger.log(`Driver order acceptance request received: ${orderId}`);
    const driver = await this.requireDriver(authorization);
    if (!/^[a-f0-9]{64}$/i.test(orderId)) throw new NotFoundException('سفارش پیدا نشد.');
    const parsedLoadingDate = new Date(input.loadingDate + 'T00:00:00Z');
    if (Number.isNaN(parsedLoadingDate.getTime()) || parsedLoadingDate.toISOString().slice(0, 10) !== input.loadingDate) {
      throw new BadRequestException('تاریخ بارگیری معتبر نیست.');
    }
    if (input.loadingDate < this.tehranDate()) throw new BadRequestException('تاریخ بارگیری نمی‌تواند در گذشته باشد.');
    const match = await this.logistics.assertSingleOrderEligible(driver._id, orderId);
    const payment = await this.db.collection<any>('orderMeta').findOne({ _id: orderId,
      'payment.status': 'paid', 'payment.settlementStatus': 'held', 'payment.escrowAccountCode': { $type: 'string' } });
    if (!payment) throw new ConflictException('اعتبار امانی سفارش برای واگذاری حمل آماده نیست.');
    const now = new Date();
    const result = await this.orders.updateOne(
      { _id: orderId, status: 'ready_for_pickup', 'delivery.driverId': { $exists: false } },
      { $set: {
        status: 'driver_assigned', 'delivery.driverId': driver._id,
        'delivery.driverName': driver.organization || driver.fullName,
        'delivery.loadingDate': input.loadingDate, 'delivery.loadingSlot': input.loadingSlot,
        'delivery.driverAcceptedAt': now,
        'logistics.mode': 'single', 'logistics.vehicleType': match.vehicleType,
        'logistics.chargeableWeightKg': match.cargo.billableWeightKg,
        'logistics.policyVersion': (await this.logistics.getPolicy()).version,
        updatedAt: now,
      } },
    );
    let idempotent = false;
    if (!result.modifiedCount) {
      const current = await this.orders.findOne({ _id: orderId, 'delivery.driverId': driver._id });
      if (current?.status !== 'driver_assigned' || current.delivery?.loadingDate !== input.loadingDate ||
          current.delivery?.loadingSlot !== input.loadingSlot) {
        throw new ConflictException('این سفارش دیگر برای پذیرش در دسترس نیست.');
      }
      idempotent = true;
    }
    await this.db.collection<any>('orderMeta').updateOne({ _id: orderId },
      { $set: { 'shipping.status': 'driver_assigned', 'shipping.driverId': String(driver._id), updatedAt: now } });
    await this.db.collection<any>('orderEvents').updateOne(
      { _id: orderId + ':driver-assigned' },
      { $setOnInsert: { orderId, type: 'delivery.driver_assigned',
        fromStatus: 'ready_for_pickup', toStatus: 'driver_assigned', actorId: driver._id,
        actorType: 'driver', occurredAt: now, payload: { loadingDate: input.loadingDate, loadingSlot: input.loadingSlot }, schemaVersion: 1 } },
      { upsert: true },
    );
    this.logger.log(`Driver order accepted: ${orderId}; idempotent=${idempotent}`);
    return { orderId, status: 'driver_assigned', loadingDate: input.loadingDate, loadingSlot: input.loadingSlot, idempotent };
  }
}
