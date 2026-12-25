import {
  ApiRequestError,
  refundBountySigned,
  releaseBountySigned,
  type SignedMaintainerActionPayload,
} from './api';
import type { Bounty, BountyStatus } from './types';

export type MaintainerActionType = 'release' | 'refund';

export interface MaintainerActionPayload {
  maintainer: string;
  transactionHash?: string;
  action: MaintainerActionType;
  bountyId: string;
  timestamp: number;
}

export interface PendingMaintainerAction {
  action: MaintainerActionType;
  bountyId: string;
  payload: MaintainerActionPayload;
  signature: string;
  publicKey: string;
  idempotencyKey: string;
  message: string;
  transactionHash?: string;
  createdAt: number;
}

export function maintainerActionLabel(action: MaintainerActionType): string {
  return action === 'release' ? 'release' : 'refund';
}

export function maintainerActionPastTense(action: MaintainerActionType): string {
  return action === 'release' ? 'released' : 'refunded';
}

export function maintainerActionSuccessMessage(action: MaintainerActionType): string {
  return action === 'release'
    ? 'Bounty released — payment sent!'
    : 'Bounty refunded successfully!';
}

export function reconciledSuccessMessage(action: MaintainerActionType): string {
  return action === 'release'
    ? 'Bounty is already released — no duplicate payout was sent.'
    : 'Bounty is already refunded — no duplicate refund was sent.';
}

export function createIdempotencyKey(action: MaintainerActionType, bountyId: string): string {
  const randomPart =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `maintainer-${action}-${bountyId}-${randomPart}`;
}

export function isTerminalStatus(status: BountyStatus | string | undefined): boolean {
  return status === 'released' || status === 'refunded';
}

export function isTerminalStatusForAction(
  action: MaintainerActionType,
  status: BountyStatus | string | undefined
): boolean {
  return action === 'release' ? status === 'released' : status === 'refunded';
}

const UNKNOWN_OUTCOME_MESSAGE =
  /timed? out|timeout|network|failed to fetch|load failed|service unavailable|unknown outcome|temporarily unavailable|outcome (is|remains) unknown/i;

export function isUnknownOutcomeError(error: unknown): boolean {
  if (error instanceof ApiRequestError) {
    return error.status >= 500 || error.status === 408 || error.status === 429;
  }
  if (error instanceof TypeError) {
    return true;
  }
  if (error && typeof error === 'object' && 'status' in error) {
    const status = (error as { status?: unknown }).status;
    if (typeof status === 'number') {
      return status >= 500 || status === 408 || status === 429;
    }
  }
  if (error instanceof Error) {
    return UNKNOWN_OUTCOME_MESSAGE.test(error.message);
  }
  return false;
}

/**
 * Rebuilds the signed payload on retry from the preserved user input. The
 * timestamp is always fresh (and strictly newer than the original) so the
 * backend's replay cache accepts the new signature.
 */
export function buildRetryPayload(
  pending: PendingMaintainerAction,
  nowMs: number
): MaintainerActionPayload {
  const timestamp = Math.max(Math.floor(nowMs / 1000), pending.payload.timestamp + 1);
  return {
    maintainer: pending.payload.maintainer,
    ...(pending.payload.transactionHash
      ? { transactionHash: pending.payload.transactionHash }
      : {}),
    action: pending.action,
    bountyId: pending.bountyId,
    timestamp,
  };
}

export async function sendSignedMaintainerAction(
  action: MaintainerActionType,
  bountyId: string,
  payload: MaintainerActionPayload,
  signature: string,
  publicKey: string,
  idempotencyKey: string
): Promise<Bounty> {
  if (action === 'release') {
    return releaseBountySigned(
      bountyId,
      payload as SignedMaintainerActionPayload<'release'>,
      signature,
      publicKey,
      idempotencyKey
    );
  }
  return refundBountySigned(
    bountyId,
    payload as SignedMaintainerActionPayload<'refund'>,
    signature,
    publicKey,
    idempotencyKey
  );
}
