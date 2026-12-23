import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import DisputePanel from './DisputePanel';
import type { Bounty } from './types';
import * as api from './api';

vi.mock('./api', () => ({
  disputeBounty: vi.fn(),
  resolveDisputeBounty: vi.fn(),
}));

const ARBITER_ADDR = 'GARBITER5X7DMNQC56QOD3B5XW3Y7VUP6YEX22CQQG2MNW6S2HBLV001';
const MAINTAINER_ADDR = 'GMAINTAIN5X7DMNQC56QOD3B5XW3Y7VUP6YEX22CQQG2MNW6S2HBL002';
const CONTRIBUTOR_ADDR = 'GCONTRIB5X7DMNQC56QOD3B5XW3Y7VUP6YEX22CQQG2MNW6S2HBLV003';

function makeDisputedBounty(deadlineOffsetSeconds: number): Bounty {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    id: 'BNTY-DISPUTE-BOUNDARY-1810',
    repo: 'stellar/stellar-bounty-board',
    issueNumber: 1810,
    title: 'Disputed bounty near resolution boundary',
    summary: 'Escrow dispute awaiting arbiter decision.',
    maintainer: MAINTAINER_ADDR,
    contributor: CONTRIBUTOR_ADDR,
    tokenSymbol: 'XLM',
    amount: 1250,
    labels: [],
    status: 'disputed',
    createdAt: nowSec - 86400 * 5,
    deadlineAt: nowSec + deadlineOffsetSeconds,
    disputedAt: nowSec - 3600,
    disputeReason: 'Deliverable scope mismatch requires arbiter decision.',
    events: [],
    version: 3,
  };
}

describe('DisputePanel boundary states and narrow-width usability (#1810, #1813)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('explains boundary state, authorized arbiter, decision, and escrow destinations before acting (#1810)', () => {
    const bounty = makeDisputedBounty(3600); // 1h before deadline -> near boundary

    render(
      <DisputePanel
        bounty={bounty}
        configuredArbiterAddress={ARBITER_ADDR}
        formatTimestamp={(t) => (t ? `TS:${t}` : '')}
      />
    );

    const summary = screen.getByTestId('dispute-boundary-summary');
    expect(summary).toBeInTheDocument();

    expect(screen.getByTestId('dispute-boundary-state')).toHaveTextContent(
      /near permitted resolution boundary/i
    );
    expect(screen.getByTestId('dispute-authorized-arbiter')).toHaveTextContent(ARBITER_ADDR);
    expect(screen.getByTestId('dispute-accepted-values')).toHaveTextContent(/G\.\.\./i);
    expect(screen.getByTestId('dispute-accepted-values')).toHaveTextContent(/64-char hex/i);

    const destinations = screen.getByTestId('dispute-escrow-destinations');
    expect(destinations).toHaveTextContent(/Release to Contributor/i);
    expect(destinations).toHaveTextContent(`1250 XLM`);
    expect(destinations).toHaveTextContent(CONTRIBUTOR_ADDR);
    expect(destinations).toHaveTextContent(/Refund to Maintainer/i);
    expect(destinations).toHaveTextContent(MAINTAINER_ADDR);
  });

  it('warns when entered arbiter key differs from configured arbiter and resolves with API double', async () => {
    const user = userEvent.setup();
    const bounty = makeDisputedBounty(1800);
    const resolvedBounty: Bounty = { ...bounty, status: 'released' };
    vi.mocked(api.resolveDisputeBounty).mockResolvedValue(resolvedBounty);

    const onBountyUpdated = vi.fn();
    render(
      <DisputePanel
        bounty={bounty}
        configuredArbiterAddress={ARBITER_ADDR}
        onBountyUpdated={onBountyUpdated}
      />
    );

    const arbiterInput = screen.getByTestId('arbiter-address-input');
    await user.clear(arbiterInput);
    await user.type(arbiterInput, 'GOTHERARBITERKEY0000000000000000000000000000000000000000');

    expect(screen.getByRole('note')).toHaveTextContent(/does not match the configured/i);

    await user.clear(arbiterInput);
    await user.type(arbiterInput, ARBITER_ADDR);
    expect(screen.queryByRole('note')).not.toBeInTheDocument();

    await user.click(screen.getByTestId('resolve-release-btn'));

    await waitFor(() => {
      expect(api.resolveDisputeBounty).toHaveBeenCalledWith(
        bounty.id,
        ARBITER_ADDR,
        true,
        undefined
      );
    });
    expect(onBountyUpdated).toHaveBeenCalledWith(resolvedBounty);
  });

  it('keeps actions, arbiter, decision, and escrow destination readable at 320px and 200% text zoom (#1813)', () => {
    const bounty = makeDisputedBounty(600); // 10m before deadline

    const { container } = render(
      <div
        style={{
          width: '320px',
          maxWidth: '320px',
          fontSize: '200%',
          overflowX: 'hidden',
        }}
      >
        <DisputePanel bounty={bounty} configuredArbiterAddress={ARBITER_ADDR} />
      </div>
    );

    const panel = container.querySelector('.dispute-panel');
    expect(panel).toBeInTheDocument();

    expect(screen.getByTestId('dispute-authorized-arbiter')).toBeVisible();
    expect(screen.getByTestId('dispute-escrow-destinations')).toBeVisible();

    const releaseBtn = screen.getByTestId('resolve-release-btn');
    const refundBtn = screen.getByTestId('resolve-refund-btn');
    expect(releaseBtn).toBeVisible();
    expect(refundBtn).toBeVisible();
    expect(releaseBtn).not.toBeDisabled();
    expect(refundBtn).not.toBeDisabled();
  });
});
