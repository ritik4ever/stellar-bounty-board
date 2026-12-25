import { logger } from '../logger';
import { redactReference } from './stateUpdateTrace';

export const REFUND_OUTCOME_EVENT = 'bounty_refund_outcome';

export type RefundOutcome = 'success' | 'rejected' | 'conflict';

export interface RefundOutcomeInput {
  outcome: RefundOutcome;
  bountyId: string;
  requestId?: string | null;
  fallbackReference?: string | null;
  actor?: string | null;
  transactionHash?: string | null;
  recordedTransactionHash?: string | null;
  status?: string | null;
  escrowStatus?: string | null;
  replayed?: boolean;
  error?: string | null;
  reason?: string | null;
  at?: string;
}

export interface RefundOutcomeRecord {
  event: typeof REFUND_OUTCOME_EVENT;
  outcome: RefundOutcome;
  at: string;
  bountyId: string;
  requestRef: string | null;
  actorRef: string | null;
  transactionHash: string | null;
  recordedTransactionHash: string | null;
  status: string | null;
  escrowStatus: string | null;
  replayed: boolean;
  error: string | null;
  reason: string | null;
}

function normalizeHash(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

export function buildRefundOutcomeRecord(input: RefundOutcomeInput): RefundOutcomeRecord {
  const requestRef = redactReference(input.requestId) ?? redactReference(input.fallbackReference);

  return {
    event: REFUND_OUTCOME_EVENT,
    outcome: input.outcome,
    at: input.at ?? new Date().toISOString(),
    bountyId: input.bountyId,
    requestRef,
    actorRef: redactReference(input.actor),
    transactionHash: normalizeHash(input.transactionHash),
    recordedTransactionHash: normalizeHash(input.recordedTransactionHash),
    status: input.status ?? null,
    escrowStatus: input.escrowStatus ?? input.status ?? null,
    replayed: input.replayed === true,
    error: input.error ?? null,
    reason: input.reason ?? null,
  };
}

/**
 * Emits one structured outcome record per refund attempt so operators can trace
 * a refund by its redacted request reference, distinguish rejections from
 * conflicting-hash retries, and read the resulting escrow status.
 */
export function logRefundOutcome(input: RefundOutcomeInput): RefundOutcomeRecord {
  const record = buildRefundOutcomeRecord(input);
  if (record.outcome === 'success') {
    logger.info(record, REFUND_OUTCOME_EVENT);
  } else {
    logger.warn(record, REFUND_OUTCOME_EVENT);
  }
  return record;
}
