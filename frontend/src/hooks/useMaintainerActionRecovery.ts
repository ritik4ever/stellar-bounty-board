import { useCallback, useRef, useState } from 'react';
import { getBounty } from '../api';
import type { Bounty } from '../types';
import {
  buildRetryPayload,
  createIdempotencyKey,
  isTerminalStatus,
  isTerminalStatusForAction,
  isUnknownOutcomeError,
  maintainerActionLabel,
  maintainerActionSuccessMessage,
  reconciledSuccessMessage,
  sendSignedMaintainerAction,
  type MaintainerActionPayload,
  type MaintainerActionType,
  type PendingMaintainerAction,
} from '../maintainerActionRecovery';

interface RecoveryFreighter {
  isConnected: boolean;
  publicKey: string | null;
  isOnCorrectNetwork: boolean;
  signPayload: (
    payload: Record<string, unknown>
  ) => Promise<{ signature: string; publicKey: string }>;
}

interface RecoveryNotify {
  success: (message: string) => void;
  error: (message: string) => void;
  info?: (message: string) => void;
}

export interface UseMaintainerActionRecoveryOptions {
  freighter: RecoveryFreighter;
  refresh: () => Promise<void> | void;
  notify: RecoveryNotify;
  now?: () => number;
  fetchBounty?: (id: string) => Promise<Bounty>;
}

export interface UseMaintainerActionRecoveryResult {
  pending: PendingMaintainerAction | null;
  pendingError: string | null;
  retrying: boolean;
  checking: boolean;
  running: boolean;
  runAction: (bounty: Bounty, action: MaintainerActionType) => Promise<void>;
  retryPending: () => Promise<void>;
  checkPendingStatus: () => Promise<void>;
  dismissPending: () => void;
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

export function useMaintainerActionRecovery({
  freighter,
  refresh,
  notify,
  now = Date.now,
  fetchBounty = getBounty,
}: UseMaintainerActionRecoveryOptions): UseMaintainerActionRecoveryResult {
  const [pending, setPending] = useState<PendingMaintainerAction | null>(null);
  const [pendingError, setPendingError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [checking, setChecking] = useState(false);
  const [running, setRunning] = useState(false);
  const inFlightRef = useRef(false);

  const refreshBestEffort = useCallback(async () => {
    try {
      await refresh();
    } catch {
      // The periodic refresh will pick up the final state.
    }
  }, [refresh]);

  const runAction = useCallback(
    async (bounty: Bounty, action: MaintainerActionType) => {
      if (inFlightRef.current) return;

      if (!freighter.isConnected || !freighter.publicKey) {
        notify.error(
          `Please connect your Freighter wallet first to sign the ${action} action.`
        );
        return;
      }
      if (!freighter.isOnCorrectNetwork) {
        notify.error('Please switch to the correct Stellar network in Freighter.');
        return;
      }

      const transactionHash =
        window.prompt('Transaction hash (64 hex chars, optional)') ?? undefined;
      const payload: MaintainerActionPayload = {
        maintainer: freighter.publicKey,
        ...(transactionHash ? { transactionHash } : {}),
        action,
        bountyId: bounty.id,
        timestamp: Math.floor(now() / 1000),
      };
      const idempotencyKey = createIdempotencyKey(action, bounty.id);

      inFlightRef.current = true;
      setRunning(true);
      setPendingError(null);

      let signed: { signature: string; publicKey: string };
      try {
        signed = await freighter.signPayload(payload as unknown as Record<string, unknown>);
      } catch (err) {
        notify.error(
          errorMessage(
            err,
            action === 'release' ? 'Failed to release bounty.' : 'Failed to refund bounty.'
          )
        );
        inFlightRef.current = false;
        setRunning(false);
        return;
      }

      try {
        await sendSignedMaintainerAction(
          action,
          bounty.id,
          payload,
          signed.signature,
          signed.publicKey,
          idempotencyKey
        );
        setPending(null);
        setPendingError(null);
        await refreshBestEffort();
        notify.success(maintainerActionSuccessMessage(action));
      } catch (err) {
        const message = errorMessage(
          err,
          action === 'release' ? 'Failed to release bounty.' : 'Failed to refund bounty.'
        );
        const latest = await fetchBounty(bounty.id).catch(() => null);

        if (latest && isTerminalStatusForAction(action, latest.status)) {
          setPending(null);
          setPendingError(null);
          await refreshBestEffort();
          notify.success(reconciledSuccessMessage(action));
        } else if (isUnknownOutcomeError(err)) {
          setPending({
            action,
            bountyId: bounty.id,
            payload,
            signature: signed.signature,
            publicKey: signed.publicKey,
            idempotencyKey,
            message,
            ...(payload.transactionHash ? { transactionHash: payload.transactionHash } : {}),
            createdAt: now(),
          });
          setPendingError(message);
          notify.error(message);
          void refreshBestEffort();
        } else if (latest && isTerminalStatus(latest.status)) {
          setPending(null);
          setPendingError(null);
          await refreshBestEffort();
          notify.error(`Bounty is already ${latest.status}; the ${action} was not applied.`);
        } else {
          notify.error(message);
        }
      } finally {
        inFlightRef.current = false;
        setRunning(false);
      }
    },
    [fetchBounty, freighter, notify, now, refreshBestEffort]
  );

  const retryPending = useCallback(async () => {
    const current = pending;
    if (!current || inFlightRef.current) return;

    setRetrying(true);
    setPendingError(null);
    inFlightRef.current = true;

    const failRetry = (message: string) => {
      setPendingError(message);
      notify.error(message);
    };

    try {
      const latest = await fetchBounty(current.bountyId).catch(() => null);
      if (latest && isTerminalStatusForAction(current.action, latest.status)) {
        setPending(null);
        setPendingError(null);
        await refreshBestEffort();
        notify.success(reconciledSuccessMessage(current.action));
        return;
      }
      if (latest && isTerminalStatus(latest.status)) {
        setPending(null);
        setPendingError(null);
        await refreshBestEffort();
        notify.error(
          `Bounty is already ${latest.status}; the ${current.action} was not applied.`
        );
        return;
      }

      if (!freighter.isConnected || !freighter.publicKey) {
        failRetry(
          `Reconnect your Freighter wallet to retry the ${current.action}. Your transaction hash is still preserved.`
        );
        return;
      }
      if (freighter.publicKey !== current.payload.maintainer) {
        failRetry(
          `Switch Freighter back to ${current.payload.maintainer} to retry this ${current.action}. Your transaction hash is still preserved.`
        );
        return;
      }
      if (!freighter.isOnCorrectNetwork) {
        failRetry('Please switch to the correct Stellar network in Freighter.');
        return;
      }

      const retryPayload = buildRetryPayload(current, now());
      let signed: { signature: string; publicKey: string };
      try {
        signed = await freighter.signPayload(
          retryPayload as unknown as Record<string, unknown>
        );
      } catch (err) {
        failRetry(
          errorMessage(
            err,
            current.action === 'release' ? 'Failed to release bounty.' : 'Failed to refund bounty.'
          )
        );
        return;
      }

      try {
        await sendSignedMaintainerAction(
          current.action,
          current.bountyId,
          retryPayload,
          signed.signature,
          signed.publicKey,
          current.idempotencyKey
        );
        setPending(null);
        setPendingError(null);
        await refreshBestEffort();
        notify.success(maintainerActionSuccessMessage(current.action));
      } catch (err) {
        const message = errorMessage(
          err,
          current.action === 'release' ? 'Failed to release bounty.' : 'Failed to refund bounty.'
        );
        if (!isUnknownOutcomeError(err)) {
          const afterFailure = await fetchBounty(current.bountyId).catch(() => null);
          if (afterFailure && isTerminalStatusForAction(current.action, afterFailure.status)) {
            setPending(null);
            setPendingError(null);
            await refreshBestEffort();
            notify.success(reconciledSuccessMessage(current.action));
            return;
          }
        }
        setPending({ ...current, message });
        failRetry(message);
      }
    } finally {
      inFlightRef.current = false;
      setRetrying(false);
    }
  }, [fetchBounty, freighter, notify, now, pending, refreshBestEffort]);

  const checkPendingStatus = useCallback(async () => {
    const current = pending;
    if (!current || inFlightRef.current) return;

    setChecking(true);
    setPendingError(null);
    inFlightRef.current = true;

    try {
      const latest = await fetchBounty(current.bountyId);
      await refreshBestEffort();

      if (isTerminalStatusForAction(current.action, latest.status)) {
        setPending(null);
        setPendingError(null);
        notify.success(reconciledSuccessMessage(current.action));
        return;
      }
      if (isTerminalStatus(latest.status)) {
        setPending(null);
        setPendingError(null);
        notify.error(
          `Bounty is already ${latest.status}; the ${current.action} was not applied.`
        );
        return;
      }

      const message = `Bounty is still ${latest.status}. Retry the ${current.action} or dismiss to start a fresh attempt.`;
      if (notify.info) {
        notify.info(message);
      } else {
        notify.error(message);
      }
    } catch (err) {
      const message = errorMessage(err, 'Could not check bounty status. Please try again.');
      setPendingError(message);
      notify.error(message);
    } finally {
      inFlightRef.current = false;
      setChecking(false);
    }
  }, [fetchBounty, notify, pending, refreshBestEffort]);

  const dismissPending = useCallback(() => {
    setPending(null);
    setPendingError(null);
  }, []);

  return {
    pending,
    pendingError,
    retrying,
    checking,
    running,
    runAction,
    retryPending,
    checkPendingStatus,
    dismissPending,
  };
}
