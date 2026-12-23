import { logStructured } from '../logger';
import { redactReference } from './stateUpdateTrace';

/**
 * Structured log event names for the Notification preference API (SBB-2026-399).
 * Operators can alert on these names and correlate entries by `requestRef`.
 */
export const NOTIFICATION_PREFERENCE_LOG_EVENTS = {
  updated: 'notification_preference_updated',
  rejected: 'notification_preference_rejected',
  changedWithQueuedDelivery: 'notification_preference_changed_with_queued_delivery',
  deliverySkippedPreferenceChanged: 'notification_delivery_skipped_preference_changed',
  deliveryOutcomeUnknown: 'notification_delivery_outcome_unknown',
} as const;

export interface NotificationChannelChoice {
  email: boolean;
  webhook: boolean;
  push: boolean;
}

const CONTROL_CHARS = /[\u0000-\u001F\u007F]/;

function safeText(value: unknown, maxLength = 254): string | null {
  if (typeof value !== 'string') return null;
  const cleaned = value.replace(CONTROL_CHARS, ' ').trim().slice(0, maxLength);
  return cleaned.length > 0 ? cleaned : null;
}

function safeChannels(channels: NotificationChannelChoice | undefined): string | null {
  if (!channels) return null;
  const enabled = (['email', 'webhook', 'push'] as const).filter((name) => channels[name]);
  return enabled.length > 0 ? enabled.join(',') : 'none';
}

function requestRef(requestId: string | undefined): string | null {
  return redactReference(requestId);
}

export function traceNotificationPreferenceUpdated(input: {
  requestId?: string;
  operation: 'opt_in' | 'update_preferences';
  address: string;
  optIn: boolean;
  channels: NotificationChannelChoice;
  hasEmail: boolean;
  hasWebhook: boolean;
  queuedDeliveryRefs?: string[];
}): void {
  logStructured('info', NOTIFICATION_PREFERENCE_LOG_EVENTS.updated, {
    requestRef: requestRef(input.requestId),
    operation: input.operation,
    address: safeText(input.address),
    optedIn: input.optIn,
    channels: safeChannels(input.channels),
    emailChannelConfigured: input.hasEmail,
    webhookChannelConfigured: input.hasWebhook,
    queuedDeliveryCount: input.queuedDeliveryRefs?.length ?? 0,
  });
}

export function traceNotificationPreferenceRejected(input: {
  requestId?: string;
  operation: string;
  statusCode: number;
  reason: string;
  address?: unknown;
}): void {
  logStructured('warn', NOTIFICATION_PREFERENCE_LOG_EVENTS.rejected, {
    requestRef: requestRef(input.requestId),
    operation: input.operation,
    statusCode: input.statusCode,
    reason: input.reason,
    address: safeText(input.address),
  });
}

/**
 * Emitted when a preference changes while one or more unfinished deliveries
 * still target that address. Delivery references are redacted; the address
 * and channel choice stay visible so operators can trace the stored state.
 */
export function traceNotificationPreferenceChangedWithQueuedDelivery(input: {
  requestId?: string;
  address: string;
  optIn: boolean;
  channels: NotificationChannelChoice;
  queuedDeliveryRefs: string[];
}): void {
  logStructured('info', NOTIFICATION_PREFERENCE_LOG_EVENTS.changedWithQueuedDelivery, {
    requestRef: requestRef(input.requestId),
    address: safeText(input.address),
    optedIn: input.optIn,
    channels: safeChannels(input.channels),
    queuedDeliveryRefs: input.queuedDeliveryRefs.map((ref) => redactReference(ref)),
  });
}

/**
 * Emitted at the send boundary when a queued delivery is skipped because the
 * recipient opted out after the delivery was enqueued.
 */
export function traceNotificationDeliverySkippedPreferenceChanged(input: {
  deliveryRef?: string;
  event: string;
  address: string;
  channel: string;
}): void {
  logStructured('info', NOTIFICATION_PREFERENCE_LOG_EVENTS.deliverySkippedPreferenceChanged, {
    deliveryRef: redactReference(input.deliveryRef),
    event: safeText(input.event, 64),
    address: safeText(input.address),
    channel: input.channel,
    reason: 'opted_out',
  });
}

/**
 * Emitted when retries for a delivery hit the configured bound. The delivery
 * is marked failed with an unknown outcome so it is not retried again.
 */
export function traceNotificationDeliveryOutcomeUnknown(input: {
  deliveryRef?: string;
  event: string;
  attempts: number;
  maxAttempts: number;
}): void {
  logStructured('error', NOTIFICATION_PREFERENCE_LOG_EVENTS.deliveryOutcomeUnknown, {
    deliveryRef: redactReference(input.deliveryRef),
    event: safeText(input.event, 64),
    attempts: input.attempts,
    maxAttempts: input.maxAttempts,
    reason: 'max_attempts_exceeded',
  });
}
