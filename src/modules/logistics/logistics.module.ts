import { Global, Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { LogisticsController } from './logistics.controller';
import { LogisticsBatchService } from './logistics-batch.service';
import { LogisticsCargoService } from './logistics-cargo.service';
import { LogisticsBatchingService } from './logistics-batching.service';
import { LogisticsDriverOffersService } from './logistics-driver-offers.service';
import { LogisticsEngineService } from './logistics-engine.service';
import { LogisticsShipmentLifecycleService } from './logistics-shipment-lifecycle.service';
import { LogisticsPolicyService } from './logistics-policy.service';
import { LogisticsVehicleMatcherService } from './logistics-vehicle-matcher.service';
import { LogisticsWorker } from './logistics.worker';

@Global()
@Module({
  imports: [AuthModule],
  controllers: [LogisticsController],
  providers: [LogisticsEngineService, LogisticsWorker, LogisticsPolicyService, LogisticsCargoService, LogisticsVehicleMatcherService, LogisticsBatchService, LogisticsDriverOffersService, LogisticsBatchingService, LogisticsShipmentLifecycleService],
  exports: [LogisticsEngineService],
})
export class LogisticsModule {}
