import { TrackingEventName } from './visitor-tracking.constants';

export type StringIdDocument = { _id: string; [key: string]: any };

export type TrackingEventInput = {
  eventId: string;
  visitorId: string;
  sessionId: string;
  eventName: TrackingEventName;
  occurredAt?: string;
  pagePath?: string;
  durationMs?: number;
  properties?: Record<string, unknown>;
};

export type TrackingListQuery = { page?: string; limit?: string; search?: string };
