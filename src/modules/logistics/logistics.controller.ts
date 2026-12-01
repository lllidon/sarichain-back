import { BadRequestException, Body, Controller, Get, Headers, Logger, NotFoundException, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { InjectConnection } from '@nestjs/mongoose';
import { JwtService } from '@nestjs/jwt';
import { Connection, Types } from 'mongoose';
import { IsIn, IsString, Matches } from 'class-validator';
import { LogisticsEngineService } from './logistics-engine.service';

class AcceptLogisticsShipmentDto {
  @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/) loadingDate!: string;
  @IsIn(['morning', 'afternoon', 'evening']) loadingSlot!: string;
}

@ApiTags('logistics')
@ApiBearerAuth()
@Controller('logistics')
export class LogisticsController {
  private readonly logger = new Logger(LogisticsController.name);

  constructor(
    private readonly jwt: JwtService,
    private readonly engine: LogisticsEngineService,
    @InjectConnection() private readonly connection: Connection,
  ) {}

  private async claims(authorization?: string) {
    const token = /^Bearer ([^\s]+)$/i.exec(authorization ?? '')?.[1];
    if (!token) throw new NotFoundException();
    try {
      return await this.jwt.verifyAsync<{ sub?: unknown; scope?: unknown }>(token, { algorithms: ['HS256'] });
    } catch {
      throw new NotFoundException();
    }
  }

  private async requireDriver(authorization?: string) {
    const claims = await this.claims(authorization);
    if (claims.scope !== 'marketplace' || typeof claims.sub !== 'string' || !Types.ObjectId.isValid(claims.sub)) {
      throw new NotFoundException();
    }
    const driver = await this.connection.db!.collection<any>('members').findOne({
      _id: new Types.ObjectId(claims.sub), serviceTypes: 'driver',
      'driverReview.status': 'approved', isActive: { $ne: false },
    });
    if (!driver) throw new NotFoundException();
    return driver;
  }

  private async requireManagement(authorization?: string) {
    const claims = await this.claims(authorization);
    if (claims.scope !== undefined || typeof claims.sub !== 'string' || !Types.ObjectId.isValid(claims.sub)) {
      throw new NotFoundException();
    }
    const user = await this.connection.db!.collection<any>('users').findOne({
      _id: new Types.ObjectId(claims.sub), role: 'management', isActive: { $ne: false },
    });
    if (!user) throw new NotFoundException();
    return user;
  }

  @Get('driver/offers')
  async driverOffers(@Headers('authorization') authorization?: string) {
    const driver = await this.requireDriver(authorization);
    return this.engine.listDriverOffers(driver._id);
  }

  @Post('driver/shipments/:id/accept')
  async acceptShipment(@Headers('authorization') authorization: string | undefined,
    @Param('id') id: string, @Body() input: AcceptLogisticsShipmentDto) {
    const driver = await this.requireDriver(authorization);
    this.logger.log('Consolidated shipment acceptance requested: ' + id);
    return this.engine.acceptShipment(driver, id, input.loadingDate, input.loadingSlot);
  }

  @Get('admin/policy')
  async getPolicy(@Headers('authorization') authorization?: string) {
    await this.requireManagement(authorization);
    return this.engine.getPolicy();
  }

  @Patch('admin/policy')
  async updatePolicy(@Headers('authorization') authorization: string | undefined, @Body() input: Record<string, any>) {
    const actor = await this.requireManagement(authorization);
    this.logger.log('Logistics policy update requested by ' + String(actor._id));
    return this.engine.updatePolicy(input);
  }

  @Post('admin/batching/run')
  async runBatching(@Headers('authorization') authorization?: string) {
    await this.requireManagement(authorization);
    return this.engine.runBatching();
  }

  @Get('admin/shipments')
  async adminShipments(@Headers('authorization') authorization: string | undefined, @Query('status') status?: string) {
    await this.requireManagement(authorization);
    return this.engine.listAdminShipments(status);
  }
}
