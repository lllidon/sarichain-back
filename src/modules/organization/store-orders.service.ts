import { Injectable } from '@nestjs/common';
import { AccessRequest } from '../auth/access';
import { StoreOrderUpdateDto, SaveStoreOrderBoardConfigDto } from './dto/store-order.dto';
import { StoreOrdersCommandService } from './store-orders-command.service';
import { StoreOrdersQueryService } from './store-orders-query.service';

@Injectable()
export class StoreOrdersService {
  constructor(
    private readonly queries: StoreOrdersQueryService,
    private readonly commands: StoreOrdersCommandService,
  ) {}

  getBoardConfig() { return this.queries.getBoardConfig(); }
  saveBoardConfig(input: SaveStoreOrderBoardConfigDto) { return this.commands.saveBoardConfig(input); }
  list(query: Record<string, unknown>) { return this.queries.list(query); }
  detail(id: string) { return this.queries.detail(id); }
  update(id: string, input: StoreOrderUpdateDto, request: AccessRequest) { return this.commands.update(id, input, request); }
}
