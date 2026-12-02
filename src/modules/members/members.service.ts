import { Injectable } from '@nestjs/common';
import type { AccessContext } from '../auth/access';
import { CatalogQueryDto } from '../catalog/catalog-query.dto';
import { MemberDto } from './member.dto';
import { MemberGroup } from './member-types';
import { MemberDirectoryService } from './member-directory.service';
import { MemberMutationService } from './member-mutation.service';

@Injectable()
export class MembersService {
  constructor(
    private readonly directory: MemberDirectoryService,
    private readonly mutation: MemberMutationService,
  ) {}

  list(group: MemberGroup, query: CatalogQueryDto, access: AccessContext) { return this.directory.list(group, query, access); }
  seedOrganization(password: string) { return this.directory.seedOrganization(password); }
  seedMarketplace() { return this.directory.seedMarketplace(); }
  save(group: MemberGroup, input: MemberDto, id?: string, actor?: string, legacy = false, access?: AccessContext) {
    return this.mutation.save(group, input, id, actor, legacy, access);
  }
}
