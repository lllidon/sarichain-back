import { Connection, Model, Types } from 'mongoose';
import { randomUUID } from 'node:crypto';
import { LocationsService } from '../locations/locations.service';
import { Branch, Profile } from '../organization/organization.schemas';
import { User } from '../auth/schemas/user.schema';
import { MarketplaceMember, MemberPhone } from './member.schemas';
import { MemberGroup } from './member-types';

export type MemberRecord = User | MarketplaceMember;
export const externalRoleFilter = {
  [MemberGroup.Customers]: { customerType: { $exists: true } },
  [MemberGroup.Producers]: { producerType: { $exists: true, $ne: '' } },
  [MemberGroup.Services]: { 'serviceTypes.0': { $exists: true } },
};
export const duplicate = (error: unknown) => typeof error === 'object' && error !== null && 'code' in error && error.code === 11000;

export abstract class MembersBaseService {
  protected readonly models: Record<MemberGroup, Model<MemberRecord>>;

  constructor(
    protected readonly users: Model<User>,
    protected readonly marketplace: Model<MarketplaceMember>,
    protected readonly phones: Model<MemberPhone>,
    protected readonly branches: Model<Branch>,
    protected readonly profiles: Model<Profile>,
    protected readonly locations: LocationsService,
    protected readonly connection: Connection,
  ) {
    this.models = {
      [MemberGroup.Users]: users as Model<MemberRecord>,
      [MemberGroup.Customers]: marketplace as Model<MemberRecord>,
      [MemberGroup.Producers]: marketplace as Model<MemberRecord>,
      [MemberGroup.Services]: marketplace as Model<MemberRecord>,
    };
  }

  protected async writeMemberAudit(
    eventName: 'member_created' | 'member_updated',
    targetId: string,
    actor: string | undefined,
    group: MemberGroup,
    data: Record<string, unknown>,
  ) {
    const now = new Date();
    const changedFields = Object.keys(data).filter(field => field !== 'passwordHash');
    try {
      await this.connection.db!.collection('audit_logs').insertOne({
        eventId: randomUUID(), eventName,
        actorType: actor ? 'panel_user' : 'system',
        ...(actor && { actorId: actor }),
        targetType: group === MemberGroup.Users ? 'panel_user' : 'marketplace_member',
        targetId, occurredAt: now, createdAt: now,
        metadata: { memberGroup: group, changedFields, passwordChanged: Object.hasOwn(data, 'passwordHash') },
      });
    } catch { /* Member CRUD must not fail if audit storage is temporarily unavailable. */ }
  }
}
