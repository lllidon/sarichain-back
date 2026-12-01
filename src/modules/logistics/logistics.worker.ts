import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { LogisticsEngineService } from './logistics-engine.service';

@Injectable()
export class LogisticsWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(LogisticsWorker.name);
  private timer?: ReturnType<typeof setInterval>;
  private running = false;

  constructor(private readonly engine: LogisticsEngineService) {}

  onModuleInit() {
    this.timer = setInterval(() => void this.tick(), 60_000);
    this.timer.unref?.();
    void this.tick();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  private async tick() {
    if (this.running) return;
    this.running = true;
    try {
      const result = await this.engine.runBatching();
      if (result.created) this.logger.log('Logistics shipment batches created: ' + result.created);
    } catch (error) {
      this.logger.error('Logistics worker tick failed', error instanceof Error ? error.stack : String(error));
    } finally {
      this.running = false;
    }
  }
}
