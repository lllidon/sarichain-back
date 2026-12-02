import { ConflictException } from '@nestjs/common';
import { fromMinor, roundKar, toMinor } from './logistics-calculations';

export function allocateDriverCost(items: Array<{ orderId: string; feeKar: number; weightKg: number }>, totalCostKar: number) {
    let remaining = toMinor(totalCostKar);
    const allocations = new Map<string, number>();
    let active = [...items];
    while (active.length && remaining > 0) {
      const totalWeight = active.reduce((sum, item) => sum + Math.max(item.weightKg, 0.000001), 0);
      const capped = active.filter(item => Math.floor(remaining * item.weightKg / totalWeight) >= toMinor(item.feeKar));
      if (capped.length) {
        for (const item of capped) {
          const cap = toMinor(item.feeKar);
          allocations.set(item.orderId, cap);
          remaining -= cap;
        }
        const ids = new Set(capped.map(item => item.orderId));
        active = active.filter(item => !ids.has(item.orderId));
        continue;
      }
      let assigned = 0;
      active.forEach((item, index) => {
        const amount = index === active.length - 1
          ? remaining - assigned
          : Math.floor(remaining * Math.max(item.weightKg, 0.000001) / totalWeight);
        allocations.set(item.orderId, amount);
        assigned += amount;
      });
      remaining = 0;
    }
    if (remaining > 0) throw new ConflictException('هزینه حمل تجمیعی قابل تخصیص نیست.');
    return items.map(item => {
      const driverCostKar = fromMinor(allocations.get(item.orderId) ?? 0);
      return {
        orderId: item.orderId, customerFreightKar: item.feeKar,
        driverCostShareKar: driverCostKar, platformLogisticsMarginKar: roundKar(item.feeKar - driverCostKar),
      };
    });
  }
