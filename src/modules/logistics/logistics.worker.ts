import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { LogisticsEngineService } from './logistics-engine.service';

@Injectable()
export class LogisticsWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(LogisticsWorker.name);
  private timer?: ReturnType<typeof setTimeout>;
  private stopped = false;
  private running = false;

  constructor(private readonly engine: LogisticsEngineService) {}

  onModuleInit() {
    void this.scheduleNext(10_000);
  }

  onModuleDestroy() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }

  private async scheduleNext(delayMs: number) {
    if (this.stopped) return;
    this.timer = setTimeout(async () => {
      await this.tick();
      try {
        const policy = await this.engine.getPolicy();
        await this.scheduleNext(policy.aggregation.scanIntervalSeconds * 1000);
      } catch (error) {
        this.logger.error('Could not read logistics worker interval', error instanceof Error ? error.stack : String(error));
        await this.scheduleNext(60_000);
      }
    }, delayMs);
    this.timer.unref?.();
  }

  private async tick() {
    if (this.running || this.stopped) return;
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
