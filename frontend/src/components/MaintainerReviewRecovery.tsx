import {
  maintainerActionLabel,
  type PendingMaintainerAction,
} from '../maintainerActionRecovery';

export interface MaintainerReviewRecoveryProps {
  pending: PendingMaintainerAction;
  retrying?: boolean;
  checking?: boolean;
  error?: string | null;
  onRetry: () => void;
  onCheckStatus: () => void;
  onDismiss: () => void;
}

export default function MaintainerReviewRecovery({
  pending,
  retrying = false,
  checking = false,
  error,
  onRetry,
  onCheckStatus,
  onDismiss,
}: MaintainerReviewRecoveryProps) {
  const actionLabel = maintainerActionLabel(pending.action);
  const busy = retrying || checking;

  return (
    <section
      className="maintainer-recovery"
      role="alert"
      aria-live="assertive"
      aria-label={`${actionLabel} result unknown`}
      data-testid="maintainer-review-recovery"
    >
      <div className="maintainer-recovery__body">
        <h2 className="maintainer-recovery__title">
          {actionLabel === 'release' ? 'Release' : 'Refund'} result unknown
        </h2>
        <p className="maintainer-recovery__description">
          Freighter signed the {actionLabel} request, but the server did not confirm whether
          escrow changed. Retrying keeps your entered transaction hash and reuses the same
          idempotency key so escrow or payout is not duplicated.
        </p>

        <dl className="maintainer-recovery__details">
          <div>
            <dt>Bounty</dt>
            <dd>{pending.bountyId}</dd>
          </div>
          <div>
            <dt>Transaction hash</dt>
            <dd>{pending.transactionHash || 'Not provided'}</dd>
          </div>
          <div>
            <dt>Idempotency key</dt>
            <dd>{pending.idempotencyKey}</dd>
          </div>
        </dl>

        {error && (
          <p className="maintainer-recovery__error" role="status">
            {error}
          </p>
        )}

        <div className="maintainer-recovery__actions">
          <button
            type="button"
            className="primary-button"
            onClick={onRetry}
            disabled={busy}
            data-testid="maintainer-recovery-retry"
          >
            {retrying ? 'Retrying...' : `Retry ${actionLabel}`}
          </button>
          <button
            type="button"
            className="secondary-button"
            onClick={onCheckStatus}
            disabled={busy}
            data-testid="maintainer-recovery-check-status"
          >
            {checking ? 'Checking...' : 'Check status'}
          </button>
          <button
            type="button"
            className="ghost-button"
            onClick={onDismiss}
            disabled={busy}
            data-testid="maintainer-recovery-dismiss"
          >
            Dismiss
          </button>
        </div>
      </div>
    </section>
  );
}
