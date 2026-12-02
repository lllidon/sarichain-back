import { Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';
import { textOf } from './calculations/logistics-calculations';
import { Cargo, LogisticsPolicy, LogisticsVehicleMode, LogisticsVehicleType, VehicleMatch } from './logistics.types';

@Injectable()
export class LogisticsVehicleMatcherService {
  constructor(@InjectConnection() private readonly connection: Connection) {}

  private get members() { return this.connection.db!.collection<any>('members'); }
  private get vehicles() { return this.connection.db!.collection<any>('member_vehicles'); }

  async getDriverVehicleType(driverId: Types.ObjectId): Promise<string> {
    const member = await this.members.findOne({ _id: driverId }, { projection: { vehicle: 1 } });
    const vehicle = await this.vehicles.findOne({ memberId: driverId });
    return String((vehicle ?? member?.vehicle)?.type ?? '');
  }

  async vehicleFor(driverId: Types.ObjectId, cargo: Pick<Cargo, 'billableWeightKg' | 'volumeM3' | 'pickups' | 'destination' | 'destinationText' | 'pickupText'> & { dropoffCount?: number; refrigerated?: boolean; fragile?: boolean },
    policy: LogisticsPolicy, mode: LogisticsVehicleMode): Promise<VehicleMatch | null> {
    const member = await this.members.findOne({ _id: driverId, serviceTypes: 'driver', 'driverReview.status': 'approved', isActive: { $ne: false } },
      { projection: { serviceArea: 1, vehicle: 1, fullName: 1, organization: 1 } });
    if (!member) return null;
    const vehicle = await this.vehicles.findOne({ memberId: driverId });
    const profile = vehicle ?? member.vehicle;
    if (!profile || !policy.vehicleRules[profile.type as LogisticsVehicleType]) return null;
    const type = profile.type as LogisticsVehicleType;
    const rule = policy.vehicleRules[type];
    if (mode === 'single' && !rule.allowSingleOrder) return null;
    if (mode === 'consolidated' && !rule.allowConsolidated) return null;
    if (cargo.refrigerated && (!rule.supportsRefrigeration ||
        !/(یخچال|سردخانه|refrigerat|cold)/i.test(String(profile.bodyType ?? '')))) return null;
    if (cargo.fragile && !rule.supportsFragile) return null;
    const capacityKg = Number(profile.capacityKg);
    const capacityM3 = Number(profile.capacityM3 ?? rule.defaultCapacityM3);
    if (!Number.isFinite(capacityKg) || capacityKg <= 0 || !Number.isFinite(capacityM3) || capacityM3 <= 0) return null;
    if (cargo.billableWeightKg > capacityKg || cargo.volumeM3 > capacityM3 ||
        cargo.billableWeightKg < rule.minBillableWeightKg ||
        cargo.billableWeightKg / capacityKg < rule.minFillRatio ||
        cargo.pickups.length + (cargo.dropoffCount ?? 1) > rule.maxStops) return null;
    const serviceArea = textOf(member.serviceArea);
    if (serviceArea && !/کل کشور|سراسری|ایران|همه|تمام/.test(serviceArea)) {
      const routeText = textOf(cargo.destinationText + ' ' + cargo.pickupText);
      const tokens = serviceArea.split(/[،,؛;\s]+/).filter((part: string) => part.length > 2 && !['استان', 'شهرستان', 'شهر'].includes(part));
      if (tokens.length && !tokens.some((part: string) => routeText.includes(part))) return null;
    }
    return {
      vehicleType: type, model: String(profile.model ?? profile.bodyType ?? type),
      capacityKg, capacityM3, plate: profile.plate,
    };
  }
}
