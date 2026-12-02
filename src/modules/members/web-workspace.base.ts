import { Connection } from 'mongoose';

export abstract class WebWorkspaceBaseService {
  constructor(protected readonly connection: Connection) {}

  protected get db() { return this.connection.db!; }
  protected get entries() { return this.db.collection('web_workspace_entries'); }
  protected get vehicles() { return this.db.collection('member_vehicles'); }
}
