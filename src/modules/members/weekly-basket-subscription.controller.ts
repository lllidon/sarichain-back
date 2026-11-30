import { Body, Controller, Get, Headers, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsIn, IsInt, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import { AccessTokenGuard } from '../auth/access-token.guard';
import { AdminGuard } from '../auth/admin.guard';
import { MarketplaceAccounts } from './marketplace-account.service';
import { WeeklyBasketSubscriptionService, type WeeklySubscriptionInput } from './weekly-basket-subscription.service';

class WeeklySubscriptionDto implements WeeklySubscriptionInput {
  @IsIn(['daily', 'weekly', 'twice_weekly'])
  frequency!: 'daily' | 'weekly' | 'twice_weekly';

  @IsArray()
  @ArrayMaxSize(2)
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(7, { each: true })
  weekdays!: number[];

  @IsString()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/)
  deliveryTime!: string;

  @IsString()
  @MaxLength(80)
  addressId!: string;

  @IsIn(['economy', 'standard', 'express', 'urgent'])
  deliveryMethod!: 'economy' | 'standard' | 'express' | 'urgent';

  @IsIn(['morning', 'afternoon', 'evening'])
  deliverySlot!: 'morning' | 'afternoon' | 'evening';
}


class WeeklyOccurrenceScheduleDto {
  @IsString()
  @Matches(/^\\d{4}-\\d{2}-\\d{2}$/)
  deliveryDate!: string;

  @IsString()
  @Matches(/^([01]\\d|2[0-3]):[0-5]\\d$/)
  deliveryTime!: string;
}

@ApiTags('weekly-basket-subscription')
@ApiBearerAuth()
@Controller('web/weekly-basket/subscription')
export class WebWeeklyBasketSubscriptionController {
  constructor(
    private readonly accounts: MarketplaceAccounts,
    private readonly subscriptions: WeeklyBasketSubscriptionService,
  ) {}

  @Get()
  async read(@Headers('authorization') authorization?: string) {
    const member = await this.accounts.requireMember(authorization);
    const snapshot = await this.subscriptions.read(member._id);
    return { ...snapshot, addresses: member.deliveryAddresses ?? [] };
  }

  @Post()
  async create(@Headers('authorization') authorization: string | undefined, @Body() input: WeeklySubscriptionDto) {
    const member = await this.accounts.requireMember(authorization);
    return this.subscriptions.create(member, input);
  }

  @Patch()
  async update(@Headers('authorization') authorization: string | undefined, @Body() input: WeeklySubscriptionDto) {
    const member = await this.accounts.requireMember(authorization);
    return this.subscriptions.update(member, input);
  }

  @Post('pause')
  async pause(@Headers('authorization') authorization?: string) {
    const member = await this.accounts.requireMember(authorization);
    return this.subscriptions.pause(member._id);
  }

  @Post('resume')
  async resume(@Headers('authorization') authorization?: string) {
    const member = await this.accounts.requireMember(authorization);
    return this.subscriptions.resume(member);
  }

  @Post('cancel')
  async cancel(@Headers('authorization') authorization?: string) {
    const member = await this.accounts.requireMember(authorization);
    return this.subscriptions.cancel(member._id);
  }

  @Post('occurrences/:id/cancel')
  async cancelOccurrence(@Headers('authorization') authorization: string | undefined, @Param('id') id: string) {
    const member = await this.accounts.requireMember(authorization);
    return this.subscriptions.cancelOccurrence(member._id, id);
  }
}

@ApiTags('organization-weekly-baskets')
@ApiBearerAuth()
@UseGuards(AccessTokenGuard, AdminGuard)
@Controller('organization/weekly-baskets')
export class OrganizationWeeklyBasketsController {
  constructor(private readonly subscriptions: WeeklyBasketSubscriptionService) {}

  @Get('summary')
  summary() {
    return this.subscriptions.adminSummary();
  }

  @Get('subscriptions')
  subscriptionsList(@Query() query: Record<string, unknown>) {
    return this.subscriptions.adminList(query);
  }

  @Get('occurrences')
  occurrences(@Query() query: Record<string, unknown>) {
    return this.subscriptions.adminOccurrences(query);
  }


  @Patch('occurrences/:id/schedule')
  rescheduleOccurrence(@Param('id') id: string, @Body() input: WeeklyOccurrenceScheduleDto) {
    return this.subscriptions.adminRescheduleOccurrence(id, input.deliveryDate, input.deliveryTime);
  }

  @Get('aggregation')
  aggregation(@Query('date') date = '') {
    return this.subscriptions.adminAggregation(date);
  }
}
