import React from 'react';
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
  Toaster: () => null,
}));

vi.mock('./api', () => ({
  reserveBounty: vi.fn(),
  getBounty: vi.fn(),
  ApiError: class ApiError extends Error {},
}));

import ReserveBountyDialog from './ReserveBountyDialog';
import type { Bounty } from './types';

const longBounty: Bounty = {
  id: 'BNTY-STELLAR-EXTRA-LONG-IDENTIFIER-FOR-320PX-RESERVATION-TESTING-1798',
  repo: 'ritik4ever/stellar-bounty-board',
  issueNumber: 1798,
  title:
    'Extremely Long Bounty Reservation Title Designed To Validate Wrapping And Readability At 320px With 200 Percent Text Zoom',
  summary: 'Reservation summary that must wrap without clipping controls.',
  maintainer: 'GBBDQGY5X7DMNQC56QOD3B5XW3Y7VUP6YEX22CQQG2MNW6S2HBLVTEST',
  contributor: 'GCZ4AHR7A74N2O72R26L64H3B5TESTCONTRIBUTOR44PXTAPTARGET001',
  tokenSymbol: 'XLM',
  amount: 2500,
  labels: [],
  status: 'open',
  createdAt: 1700000000,
  deadlineAt: 1700086400,
  version: 12,
  events: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  HTMLDialogElement.prototype.showModal = vi.fn(function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '');
  });
  HTMLDialogElement.prototype.close = vi.fn(function close(this: HTMLDialogElement) {
    this.removeAttribute('open');
  });
});

describe('ReserveBountyDialog narrow-width layout (#1798)', () => {
  // jsdom has no layout engine or media queries. These assertions check the
  // structure and class hooks that index.css turns into the 320px / 200% zoom
  // layout: stacked facts and actions, wrapping values, and 44px tap targets.
  it('keeps owner, version, status, and actions present inside a 320px container', () => {
    const { container } = render(
      <div style={{ width: '320px', maxWidth: '320px', overflowX: 'hidden' }}>
        <ReserveBountyDialog bounty={longBounty} onClose={() => {}} onReserved={() => {}} />
      </div>
    );

    expect(container.querySelector('.reserve-modal')).toBeInTheDocument();
    expect(screen.getByTestId('reserve-summary-owner')).toHaveTextContent('ritik4ever');
    expect(screen.getByTestId('reserve-summary-version')).toHaveTextContent('12');
    expect(screen.getByTestId('reserve-summary-status')).toHaveTextContent('Open');

    const facts = container.querySelector('.reserve-modal__facts');
    expect(facts).toBeInTheDocument();
    expect(facts?.querySelectorAll('dt')).toHaveLength(4);

    const actions = container.querySelector('.reserve-modal__actions');
    expect(actions).toBeInTheDocument();
    expect(actions?.querySelectorAll('button')).toHaveLength(2);
  });

  it('uses wrapping-safe summary and action structures instead of truncated controls', () => {
    const { container } = render(
      <ReserveBountyDialog bounty={longBounty} onClose={() => {}} onReserved={() => {}} />
    );

    const summary = container.querySelector('.reserve-modal__summary');
    expect(summary).toBeInTheDocument();

    const reservedBy = screen.getByTestId('reserve-summary-reserved-by');
    expect(reservedBy).toHaveAttribute('title', longBounty.contributor);

    // Actions are real buttons with explicit accessible names and no fixed width.
    const submit = screen.getByRole('button', { name: 'Reserve bounty' });
    expect(submit).toHaveClass('primary-button');
    expect(submit).not.toHaveAttribute('style');
  });
});
