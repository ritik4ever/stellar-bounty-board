import type { Bounty } from '../types';

export interface ReservationStateInfoProps {
  bounty: Bounty;
  compact?: boolean;
}

function formatOwner(contributor: string | undefined, compact: boolean): string {
  if (!contributor) return 'Unassigned';
  if (compact && contributor.length > 14) {
    return `${contributor.slice(0, 6)}...${contributor.slice(-4)}`;
  }
  return contributor;
}

/**
 * Displays the reservation owner, current optimistic-lock version, reservation
 * status, and accepted values/rules for concurrent contributor reservations
 * beside the relevant bounty action.
 */
export default function ReservationStateInfo({
  bounty,
  compact = false,
}: ReservationStateInfoProps) {
  if (bounty.status !== 'open' && bounty.status !== 'reserved') {
    return null;
  }

  const isReserved = bounty.status === 'reserved';
  const statusLabel = isReserved ? 'Reserved' : 'Open';
  const ownerDisplay = formatOwner(bounty.contributor, compact);

  return (
    <div
      className={`reservation-state-info${compact ? ' reservation-state-info--compact' : ''}`}
      data-testid="reservation-state-info"
      aria-label="Reservation state"
    >
      <div className="reservation-state-info__meta">
        <span data-testid="reservation-status">
          <strong>Reservation status:</strong> {statusLabel}
        </span>
        <span
          data-testid="reservation-owner"
          title={bounty.contributor ?? 'Unassigned'}
        >
          <strong>Owner:</strong> {ownerDisplay}
        </span>
        <span data-testid="reservation-version">
          <strong>Version:</strong> v{bounty.version}
        </span>
      </div>
      <p className="reservation-state-info__hint" data-testid="reservation-accepted-values">
        {isReserved
          ? 'Already reserved by the current owner; a second contributor cannot reserve this bounty until it is released or expires.'
          : `Accepts a valid Stellar address (G..., 56 chars) with expectedVersion v${bounty.version}. If two contributors reserve simultaneously, only the first matching v${bounty.version} succeeds and the other is rejected with a version conflict.`}
      </p>
    </div>
  );
}
