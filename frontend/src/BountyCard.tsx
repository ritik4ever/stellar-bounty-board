import React, { memo, useEffect, useRef, useState, type ReactNode } from 'react';
import { statusCopy, actionCopy } from './constants';
import { type Bounty } from './types';
import BountyCountdown from './BountyCountdown';
import { xlmToUsd } from './utils';

/** Props for the BountyAmount sub-component. */
interface BountyAmountProps {
  bounty: Bounty;
}

/**
 * Displays the bounty amount with its token symbol, plus a USD
 * equivalent for USDC and XLM amounts.
 */
const BountyAmount = memo(function BountyAmount({ bounty }: BountyAmountProps) {
  const [usdAmount, setUsdAmount] = useState<string | null>(null);

  useEffect(() => {
    let active = true;

    if (bounty.tokenSymbol.toUpperCase() === 'USDC') {
      const formatted = new Intl.NumberFormat('en-US', {
        style: 'currency',
        currency: 'USD',
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }).format(bounty.amount);
      setUsdAmount(formatted);
      return () => {
        active = false;
      };
    }

    if (bounty.tokenSymbol.toUpperCase() !== 'XLM') {
      setUsdAmount(null);
      return () => {
        active = false;
      };
    }

    setUsdAmount(null);
    void xlmToUsd(bounty.amount).then((value) => {
      if (active) {
        setUsdAmount(value);
      }
    });

    return () => {
      active = false;
    };
  }, [bounty.amount, bounty.tokenSymbol]);

  return (
    <div className="amount-chip">
      <strong>
        {bounty.amount} {bounty.tokenSymbol}
      </strong>
      {usdAmount && <span>{usdAmount}</span>}
    </div>
  );
});

/** Props for the BountyCard component. */
export interface BountyCardProps {
  /** The bounty data to render. */
  bounty: Bounty;
  /** Callback invoked when the card is clicked or activated via keyboard. */
  onOpen: (id: string) => void;
  /**
   * Render prop for action buttons (Reserve, Submit, Release, Refund).
   * The parent controls the actual button implementation so it can be
   * shared between the list view and the detail page.
   */
  renderActionButton: (
    bounty: Bounty,
    action: {
      action: 'reserve' | 'submit' | 'release' | 'refund';
      label: string;
      title: string;
    }
  ) => ReactNode;
  /** If true, this card is the last item in the current list. */
  isLast?: boolean;
  /** If true, more bounties are available to load. */
  hasMore?: boolean;
  /** If true, a request to load more bounties is in progress. */
  isLoadingMore?: boolean;
  /** Called when the user scrolls near the end of the list. */
  onLoadMore?: () => void;
  /**
   * Optional multi-select control (#829). When provided, a checkbox is
   * rendered on the card so the maintainer can select several bounties and
   * run a bulk release/refund from the toolbar.
   */
  selection?: {
    selected: boolean;
    onToggle: () => void;
  };
}

/** Truncate a Stellar public key to a short display form. */
function shortAddress(value: string): string {
  return `${value.slice(0, 6)}...${value.slice(-4)}`;
}

/**
 * Returns `true` when `target` is (or is inside) an interactive element
 * such as a link, button, input, or any element with a button/link role.
 * Used to prevent card-level click handlers from swallowing clicks on
 * controls inside the card.
 */
function isInteractiveTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    Boolean(
      target.closest('a, button, input, select, textarea, summary, [role="button"], [role="link"]')
    )
  );
}

/**
 * A CountyCard that displays a single bounty's summary.
 *
 * Shows the bounty status, title, reward amount, meta information
 * (issue link, deadline, maintainer, contributor), labels, and
 * action buttons.
 */
const BountyCard = memo(function BountyCard({
  bounty,
  onOpen,
  renderActionButton,
  isLast = false,
  hasMore = false,
  isLoadingMore = false,
  onLoadMore,
  selection,
}: BountyCardProps) {
  const cardRef = useRef<HTMLElement | null>(null);
  const isLoadingMoreRef = useRef(isLoadingMore);
  const onLoadMoreRef = useRef(onLoadMore);

  useEffect(() => {
    isLoadingMoreRef.current = isLoadingMore;
  }, [isLoadingMore]);

  useEffect(() => {
    onLoadMoreRef.current = onLoadMore;
  }, [onLoadMore]);

  useEffect(() => {
    const node = cardRef.current;
    if (!node || !isLast || !hasMore || !onLoadMoreRef.current) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting && !isLoadingMoreRef.current && onLoadMoreRef.current) {
          onLoadMoreRef.current();
        }
      },
      { rootMargin: '200px', threshold: 0.1 }
    );

    observer.observe(node);
    return () => observer.disconnect();
  }, [isLast, hasMore]);

  const openCard = () => onOpen(bounty.id);

  return (
    <article
      className="bounty-card"
      tabIndex={0}
      ref={cardRef}
      aria-label={`Bounty: ${bounty.title}. Press Enter or Space to open details.`}
      onClick={(event) => {
        if (isInteractiveTarget(event.target) && event.target !== event.currentTarget) return;
        openCard();
      }}
      onKeyDown={(event) => {
        if (isInteractiveTarget(event.target) && event.target !== event.currentTarget) return;
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          openCard();
        }
      }}
    >
      <div className="bounty-card__top">
        <div>
          {selection && (
            <label className="bounty-card__select" onClick={(event) => event.stopPropagation()}>
              <input
                type="checkbox"
                checked={selection.selected}
                onChange={selection.onToggle}
                aria-label={`Select ${bounty.id} for bulk action`}
              />
            </label>
          )}
          <span
            className={`status-pill status-pill--${bounty.status}`}
            title={`${statusCopy[bounty.status]?.label}: ${statusCopy[bounty.status]?.description}`}
            aria-label={`Status: ${statusCopy[bounty.status]?.label}. ${statusCopy[bounty.status]?.description}`}
            data-testid="bounty-card-status-pill"
          >
            {statusCopy[bounty.status]?.label ?? bounty.status}
          </span>
          <h3>{bounty.title}</h3>
        </div>
        <BountyAmount bounty={bounty} />
      </div>

      <p className="bounty-summary">{bounty.summary}</p>

      <div className="meta-grid">
        <div>
          <span className="meta-label">Issue</span>
          <strong>
            <a
              className="inline-link"
              href={`https://github.com/${bounty.repo}/issues/${bounty.issueNumber}`}
              target="_blank"
              rel="noreferrer"
            >
              {bounty.repo} #{bounty.issueNumber}
            </a>
          </strong>
        </div>
        <div>
          <span className="meta-label">Deadline</span>
          <strong>
            <BountyCountdown deadlineAt={bounty.deadlineAt} status={bounty.status} />
          </strong>
        </div>
        <div>
          <span className="meta-label">Maintainer</span>
          <strong title={bounty.maintainer}>{shortAddress(bounty.maintainer)}</strong>
        </div>
        <div>
          <span className="meta-label">Contributor</span>
          <strong title={bounty.contributor}>
            {bounty.contributor ? shortAddress(bounty.contributor) : 'Open'}
          </strong>
        </div>
      </div>

      <div className="chip-row">
        {bounty.labels.map((label) => (
          <span className="chip" key={label.name}>
            {label.name}
          </span>
        ))}
      </div>

      <div className="action-row">
        {(actionCopy[bounty.status] ?? []).map((action) => renderActionButton(bounty, action))}
      </div>

      {isLast && isLoadingMore && (
        <div className="loading-indicator" role="status">
          <span className="spinner" aria-hidden="true" />
          Loading more...
        </div>
      )}
    </article>
  );
});

export default BountyCard;
