import { FormEvent, useEffect, useRef, useState } from 'react';
import { AlertTriangle, RefreshCw, X } from 'lucide-react';
import { toast } from 'sonner';
import { getBounty, reserveBounty } from './api';
import { statusCopy, STELLAR_PUBLIC_KEY_REGEX } from './constants';
import type { Bounty, BountyStatus } from './types';

interface Props {
  bounty: Bounty;
  onClose: () => void;
  /** Called once the reservation succeeded. The parent refreshes and closes. */
  onReserved: (bounty: Bounty) => void | Promise<void>;
}

/** The parts of the bounty the contributor must see before and after a reserve attempt. */
interface ReservationSnapshot {
  id: string;
  title: string;
  owner: string;
  maintainer: string;
  version: number;
  status: BountyStatus;
  reservedBy?: string;
}

interface ConflictDetails {
  message: string;
  currentVersion?: number;
  currentStatus?: string;
}

function snapshotFrom(bounty: Bounty): ReservationSnapshot {
  const [owner = ''] = bounty.repo.split('/');
  return {
    id: bounty.id,
    title: bounty.title,
    owner,
    maintainer: bounty.maintainer,
    version: bounty.version,
    status: bounty.status,
    reservedBy: bounty.contributor,
  };
}

/**
 * Reads a 409 version conflict from any thrown value. Structural rather than
 * `instanceof` so both the real ApiError and test doubles map cleanly.
 */
function readConflict(error: unknown): ConflictDetails | null {
  if (typeof error !== 'object' || error === null) return null;
  const candidate = error as {
    message?: string;
    code?: string;
    status?: number;
    currentVersion?: number;
    currentStatus?: string;
  };
  const isConflict =
    candidate.code === 'BOUNTY_VERSION_CONFLICT' ||
    candidate.status === 409 ||
    typeof candidate.currentVersion === 'number';
  if (!isConflict) return null;
  return {
    message:
      candidate.message ??
      'This bounty changed while you were reserving it. Refresh the bounty and retry.',
    currentVersion:
      typeof candidate.currentVersion === 'number' ? candidate.currentVersion : undefined,
    currentStatus:
      typeof candidate.currentStatus === 'string' ? candidate.currentStatus : undefined,
  };
}

function statusLabel(status: BountyStatus): string {
  return statusCopy[status]?.label ?? status;
}

function shortAddress(value: string): string {
  if (value.length <= 16) return value;
  return `${value.slice(0, 6)}...${value.slice(-4)}`;
}

/**
 * Contributor reservation dialog (#1796, #1797, #1798, #1799).
 *
 * - Sends the version the contributor reviewed as `expectedVersion`.
 * - On a 409 version conflict, shows the latest version/status/owner, keeps the
 *   entered address, and offers a refresh-and-retry path. A retry always uses
 *   the refreshed version, so a stale or duplicate reservation cannot commit.
 * - Keyboard and screen-reader friendly: labelled controls, trapped focus,
 *   Escape to abandon, live announcements, and focus moved to the recovery action.
 * - Works at 320px and 200% text zoom (stacked actions, wrapping, vertical scroll).
 */
export default function ReserveBountyDialog({ bounty, onClose, onReserved }: Props) {
  const [snapshot, setSnapshot] = useState<ReservationSnapshot>(() => snapshotFrom(bounty));
  const [contributor, setContributor] = useState(bounty.contributor ?? '');
  const [touched, setTouched] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [conflict, setConflict] = useState<ConflictDetails | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [resolved, setResolved] = useState(false);
  const [announcement, setAnnouncement] = useState('');

  const dialogRef = useRef<HTMLDialogElement>(null);
  const firstInputRef = useRef<HTMLInputElement>(null);
  const retryButtonRef = useRef<HTMLButtonElement>(null);
  const noticeRef = useRef<HTMLDivElement>(null);
  const inFlightRef = useRef(false);

  useEffect(() => {
    dialogRef.current?.showModal();
    firstInputRef.current?.focus();
  }, []);

  // Move keyboard focus to the recovery action when a conflict or notice appears.
  useEffect(() => {
    if (conflict && retryButtonRef.current && !retryButtonRef.current.disabled) {
      retryButtonRef.current.focus();
    } else if (notice && noticeRef.current) {
      noticeRef.current.focus();
    }
  }, [conflict, notice]);

  const trimmedContributor = contributor.trim();
  const validationError = !trimmedContributor
    ? 'Contributor address is required.'
    : !STELLAR_PUBLIC_KEY_REGEX.test(trimmedContributor)
      ? "Enter a Stellar public key (starts with 'G', 56 characters)."
      : null;
  const showValidationError = touched && validationError !== null;
  const canRefreshRetry = snapshot.status === 'open';

  function applyConflict(details: ConflictDetails) {
    const nextStatus = (details.currentStatus as BountyStatus | undefined) ?? snapshot.status;
    const nextVersion = details.currentVersion ?? snapshot.version;
    const label = statusLabel(nextStatus);
    const reservedByOther =
      nextStatus === 'reserved' && snapshot.reservedBy !== trimmedContributor;

    setSnapshot((prev) => ({
      ...prev,
      version: nextVersion,
      status: nextStatus,
      // The 409 payload does not name the winning contributor. When the status
      // moved to reserved, show it as held by another contributor until refresh.
      reservedBy: nextStatus === 'reserved' && reservedByOther ? undefined : prev.reservedBy,
    }));
    setConflict({
      message:
        `${details.message} This bounty is now at version ${nextVersion} with status ` +
        `${label}. Your address was kept.`,
      currentVersion: nextVersion,
      currentStatus: nextStatus,
    });
    setError(null);
    setNotice(null);
    setAnnouncement(
      `Version conflict. Bounty is now at version ${nextVersion}, reservation status ${label}. ` +
        (nextStatus === 'open'
          ? 'Refresh the bounty and retry to use the current version.'
          : 'Another contributor holds this bounty.')
    );
  }

  function applyResolved(updated: Bounty) {
    setResolved(true);
    setConflict(null);
    setError(null);
    setAnnouncement(
      `Bounty reserved. Status ${statusLabel(updated.status)}, current version ${updated.version}.`
    );
  }

  async function submitReservation(address: string, expectedVersion: number) {
    try {
      const updated = await reserveBounty(snapshot.id, address, expectedVersion);
      applyResolved(updated);
      await onReserved(updated);
    } catch (err) {
      const details = readConflict(err);
      if (details) {
        applyConflict(details);
        toast.error(details.message);
      } else {
        const message = err instanceof Error ? err.message : 'Failed to reserve bounty.';
        setError(message);
        setAnnouncement(`Reservation failed: ${message}`);
        toast.error(message);
      }
    }
  }

  async function runExclusive(task: () => Promise<void>) {
    if (inFlightRef.current || resolved) return;
    inFlightRef.current = true;
    setSubmitting(true);
    try {
      await task();
    } finally {
      inFlightRef.current = false;
      setSubmitting(false);
    }
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setTouched(true);
    if (validationError) {
      setAnnouncement(validationError);
      return;
    }
    void runExclusive(async () => {
      setError(null);
      setNotice(null);
      await submitReservation(trimmedContributor, snapshot.version);
    });
  }

  function handleRefresh() {
    void runExclusive(async () => {
      setError(null);
      try {
        const latest = await getBounty(snapshot.id);
        const latestSnapshot = snapshotFrom(latest);
        setSnapshot(latestSnapshot);

        const address = contributor.trim();
        if (latest.status === 'reserved' && latest.contributor === address) {
          setConflict(null);
          setNotice(
            `You already reserved this bounty at version ${latest.version}. No new reservation request was sent.`
          );
          setAnnouncement(
            `You already reserved this bounty. Current version ${latest.version}, status reserved.`
          );
          return;
        }

        if (latest.status !== 'open') {
          setConflict(null);
          const holder = latest.contributor ? ` by ${latest.contributor}` : '';
          setNotice(
            `This bounty is now ${statusLabel(latest.status)}${holder}. It can no longer be reserved.`
          );
          setAnnouncement(
            `Bounty is now ${statusLabel(latest.status)}${holder}. Reservation is not possible.`
          );
          return;
        }

        if (validationError) {
          setConflict(null);
          setNotice('Bounty is still open. Correct the contributor address and retry.');
          setAnnouncement('Bounty is still open. Correct the contributor address and retry.');
          return;
        }

        // Still open: retry with the refreshed version and the preserved address.
        setConflict(null);
        await submitReservation(address, latest.version);
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Failed to refresh the bounty. Please try again.';
        setError(message);
        setAnnouncement(`Refresh failed: ${message}`);
        toast.error(message);
      }
    });
  }

  function requestClose() {
    if (submitting) return;
    onClose();
  }

  function handleCancel(event: React.SyntheticEvent) {
    event.preventDefault();
    requestClose();
  }

  function handleDialogClick(event: React.MouseEvent<HTMLDialogElement>) {
    if (event.target === dialogRef.current) requestClose();
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLDialogElement>) {
    if (event.key === 'Escape') {
      event.preventDefault();
      requestClose();
      return;
    }
    if (event.key !== 'Tab') return;

    const dialog = dialogRef.current;
    if (!dialog) return;
    const focusable = Array.from(
      dialog.querySelectorAll<HTMLElement>(
        'input:not([disabled]):not([type="hidden"]), button:not([disabled])'
      )
    );
    if (focusable.length === 0) {
      event.preventDefault();
      dialog.focus();
      return;
    }
    const activeIndex = focusable.indexOf(document.activeElement as HTMLElement);
    const nextIndex = event.shiftKey
      ? activeIndex <= 0
        ? focusable.length - 1
        : activeIndex - 1
      : activeIndex === -1 || activeIndex === focusable.length - 1
        ? 0
        : activeIndex + 1;
    event.preventDefault();
    focusable[nextIndex]?.focus();
  }

  const status = statusLabel(snapshot.status);
  const reservedByText =
    snapshot.status === 'reserved'
      ? snapshot.reservedBy
        ? snapshot.reservedBy
        : 'Another contributor'
      : 'Not reserved';

  return (
    <dialog
      ref={dialogRef}
      className="reserve-modal"
      onClick={handleDialogClick}
      onCancel={handleCancel}
      onKeyDown={handleKeyDown}
      aria-labelledby="reserve-modal-title"
      aria-describedby="reserve-modal-description"
      aria-modal="true"
      data-testid="reserve-dialog"
    >
      <div className="reserve-modal__inner">
        <div className="reserve-modal__header">
          <div>
            <span className="panel-kicker">Contributor reservation</span>
            <h2 id="reserve-modal-title">Reserve bounty</h2>
          </div>
        </div>

        <p id="reserve-modal-description" className="reserve-modal__intro">
          Check the owner, current version, and reservation status for{' '}
          <strong>{snapshot.title}</strong>. Reserving sends one request for the version you
          reviewed.
        </p>

        <section className="reserve-modal__summary" aria-label="Bounty summary">
          <dl className="reserve-modal__facts">
            <div>
              <dt>Owner</dt>
              <dd data-testid="reserve-summary-owner" title={snapshot.maintainer}>
                {snapshot.owner || 'Unknown owner'}
              </dd>
            </div>
            <div>
              <dt>Current version</dt>
              <dd data-testid="reserve-summary-version">{snapshot.version}</dd>
            </div>
            <div>
              <dt>Reservation status</dt>
              <dd data-testid="reserve-summary-status">{status}</dd>
            </div>
            <div>
              <dt>Reserved by</dt>
              <dd
                data-testid="reserve-summary-reserved-by"
                title={snapshot.reservedBy ?? undefined}
              >
                {reservedByText}
              </dd>
            </div>
          </dl>
          <p className="reserve-modal__maintainer">
            Maintainer: <span title={snapshot.maintainer}>{shortAddress(snapshot.maintainer)}</span>
          </p>
        </section>

        <div
          className="sr-only"
          role="status"
          aria-live="polite"
          aria-atomic="true"
          data-testid="reserve-announcement"
        >
          {announcement}
        </div>

        {conflict && (
          <div
            className="error-banner reserve-modal__conflict"
            role="alert"
            data-testid="reserve-conflict-alert"
          >
            <AlertTriangle size={20} aria-hidden="true" />
            <div>
              <strong className="reserve-modal__conflict-title">Version conflict</strong>
              <p className="reserve-modal__conflict-text">{conflict.message}</p>
              <p className="reserve-modal__conflict-hint">
                {canRefreshRetry
                  ? 'Refresh the bounty to load the latest version. Your address is kept and the retry uses the refreshed version.'
                  : 'Another contributor holds this bounty. Refresh to see the current holder, or close this dialog.'}
              </p>
            </div>
          </div>
        )}

        {notice && (
          <div
            ref={noticeRef}
            className="reserve-modal__notice"
            role="status"
            tabIndex={-1}
            data-testid="reserve-notice"
          >
            {notice}
          </div>
        )}

        {error && (
          <div className="error-banner" role="alert" data-testid="reserve-error-alert">
            {error}
          </div>
        )}

        <form className="reserve-modal__form" onSubmit={handleSubmit} noValidate>
          <label htmlFor="reserve-contributor">
            Contributor Stellar address
            <input
              ref={firstInputRef}
              id="reserve-contributor"
              type="text"
              value={contributor}
              onChange={(event) => setContributor(event.target.value)}
              onBlur={() => setTouched(true)}
              placeholder="G... (56 chars)"
              autoComplete="off"
              spellCheck={false}
              aria-invalid={showValidationError}
              aria-describedby={
                showValidationError
                  ? 'reserve-contributor-hint reserve-contributor-error'
                  : 'reserve-contributor-hint'
              }
              disabled={submitting || resolved}
            />
            <small id="reserve-contributor-hint" className="field-hint">
              Your Stellar public key (starts with &apos;G&apos;, 56 characters). It is kept if
              the bounty changed and you retry.
            </small>
            {showValidationError && validationError && (
              <small id="reserve-contributor-error" className="field-error" role="alert">
                {validationError}
              </small>
            )}
          </label>

          <div className="reserve-modal__actions">
            <button
              type="button"
              className="ghost-button"
              onClick={requestClose}
              disabled={submitting}
            >
              Close
            </button>

            {conflict ? (
              <button
                ref={retryButtonRef}
                type="button"
                className="primary-button"
                onClick={handleRefresh}
                disabled={submitting || resolved}
                data-testid="reserve-retry-button"
              >
                <RefreshCw size={16} aria-hidden="true" />
                {submitting
                  ? 'Refreshing...'
                  : canRefreshRetry
                    ? 'Refresh and retry'
                    : 'Refresh status'}
              </button>
            ) : (
              <button
                ref={retryButtonRef}
                type="submit"
                className="primary-button"
                disabled={submitting || resolved}
                data-testid="reserve-submit-button"
              >
                {resolved ? 'Reserved' : submitting ? 'Reserving...' : 'Reserve bounty'}
              </button>
            )}
          </div>
        </form>

        <button
          type="button"
          className="modal-close-btn"
          aria-label="Close reservation dialog"
          onClick={requestClose}
          disabled={submitting}
        >
          <X size={18} aria-hidden="true" />
        </button>
      </div>
    </dialog>
  );
}
