import { Global, Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { LogisticsController } from './logistics.controller';
import { LogisticsEngineService } from './logistics-engine.service';
import { LogisticsWorker } from './logistics.worker';

@Global()
@Module({
  imports: [AuthModule],
  controllers: [LogisticsController],
  providers: [LogisticsEngineService, LogisticsWorker],
  exports: [LogisticsEngineService],
})
export class LogisticsModule {}
