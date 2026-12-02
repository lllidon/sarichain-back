import { Connection } from 'mongoose';
import { StringIdDocument } from './visitor-tracking.types';

export abstract class VisitorTrackingBaseService {
  constructor(protected readonly connection: Connection) {}

  protected get db() { return this.connection.db!; }
  protected get visitors() { return this.db.collection<StringIdDocument>('visitor_profiles'); }
  protected get sessions() { return this.db.collection<StringIdDocument>('web_sessions'); }
  protected get events() { return this.db.collection<StringIdDocument>('activity_events'); }
  protected get audit() { return this.db.collection('audit_logs'); }
}
