import { ConflictException, Logger } from '@nestjs/common';
import { Connection } from 'mongoose';
import { MarketplaceAccounts } from './marketplace-account.service';

export abstract class DriverOrderBaseService {
  protected readonly logger = new Logger('MarketplaceDriverOrders');

  constructor(
    protected readonly connection: Connection,
    protected readonly accounts: MarketplaceAccounts,
  ) {}

  protected get db() { return this.connection.db!; }
  protected get orders() { return this.db.collection<any>('orders'); }

  protected async requireDriver(authorization?: string) {
    const member = await this.accounts.requireMember(authorization);
    if (!member.serviceTypes?.includes('driver') || member.driverReview?.status !== 'approved' || member.isActive === false) {
      throw new ConflictException('دسترسی راننده شما هنوز تأیید نشده است.');
    }
    return member;
  }

  protected tehranDate() {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Tehran', year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(new Date());
  }
}
