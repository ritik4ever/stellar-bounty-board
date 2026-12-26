import { FormEvent, useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckSquare, Clock, Square, X } from "lucide-react";
import type { Bounty } from "./types";

export interface SubmissionFormData {
  contributor: string;
  prLink: string;
  testsWritten: boolean;
  notes: string;
}

/**
 * Required pre-flight checklist. A contributor cannot submit a PR link until
 * every one of these items has been explicitly acknowledged.
 */
export const CHECKLIST_ITEMS = [
  {
    id: "check-linked",
    label: "PR is linked to the correct issue",
    hint: "Your PR references the issue this bounty tracks",
  },
  {
    id: "check-pr-desc",
    label: "PR description explains the changes",
    hint: "The PR has a clear title and description",
  },
  {
    id: "check-ci",
    label: "All CI checks pass",
    hint: "Tests, lint, and build are green on the PR",
  },
] as const;

type ChecklistId = (typeof CHECKLIST_ITEMS)[number]["id"];

interface Props {
  bounty: Bounty;
  initialData?: Partial<SubmissionFormData>;
  submitting: boolean;
  error: string | null;
  onSubmit: (data: SubmissionFormData) => void;
  onClose: () => void;
}

const STELLAR_PUBLIC_KEY_REGEX = /^G[A-Z0-9]{55}$/;

function validateUrl(value: string): string | null {
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      return "URL must start with http:// or https://";
    }
    return null;
  } catch {
    return "Enter a valid URL (e.g. https://github.com/owner/repo/pull/1)";
  }
}

/**
 * Returns the "owner/repo" segment from a GitHub URL, or null if the URL is
 * not a recognisable GitHub PR/compare/branch URL.
 *
 * Examples that match:
 *   https://github.com/owner/repo/pull/1  → "owner/repo"
 *   https://github.com/owner/repo/tree/branch → "owner/repo"
 */
function extractGitHubRepo(urlString: string): string | null {
  try {
    const url = new URL(urlString.trim());
    if (url.hostname !== "github.com") return null;
    // pathname starts with "/" then "owner/repo/..."
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts.length < 2) return null;
    return `${parts[0]}/${parts[1]}`;
  } catch {
    return null;
  }
}

/**
 * Returns seconds remaining until `deadlineAt` (Unix timestamp). Negative
 * when the deadline has already passed.
 */
function secondsUntil(deadlineAt: number): number {
  return deadlineAt - Math.floor(Date.now() / 1000);
}

/** Format a countdown as "Xm Ys" or "Xd Yh" for screen-reader announcements. */
function formatCountdown(seconds: number): string {
  if (seconds <= 0) return "expired";
  if (seconds < 3600) {
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return `${m}m ${s}s`;
  }
  if (seconds < 86400) {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    return `${h}h ${m}m`;
  }
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  return `${d}d ${h}h`;
}

/** Warning threshold: reservation expiry warning shows when ≤ 5 minutes remain. */
const EXPIRY_WARNING_THRESHOLD_SECONDS = 5 * 60;
/** Tick interval for the countdown clock (1 second). */
const TICK_INTERVAL_MS = 1000;

export default function SubmissionChecklistModal({
  bounty,
  initialData,
  submitting,
  error,
  onSubmit,
  onClose,
}: Props) {
  const [contributor, setContributor] = useState(initialData?.contributor ?? bounty.contributor ?? "");
  const [prLink, setPrLink] = useState(initialData?.prLink ?? "");
  const [testsWritten] = useState(initialData?.testsWritten ?? false);
  const [notes, setNotes] = useState(initialData?.notes ?? "");
  const [checklist, setChecklist] = useState<Record<ChecklistId, boolean>>(() =>
    CHECKLIST_ITEMS.reduce(
      (acc, item) => ({ ...acc, [item.id]: false }),
      {} as Record<ChecklistId, boolean>,
    ),
  );

  const allChecked = CHECKLIST_ITEMS.every((item) => checklist[item.id]);
  const [touched, setTouched] = useState({ contributor: false, prLink: false });

  // ── Reservation-expiry countdown ──────────────────────────────────────────
  const [secondsLeft, setSecondsLeft] = useState(() => secondsUntil(bounty.deadlineAt));

  useEffect(() => {
    const timer = window.setInterval(() => {
      setSecondsLeft(secondsUntil(bounty.deadlineAt));
    }, TICK_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [bounty.deadlineAt]);

  const isExpired = secondsLeft <= 0;
  const isExpiryImminent =
    !isExpired && secondsLeft <= EXPIRY_WARNING_THRESHOLD_SECONDS;

  // ── Wrong-repo PR URL detection ───────────────────────────────────────────
  const prRepo = prLink.trim() ? extractGitHubRepo(prLink) : null;
  const isWrongRepo =
    prRepo !== null && prRepo.toLowerCase() !== bounty.repo.toLowerCase();

  // ── Focus management ──────────────────────────────────────────────────────
  const dialogRef = useRef<HTMLDialogElement>(null);
  const firstInputRef = useRef<HTMLInputElement>(null);
  const expiryWarningRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    dialogRef.current?.showModal();
    firstInputRef.current?.focus();
  }, []);

  // When the reservation has just expired, move focus to the expiry banner so
  // screen-reader users are immediately informed without polling the live
  // region.
  const prevExpiredRef = useRef(false);
  useEffect(() => {
    if (isExpired && !prevExpiredRef.current && expiryWarningRef.current) {
      expiryWarningRef.current.focus();
    }
    prevExpiredRef.current = isExpired;
  }, [isExpired]);

  // Close on backdrop click
  function handleDialogClick(e: React.MouseEvent<HTMLDialogElement>) {
    if (e.target === dialogRef.current) onClose();
  }

  // Close on native cancel (Escape via browser)
  function handleCancel(e: React.SyntheticEvent) {
    e.preventDefault();
    onClose();
  }

  function handleDialogKeyDown(e: React.KeyboardEvent<HTMLDialogElement>) {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
      return;
    }

    if (e.key !== "Tab") return;

    const dialog = dialogRef.current;
    if (!dialog) return;

    const orderedFocusable = [
      firstInputRef.current,
      dialog.querySelector<HTMLElement>('input[type="url"]:not(:disabled)'),
      dialog.querySelector<HTMLElement>('.checklist-item__toggle:not(:disabled)'),
      dialog.querySelector<HTMLElement>('textarea:not(:disabled)'),
      ...Array.from(dialog.querySelectorAll<HTMLElement>('.submission-modal__actions button:not(:disabled)')),
      dialog.querySelector<HTMLElement>('.modal-close-btn:not(:disabled)'),
    ].filter((element): element is HTMLElement => Boolean(element));

    if (orderedFocusable.length === 0) {
      e.preventDefault();
      dialog.focus();
      return;
    }

    const currentIndex = orderedFocusable.findIndex((element) => element === document.activeElement);
    const nextIndex = e.shiftKey
      ? (currentIndex <= 0 ? orderedFocusable.length - 1 : currentIndex - 1)
      : (currentIndex === -1 || currentIndex === orderedFocusable.length - 1 ? 0 : currentIndex + 1);

    e.preventDefault();
    orderedFocusable[nextIndex].focus();
  }

  const contributorError =
    touched.contributor && contributor.trim() && !STELLAR_PUBLIC_KEY_REGEX.test(contributor.trim())
      ? "Enter a Stellar public key (starts with 'G', 56 characters)"
      : touched.contributor && !contributor.trim()
        ? "Contributor address is required"
        : null;

  const prLinkError =
    touched.prLink && !prLink.trim()
      ? "PR or demo link is required"
      : touched.prLink && prLink.trim()
        ? validateUrl(prLink)
        : null;

  const isValid =
    STELLAR_PUBLIC_KEY_REGEX.test(contributor.trim()) &&
    prLink.trim() !== "" &&
    validateUrl(prLink) === null &&
    allChecked;

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setTouched({ contributor: true, prLink: true });
    if (!isValid) return;
    onSubmit({
      contributor: contributor.trim(),
      prLink: prLink.trim(),
      testsWritten,
      notes: notes.trim(),
    });
  }

  // Descriptive subtitle for screen readers: identifies the bounty, contributor,
  // and submission repo so AT users always know what they are acting on.
  const modalDescriptionId = "submission-modal-description";
  const countdownLabelId = "submission-modal-countdown";

  return (
    <dialog
      ref={dialogRef}
      className="submission-modal"
      onClick={handleDialogClick}
      onCancel={handleCancel}
      onKeyDown={handleDialogKeyDown}
      aria-labelledby="modal-title"
      aria-describedby={modalDescriptionId}
      aria-modal="true"
    >
      {/* Screen-reader-only context summary */}
      <p id={modalDescriptionId} className="sr-only">
        {`Submitting work for bounty "${bounty.title}" (issue #${bounty.issueNumber} in ${bounty.repo}). `}
        {contributor.trim()
          ? `Contributor address: ${contributor.trim()}. `
          : "Contributor address not yet entered. "}
        {prLink.trim() && validateUrl(prLink) === null
          ? `Submitted PR or demo: ${prLink.trim()}.`
          : "PR or demo URL not yet entered."}
      </p>

      {/* Polite live region for in-flight announcements */}
      <div
        aria-live="polite"
        aria-atomic="true"
        className="sr-only"
        data-testid="submission-live-region"
      >
        {isWrongRepo
          ? `Warning: the PR URL you entered points to ${prRepo}, but this bounty belongs to ${bounty.repo}.`
          : null}
        {isExpiryImminent && !isWrongRepo
          ? `Warning: your reservation expires in ${formatCountdown(secondsLeft)}.`
          : null}
      </div>

      {/* Assertive live region for critical deadline expiry */}
      <div
        aria-live="assertive"
        aria-atomic="true"
        className="sr-only"
        data-testid="submission-assertive-region"
      >
        {isExpired ? "Your reservation has expired. You can no longer submit." : null}
      </div>

      <div className="submission-modal__inner">
        <div className="submission-modal__header">
          <div>
            <span className="panel-kicker">Submission checklist</span>
            <h2 id="modal-title">Submit your work</h2>
          </div>
        </div>

        {/* Bounty identity summary — visible to all users */}
        <dl className="submission-modal__identity" aria-label="Bounty details">
          <div>
            <dt className="meta-label">Bounty</dt>
            <dd>
              <a
                href={`https://github.com/${bounty.repo}/issues/${bounty.issueNumber}`}
                target="_blank"
                rel="noreferrer"
                aria-label={`View issue #${bounty.issueNumber} in ${bounty.repo} on GitHub`}
              >
                {bounty.repo} #{bounty.issueNumber}
              </a>
            </dd>
          </div>
          <div>
            <dt className="meta-label">Title</dt>
            <dd>{bounty.title}</dd>
          </div>
          {bounty.contributor && (
            <div>
              <dt className="meta-label">Contributor</dt>
              <dd>
                <code className="address-code">{bounty.contributor}</code>
              </dd>
            </div>
          )}
          {bounty.deadlineAt && bounty.status === "reserved" && (
            <div>
              <dt className="meta-label" id={countdownLabelId}>
                Reservation expires
              </dt>
              <dd aria-labelledby={countdownLabelId}>
                <span
                  aria-label={
                    isExpired
                      ? "Reservation has expired"
                      : `${formatCountdown(secondsLeft)} remaining`
                  }
                  className={
                    isExpired
                      ? "countdown countdown--expired"
                      : isExpiryImminent
                        ? "countdown countdown--warning"
                        : "countdown"
                  }
                >
                  <Clock size={14} aria-hidden="true" />
                  {isExpired ? "Expired" : formatCountdown(secondsLeft)}
                </span>
              </dd>
            </div>
          )}
        </dl>

        <p className="submission-modal__intro">
          Review the checklist below before submitting{" "}
          <strong>{bounty.title}</strong>. Required fields are marked with *.
        </p>

        {/* Reservation-expired banner — receives focus when expiry triggers */}
        {isExpired && (
          <div
            ref={expiryWarningRef}
            className="error-banner reservation-expired-banner"
            role="alert"
            tabIndex={-1}
            data-testid="reservation-expired-banner"
            aria-label="Reservation expired — submission is no longer possible"
          >
            <AlertTriangle size={18} aria-hidden="true" />
            <span>
              Your reservation has expired. You can no longer submit work for this bounty.
              Please close this form and re-reserve the bounty if it is still available.
            </span>
          </div>
        )}

        {/* Expiry-imminent warning (non-blocking) */}
        {isExpiryImminent && !isExpired && (
          <div
            className="warn-banner reservation-expiring-banner"
            role="status"
            data-testid="reservation-expiring-banner"
            aria-label={`Reservation expires soon — ${formatCountdown(secondsLeft)} remaining`}
          >
            <Clock size={16} aria-hidden="true" />
            <span>
              Your reservation expires in{" "}
              <strong>{formatCountdown(secondsLeft)}</strong>. Submit before it runs out.
            </span>
          </div>
        )}

        {error && <div className="error-banner" role="alert">{error}</div>}

        <form className="submission-modal__form" onSubmit={handleSubmit} noValidate>
          {/* Contributor address */}
          <label>
            Contributor Stellar address *
            <input
              ref={firstInputRef}
              type="text"
              value={contributor}
              onChange={(e) => setContributor(e.target.value)}
              onBlur={() => setTouched((t) => ({ ...t, contributor: true }))}
              placeholder="G... (56 chars)"
              autoComplete="off"
              aria-invalid={Boolean(contributorError)}
              aria-describedby={contributorError ? "contributor-error" : "contributor-hint"}
              disabled={submitting || isExpired}
            />
            <small className="field-hint" id="contributor-hint">
              Your Stellar public key (starts with 'G', 56 characters)
            </small>
            {contributorError && (
              <small className="field-error" id="contributor-error" role="alert">
                {contributorError}
              </small>
            )}
          </label>

          {/* PR / demo link */}
          <label>
            Pull request or demo URL *
            <input
              type="url"
              value={prLink}
              onChange={(e) => setPrLink(e.target.value)}
              onBlur={() => setTouched((t) => ({ ...t, prLink: true }))}
              placeholder="https://github.com/owner/repo/pull/123"
              aria-invalid={Boolean(prLinkError) || isWrongRepo}
              aria-describedby={
                [
                  prLinkError ? "prlink-error" : null,
                  isWrongRepo ? "prlink-repo-warning" : null,
                  "prlink-hint",
                ]
                  .filter(Boolean)
                  .join(" ") || undefined
              }
              disabled={submitting || isExpired}
            />
            <small className="field-hint" id="prlink-hint">
              Link to your PR, branch, or live demo
            </small>
            {prLinkError && (
              <small className="field-error" id="prlink-error" role="alert">
                {prLinkError}
              </small>
            )}
            {/* Wrong-repo warning rendered under the PR URL field */}
            {isWrongRepo && (
              <small
                className="field-warn"
                id="prlink-repo-warning"
                role="alert"
                data-testid="wrong-repo-warning"
              >
                <AlertTriangle size={12} aria-hidden="true" />
                {` This PR is in `}
                <strong>{prRepo}</strong>
                {`, but the bounty is in `}
                <strong>{bounty.repo}</strong>
                {`. Check you have linked the correct repository.`}
              </small>
            )}
          </label>

          {/* Required pre-flight checklist — submission is blocked until all are checked */}
          <fieldset className="checklist-fieldset">
            <legend>Pre-submission checklist *</legend>

            {CHECKLIST_ITEMS.map((item) => (
              <ChecklistItem
                key={item.id}
                id={item.id}
                checked={checklist[item.id]}
                onChange={(value) =>
                  setChecklist((prev) => ({ ...prev, [item.id]: value }))
                }
                disabled={submitting || isExpired}
                label={item.label}
                hint={item.id === "check-linked" ? `Issue #${bounty.issueNumber} in ${bounty.repo}` : item.hint}
              />
            ))}

            {!allChecked && (
              <small className="field-hint checklist-fieldset__hint">
                Check every item above to enable submission.
              </small>
            )}
          </fieldset>

          {/* Notes */}
          <label>
            Notes for the maintainer
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Anything the maintainer should know about your approach, trade-offs, or follow-up work..."
              rows={3}
              disabled={submitting || isExpired}
            />
          </label>

          <div className="submission-modal__actions">
            <button
              type="button"
              className="ghost-button"
              onClick={onClose}
              disabled={submitting}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="primary-button"
              disabled={submitting || !isValid || isExpired}
              aria-disabled={submitting || !isValid || isExpired}
            >
              {submitting ? "Submitting..." : "Submit work"}
            </button>
          </div>
        </form>

        <button
          type="button"
          className="modal-close-btn"
          aria-label="Close"
          onClick={onClose}
          disabled={submitting}
        >
          <X size={18} />
        </button>
      </div>
    </dialog>
  );
}

function ChecklistItem({
  id,
  checked,
  onChange,
  disabled,
  label,
  hint,
}: {
  id: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled: boolean;
  label: string;
  hint: string;
}) {
  return (
    <div className="checklist-item">
      <button
        type="button"
        id={id}
        role="checkbox"
        aria-checked={checked}
        className={`checklist-item__toggle ${checked ? "checklist-item__toggle--checked" : ""}`}
        onClick={() => onChange(!checked)}
        disabled={disabled}
        aria-label={label}
        aria-describedby={`${id}-hint`}
      >
        {checked ? <CheckSquare size={18} /> : <Square size={18} />}
      </button>
      <div className="checklist-item__text">
        <label htmlFor={id} className={checked ? "checklist-item__label--done" : ""}>
          {label}
        </label>
        <small className="field-hint" id={`${id}-hint`}>{hint}</small>
      </div>
    </div>
  );
}
