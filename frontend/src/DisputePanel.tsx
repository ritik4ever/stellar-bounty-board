import React, { useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Scale,
  ShieldAlert,
  ArrowRight,
  RefreshCw,
  Clock,
} from 'lucide-react';
import { Bounty } from './types';
import { disputeBounty, getBounty, resolveDisputeBounty } from './api';
import type { FreighterActions } from './hooks/useFreighter';

export interface DisputePanelProps {
  bounty: Bounty;
  onBountyUpdated?: (bounty: Bounty) => void;
  contributorWalletAddress?: string;
  currentUserAddress?: string;
  signPayload?: FreighterActions['signPayload'];
  configuredArbiterAddress?: string;
  formatTimestamp?: (timestamp?: number) => string;
  confirmationTimeoutMs?: number;
}

interface PendingResolution {
  release: boolean;
  arbiter: string;
  txHash?: string;
  idempotencyKey: string;
}

const DEFAULT_CONFIRMATION_TIMEOUT_MS = 30_000;

export function isConfirmationTimeoutError(err: unknown): boolean {
  if (!(err instanceof Error)) {
    return false;
  }
  if (err.name === 'AbortError' || err.name === 'TimeoutError') {
    return true;
  }
  return /timed?\s*out|timeout|504|gateway timeout|confirmation/i.test(err.message);
}

function createResolutionIdempotencyKey(bountyId: string, release: boolean): string {
  const randomPart =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `resolve-dispute:${bountyId}:${release ? 'release' : 'refund'}:${randomPart}`;
}

export default function DisputePanel({
  bounty,
  onBountyUpdated,
  contributorWalletAddress = '',
  currentUserAddress = '',
  signPayload,
  configuredArbiterAddress = '',
  formatTimestamp = (v) => (v ? new Date(v * 1000).toLocaleString() : ''),
  confirmationTimeoutMs = DEFAULT_CONFIRMATION_TIMEOUT_MS,
}: DisputePanelProps) {
  const [isOpenFormVisible, setIsOpenFormVisible] = useState(false);
  const [reason, setReason] = useState('');
  const [arbiterAddress, setArbiterAddress] = useState(
    configuredArbiterAddress ||
      (typeof process !== 'undefined' && process.env?.VITE_ARBITER_ADDRESS
        ? process.env.VITE_ARBITER_ADDRESS
        : '')
  );
  const [txHash, setTxHash] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isCheckingStatus, setIsCheckingStatus] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [pendingResolution, setPendingResolution] = useState<PendingResolution | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const isSubmittingRef = useRef(false);

  const nowSeconds = Math.floor(Date.now() / 1000);
  const isWithinWindow = bounty.deadlineAt ? nowSeconds <= bounty.deadlineAt : true;
  const secondsToDeadline = bounty.deadlineAt ? bounty.deadlineAt - nowSeconds : null;
  const boundaryStateLabel =
    secondsToDeadline === null
      ? 'No deadline configured — arbiter resolution permitted'
      : secondsToDeadline < 0
        ? 'Past deadline — arbiter resolution required'
        : secondsToDeadline <= 86400
          ? 'Near permitted resolution boundary (<= 24h remaining)'
          : 'Within permitted resolution window';
  const expectedArbiter = configuredArbiterAddress.trim();
  const enteredArbiter = arbiterAddress.trim();
  const isArbiterMatch = !expectedArbiter || enteredArbiter === expectedArbiter;

  // We only show this panel if the bounty is in 'submitted' or 'disputed' state
  if (bounty.status !== 'submitted' && bounty.status !== 'disputed') {
    return null;
  }

  // Only the assigned contributor can authorize a dispute.
  const handleRaiseDispute = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessMessage(null);

    const trimmedReason = reason.trim();
    if (!trimmedReason) {
      setError('Please provide a reason for the dispute.');
      return;
    }

    if (trimmedReason.length > 500) {
      setError('Dispute reason cannot exceed 500 characters.');
      return;
    }

    if (!isWithinWindow) {
      setError('Dispute window has expired. Disputes cannot be raised after the deadline.');
      return;
    }

    const contributor = bounty.contributor;
    if (!contributor) {
      setError('A contributor must be assigned before this bounty can be disputed.');
      return;
    }
    if (contributorWalletAddress !== contributor) {
      setError('Connect the assigned contributor wallet to raise a dispute.');
      return;
    }
    if (!signPayload) {
      setError('Wallet signing is unavailable. Reconnect Freighter and try again.');
      return;
    }

    setIsSubmitting(true);
    try {
      const payload = {
        contributor,
        reason: trimmedReason,
        action: 'dispute' as const,
        bountyId: bounty.id,
        timestamp: Math.floor(Date.now() / 1000),
      };
      const { signature, publicKey } = await signPayload(payload);
      if (publicKey !== contributor) {
        throw new Error('The connected wallet does not match the assigned contributor.');
      }
      const updated = await disputeBounty(bounty.id, payload, signature, publicKey);
      setSuccessMessage('Dispute has been raised successfully and sent to arbitration.');
      setReason('');
      setIsOpenFormVisible(false);
      if (onBountyUpdated) {
        onBountyUpdated(updated);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to raise dispute.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const applyConfirmedResolution = (updated: Bounty, alreadySettled = false) => {
    const isReleased = updated.status === 'released';
    setPendingResolution(null);
    setStatusNote(null);
    setError(null);
    setSuccessMessage(
      alreadySettled
        ? isReleased
          ? 'Dispute resolution was already confirmed: Escrow funds were released to the contributor.'
          : 'Dispute resolution was already confirmed: Escrow funds were refunded to the maintainer.'
        : isReleased
          ? 'Dispute resolved: Escrow funds released to contributor.'
          : 'Dispute resolved: Escrow funds refunded to maintainer.'
    );
    setTxHash('');
    if (onBountyUpdated) {
      onBountyUpdated(updated);
    }
  };

  // Handle dispute resolution by arbiter
  const handleResolveDispute = async (
    release: boolean,
    existingPending?: PendingResolution | null
  ) => {
    if (isSubmittingRef.current) {
      return;
    }

    setError(null);
    setSuccessMessage(null);
    setStatusNote(null);

    const activeArbiter = arbiterAddress.trim() || currentUserAddress.trim();
    if (!activeArbiter) {
      setError('Arbiter Stellar address is required to resolve this dispute.');
      return;
    }

    const cleanTxHash = txHash.trim() || undefined;
    if (cleanTxHash && !/^[0-9a-fA-F]{64}$/.test(cleanTxHash)) {
      setError('Transaction hash must be a valid 64-character hex string.');
      return;
    }

    const idempotencyKey =
      existingPending && existingPending.release === release
        ? existingPending.idempotencyKey
        : createResolutionIdempotencyKey(bounty.id, release);

    isSubmittingRef.current = true;
    setIsSubmitting(true);

    // Before retrying after a timeout, verify whether the previous submission already settled
    // so we never duplicate an escrow release or refund.
    if (existingPending) {
      try {
        const latest = await getBounty(bounty.id);
        if (latest && (latest.status === 'released' || latest.status === 'refunded')) {
          applyConfirmedResolution(latest, true);
          isSubmittingRef.current = false;
          setIsSubmitting(false);
          return;
        }
      } catch {
        // Status lookup failed; fall through to idempotent retry with the same key.
      }
    }

    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => {
      controller.abort();
    }, confirmationTimeoutMs);

    try {
      const updated = await resolveDisputeBounty(bounty.id, activeArbiter, release, cleanTxHash, {
        idempotencyKey,
        signal: controller.signal,
      });
      applyConfirmedResolution(updated, false);
    } catch (err) {
      if (controller.signal.aborted || isConfirmationTimeoutError(err)) {
        setPendingResolution({
          release,
          arbiter: activeArbiter,
          txHash: cleanTxHash,
          idempotencyKey,
        });
        setError(null);
      } else {
        setError(err instanceof Error ? err.message : 'Failed to resolve dispute.');
      }
    } finally {
      window.clearTimeout(timeoutId);
      isSubmittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleCheckResolutionStatus = async () => {
    if (isCheckingStatus || isSubmittingRef.current) {
      return;
    }
    setIsCheckingStatus(true);
    setError(null);
    setStatusNote(null);

    try {
      const latest = await getBounty(bounty.id);
      if (latest && (latest.status === 'released' || latest.status === 'refunded')) {
        applyConfirmedResolution(latest, true);
      } else {
        setStatusNote(
          'Dispute is still pending on-chain confirmation. You can safely retry or update the details below.'
        );
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to check current dispute status. Try again.'
      );
    } finally {
      setIsCheckingStatus(false);
    }
  };

  return (
    <section
      className="dispute-panel"
      data-testid="dispute-panel"
      aria-labelledby="dispute-panel-heading"
    >
      <div className="dispute-panel__header">
        <div className="dispute-panel__title-wrap">
          <Scale size={20} className="dispute-panel__icon" aria-hidden="true" />
          <h3 id="dispute-panel-heading" className="dispute-panel__title">
            Arbitration & Dispute Resolution
          </h3>
        </div>
        <span
          className={`status-pill status-pill--${bounty.status}`}
          data-testid="dispute-status-banner"
        >
          {bounty.status === 'disputed' ? 'Under Arbitration' : 'Review Window'}
        </span>
      </div>

      {error && (
        <div
          className="dispute-panel__alert dispute-panel__alert--error"
          role="alert"
          data-testid="dispute-error-alert"
        >
          <AlertCircle size={18} aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {successMessage && (
        <div
          className="dispute-panel__alert dispute-panel__alert--success"
          role="status"
          data-testid="dispute-success-alert"
        >
          <CheckCircle2 size={18} aria-hidden="true" />
          <span>{successMessage}</span>
        </div>
      )}

      {pendingResolution && (
        <div
          className="dispute-panel__recovery"
          role="alert"
          data-testid="dispute-timeout-recovery"
        >
          <div className="dispute-panel__recovery-header">
            <Clock size={18} aria-hidden="true" />
            <span>Transaction Submitted — Confirmation Timed Out</span>
          </div>
          <p className="dispute-panel__recovery-body">
            Your{' '}
            <strong>
              {pendingResolution.release ? 'release to contributor' : 'refund to maintainer'}
            </strong>{' '}
            request was submitted, but confirmation timed out. Your entered arbiter address and
            transaction hash have been preserved. Check status or retry — retrying verifies whether
            the payout already settled so escrow funds are not duplicated.
          </p>
          {statusNote && (
            <p className="dispute-panel__recovery-note" data-testid="dispute-status-note">
              {statusNote}
            </p>
          )}
          <div className="dispute-panel__recovery-actions">
            <button
              type="button"
              className="secondary-button"
              data-testid="retry-resolution-btn"
              onClick={() => handleResolveDispute(pendingResolution.release, pendingResolution)}
              disabled={isSubmitting || isCheckingStatus}
            >
              <RefreshCw size={15} aria-hidden="true" />
              {isSubmitting
                ? 'Retrying…'
                : pendingResolution.release
                  ? 'Retry Release Confirmation'
                  : 'Retry Refund Confirmation'}
            </button>
            <button
              type="button"
              className="ghost-button"
              data-testid="check-resolution-status-btn"
              onClick={handleCheckResolutionStatus}
              disabled={isSubmitting || isCheckingStatus}
            >
              {isCheckingStatus ? 'Checking Status…' : 'Check Status'}
            </button>
            <button
              type="button"
              className="ghost-button"
              data-testid="edit-resolution-btn"
              onClick={() => {
                setPendingResolution(null);
                setStatusNote(null);
              }}
              disabled={isSubmitting || isCheckingStatus}
            >
              Dismiss &amp; Edit Details
            </button>
          </div>
        </div>
      )}

      {/* Case 1: The assigned contributor raises a dispute within the bounty deadline. */}
      {bounty.status === 'submitted' && (
        <div className="dispute-panel__submitted-view">
          <p className="dispute-panel__description">
            If the submitted work requires third-party arbitration, the assigned contributor can
            raise a dispute before the bounty deadline.
          </p>

          <div className="dispute-panel__window-info">
            <span className="meta-label">Review Window:</span>
            {isWithinWindow ? (
              <span className="dispute-panel__window-active">
                Active (Deadline: {formatTimestamp(bounty.deadlineAt)})
              </span>
            ) : (
              <span className="dispute-panel__window-expired">
                Expired ({formatTimestamp(bounty.deadlineAt)})
              </span>
            )}
          </div>

          {!isOpenFormVisible ? (
            <div className="dispute-panel__actions">
              <button
                type="button"
                className="secondary-button dispute-panel__raise-trigger"
                data-testid="raise-dispute-btn"
                onClick={() => setIsOpenFormVisible(true)}
                disabled={!isWithinWindow}
                title={
                  isWithinWindow
                    ? 'Raise an on-chain dispute for arbiter review'
                    : 'Dispute window has expired'
                }
              >
                <ShieldAlert size={16} aria-hidden="true" />
                Raise Dispute
              </button>
            </div>
          ) : (
            <form
              onSubmit={handleRaiseDispute}
              className="dispute-panel__form"
              data-testid="raise-dispute-form"
            >
              <div className="form-group">
                <label htmlFor="dispute-reason-input" className="meta-label">
                  Reason for Dispute <span className="required">*</span>
                </label>
                <textarea
                  id="dispute-reason-input"
                  data-testid="dispute-reason-input"
                  className="dispute-panel__textarea"
                  rows={4}
                  maxLength={500}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Explain why this submission is being disputed (e.g. incomplete deliverables, scope mismatch)..."
                  disabled={isSubmitting}
                  required
                />
                <small className="field-hint">{500 - reason.length} characters remaining</small>
              </div>

              <div className="dispute-panel__form-actions">
                <button
                  type="submit"
                  className="secondary-button dispute-panel__submit-btn"
                  data-testid="submit-dispute-btn"
                  disabled={isSubmitting || !reason.trim() || !isWithinWindow}
                >
                  {isSubmitting ? 'Raising Dispute…' : 'Submit Dispute to Arbiter'}
                </button>
                <button
                  type="button"
                  className="ghost-button"
                  onClick={() => {
                    setIsOpenFormVisible(false);
                    setError(null);
                  }}
                  disabled={isSubmitting}
                >
                  Cancel
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {/* Case 2: Bounty is Disputed -> Arbiter resolution view */}
      {bounty.status === 'disputed' && (
        <div className="dispute-panel__arbiter-view" data-testid="arbiter-resolution-view">
          <div className="dispute-panel__disputed-summary">
            <div className="dispute-panel__row">
              <span className="meta-label">Disputed At:</span>
              <strong>{formatTimestamp(bounty.disputedAt)}</strong>
            </div>
            {bounty.disputeReason && (
              <div className="dispute-panel__row">
                <span className="meta-label">Dispute Reason:</span>
                <blockquote className="dispute-panel__quote">{bounty.disputeReason}</blockquote>
              </div>
            )}
            <div className="dispute-panel__row">
              <span className="meta-label">Contributor:</span>
              <code>{bounty.contributor || 'N/A'}</code>
            </div>
            <div className="dispute-panel__row">
              <span className="meta-label">Maintainer:</span>
              <code>{bounty.maintainer}</code>
            </div>
            <div className="dispute-panel__row">
              <span className="meta-label">Escrow Amount:</span>
              <strong>
                {bounty.amount} {bounty.tokenSymbol}
              </strong>
            </div>
          </div>

          <div className="dispute-panel__resolution-box">
            <h4 className="dispute-panel__subheading">Arbiter Resolution Actions</h4>
            <p className="dispute-panel__subtext">
              As an authorized arbiter, evaluate the submission deliverables against the bounty
              criteria and choose a resolution below.
            </p>

            <div
              className="dispute-panel__boundary-summary"
              data-testid="dispute-boundary-summary"
              aria-label="Dispute resolution boundary and pre-action details"
            >
              <div className="dispute-panel__row">
                <span className="meta-label">Resolution boundary:</span>
                <strong data-testid="dispute-boundary-state">
                  {boundaryStateLabel}
                  {bounty.deadlineAt ? ` (${formatTimestamp(bounty.deadlineAt)})` : ''}
                </strong>
              </div>
              <div className="dispute-panel__row">
                <span className="meta-label">Authorized arbiter:</span>
                <code data-testid="dispute-authorized-arbiter">
                  {expectedArbiter || 'Configured contract arbiter (G... 56-char key)'}
                </code>
              </div>
              <div className="dispute-panel__row">
                <span className="meta-label">Accepted values:</span>
                <span data-testid="dispute-accepted-values">
                  Arbiter key: G... (56 chars) · Tx hash: 64-char hex (optional) · Decision:
                  Release to Contributor or Refund to Maintainer
                </span>
              </div>
              <div className="dispute-panel__row">
                <span className="meta-label">Escrow destinations:</span>
                <div className="dispute-panel__destinations" data-testid="dispute-escrow-destinations">
                  <span>
                    <strong>Release to Contributor:</strong> {bounty.amount} {bounty.tokenSymbol}{' '}
                    &rarr; <code>{bounty.contributor || 'N/A'}</code>
                  </span>
                  <span>
                    <strong>Refund to Maintainer:</strong> {bounty.amount} {bounty.tokenSymbol}{' '}
                    &rarr; <code>{bounty.maintainer}</code>
                  </span>
                </div>
              </div>
              {expectedArbiter && enteredArbiter && !isArbiterMatch && (
                <div className="dispute-panel__boundary-warning" role="note">
                  Entered arbiter key does not match the configured contract arbiter.
                </div>
              )}
            </div>

            <div className="form-group">
              <label htmlFor="arbiter-address-input" className="meta-label">
                Arbiter Public Key <span className="required">*</span>
              </label>
              <input
                id="arbiter-address-input"
                data-testid="arbiter-address-input"
                type="text"
                className="dispute-panel__input"
                placeholder="G..."
                value={arbiterAddress}
                onChange={(e) => setArbiterAddress(e.target.value)}
                disabled={isSubmitting}
              />
              <small className="field-hint">
                Must match the on-chain configured arbiter address for the escrow contract.
              </small>
            </div>

            <div className="form-group">
              <label htmlFor="tx-hash-input" className="meta-label">
                On-Chain Transaction Hash (Optional)
              </label>
              <input
                id="tx-hash-input"
                data-testid="tx-hash-input"
                type="text"
                className="dispute-panel__input"
                placeholder="64-character hex transaction hash"
                value={txHash}
                onChange={(e) => setTxHash(e.target.value)}
                disabled={isSubmitting}
              />
            </div>

            <div className="dispute-panel__resolution-buttons">
              <button
                type="button"
                className="secondary-button dispute-panel__resolve-release"
                data-testid="resolve-release-btn"
                onClick={() => handleResolveDispute(true, pendingResolution)}
                disabled={isSubmitting || isCheckingStatus || !arbiterAddress.trim()}
                title="Release escrowed funds to contributor"
              >
                Release to Contributor <ArrowRight size={16} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="ghost-button dispute-panel__resolve-refund"
                data-testid="resolve-refund-btn"
                onClick={() => handleResolveDispute(false, pendingResolution)}
                disabled={isSubmitting || isCheckingStatus || !arbiterAddress.trim()}
                title="Refund escrowed funds back to maintainer"
              >
                Refund to Maintainer
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
