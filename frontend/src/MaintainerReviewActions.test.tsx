import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import BountyDetailPage from './BountyDetailPage';
import App from './App';
import type { Bounty, BountyStatus } from './types';
import * as api from './api';

vi.mock('./api', () => ({
  listBounties: vi.fn(),
  listOpenIssues: vi.fn(),
  getBounty: vi.fn(),
  createBounty: vi.fn(),
  reserveBounty: vi.fn(),
  submitBounty: vi.fn(),
  releaseBounty: vi.fn(),
  refundBounty: vi.fn(),
  releaseBountySigned: vi.fn(),
  refundBountySigned: vi.fn(),
  bulkBountyAction: vi.fn(),
  extendDeadline: vi.fn(),
  disputeBounty: vi.fn(),
  resolveDisputeBounty: vi.fn(),
  getBountyStats: vi.fn(),
  getContributorLeaderboard: vi.fn(),
}));

const mockSignPayload = vi.fn();

vi.mock('./hooks/useFreighter', () => ({
  useFreighter: () => ({
    isInstalled: true,
    isConnected: true,
    publicKey: 'GMAINTAIN5X7DMNQC56QOD3B5XW3Y7VUP6YEX22CQQG2MNW6S2HBL002',
    network: 'TESTNET',
    isOnCorrectNetwork: true,
    connect: vi.fn(),
    disconnect: vi.fn(),
    signPayload: mockSignPayload,
    error: null,
  }),
}));

const defaultStatusCopy: Record<BountyStatus, { label: string; description: string }> = {
  open: { label: 'Open', description: 'Available for work' },
  reserved: { label: 'Reserved', description: 'Claimed by contributor' },
  submitted: { label: 'Submitted', description: 'Work submitted for review' },
  released: { label: 'Released', description: 'Payment disbursed' },
  refunded: { label: 'Refunded', description: 'Funds returned to creator' },
  expired: { label: 'Expired', description: 'Deadline passed' },
  disputed: { label: 'Disputed', description: 'Under arbitration' },
};

const defaultActionCopy = {
  open: [{ action: 'reserve' as const, label: 'Reserve', title: 'Reserve this bounty' }],
  reserved: [{ action: 'submit' as const, label: 'Submit Work', title: 'Submit work for review' }],
  submitted: [
    { action: 'release' as const, label: 'Release Payment', title: 'Release bounty funds' },
    { action: 'refund' as const, label: 'Refund Bounty', title: 'Refund bounty to maintainer' },
  ],
  released: [],
  refunded: [],
  expired: [],
  disputed: [],
};

function makeSubmittedBountyAtDeadline(): Bounty {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    id: 'BNTY-REVIEW-DEADLINE-1808',
    repo: 'stellar/stellar-bounty-board',
    issueNumber: 1808,
    title: 'Submitted bounty at review deadline',
    summary: 'Contributor submitted PR for maintainer review.',
    maintainer: 'GMAINTAIN5X7DMNQC56QOD3B5XW3Y7VUP6YEX22CQQG2MNW6S2HBL002',
    contributor: 'GCONTRIB5X7DMNQC56QOD3B5XW3Y7VUP6YEX22CQQG2MNW6S2HBLV003',
    tokenSymbol: 'XLM',
    amount: 750,
    labels: [{ name: 'review', color: '1f883d' }],
    status: 'submitted',
    createdAt: nowSec - 86400 * 3,
    submittedAt: nowSec - 3600,
    deadlineAt: nowSec, // right at the review deadline
    submissionUrl: 'https://github.com/stellar/stellar-bounty-board/pull/999',
    events: [],
    version: 2,
  };
}

describe('Maintainer review actions narrow-width & edge/failure states (#1808, #1809)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.history.pushState({}, '', '/');
    vi.spyOn(window, 'prompt').mockReturnValue('');
  });

  it('keeps review eligibility, amount, payout status, and actions readable at 320px and 200% zoom (#1808)', () => {
    const bounty = makeSubmittedBountyAtDeadline();

    render(
      <div
        style={{
          width: '320px',
          maxWidth: '320px',
          fontSize: '200%',
          overflowX: 'hidden',
        }}
      >
        <BountyDetailPage
          bounty={bounty}
          loading={false}
          onBack={() => {}}
          owner="stellar"
          avatarUrl=""
          statusCopy={defaultStatusCopy}
          actionCopy={defaultActionCopy}
          renderActionButton={(_b, action) => (
            <button
              key={action.action}
              type="button"
              className={action.action === 'refund' ? 'ghost-button' : 'secondary-button'}
              data-testid={`action-button-${action.action}`}
            >
              {action.label}
            </button>
          )}
          formatTimestamp={(t) => (t ? `TS:${t}` : '')}
        />
      </div>
    );

    expect(screen.getByTestId('maintainer-review-summary')).toBeVisible();
    expect(screen.getByTestId('review-eligibility-status')).toHaveTextContent(
      /at review deadline/i
    );
    expect(screen.getByTestId('review-payout-amount')).toHaveTextContent('750 XLM');
    expect(screen.getByTestId('review-payout-status')).toHaveTextContent(
      /pending maintainer release/i
    );

    expect(screen.getByTestId('action-button-release')).toBeVisible();
    expect(screen.getByTestId('action-button-refund')).toBeVisible();
  });

  it('surfaces recovery state on unknown release result after signature and prevents duplicate submission (#1809)', async () => {
    const user = userEvent.setup();
    const bounty = makeSubmittedBountyAtDeadline();

    window.history.pushState({}, '', `/bounties/${bounty.id}`);
    vi.mocked(api.getBounty).mockResolvedValue(bounty);
    vi.mocked(api.listBounties).mockResolvedValue({
      data: [bounty],
      total: 1,
      page: 1,
      hasMore: false,
    });
    vi.mocked(api.listOpenIssues).mockResolvedValue([]);

    // Hold release promise so we can test duplicate click prevention while in-flight
    let rejectRelease!: (err: Error) => void;
    const releasePromise = new Promise<Bounty>((_resolve, reject) => {
      rejectRelease = reject;
    });

    mockSignPayload.mockResolvedValue({
      signature: 'signed-payload-hex',
      publicKey: bounty.maintainer,
    });
    vi.mocked(api.releaseBountySigned).mockReturnValue(releasePromise);

    render(<App />);

    const releaseBtn = await screen.findByTestId('action-button-release');
    expect(screen.getByTestId('review-eligibility-status')).toHaveTextContent(
      /at review deadline/i
    );
    expect(screen.getByTestId('review-payout-amount')).toHaveTextContent('750 XLM');

    // Click release twice rapidly while request is in flight
    await user.click(releaseBtn);
    await user.click(releaseBtn);

    await waitFor(() => {
      expect(mockSignPayload).toHaveBeenCalledTimes(1);
      expect(api.releaseBountySigned).toHaveBeenCalledTimes(1);
    });

    // Simulate unknown result / network timeout after signature
    rejectRelease(new Error('Gateway timeout'));

    const recoveryAlert = await screen.findByTestId('review-recovery-alert');
    expect(recoveryAlert).toHaveTextContent(/payout status is unknown/i);
    expect(screen.getByTestId('review-payout-status')).toHaveTextContent(
      /unknown after signature/i
    );

    // Recover by refreshing status
    const refreshedBounty: Bounty = {
      ...bounty,
      status: 'released',
      releasedTxHash: 'a'.repeat(64),
    };
    vi.mocked(api.getBounty).mockResolvedValue(refreshedBounty);

    await user.click(screen.getByTestId('review-recovery-refresh-btn'));

    await waitFor(() => {
      expect(screen.queryByTestId('review-recovery-alert')).not.toBeInTheDocument();
    });
    expect(api.getBounty).toHaveBeenCalledWith(bounty.id);
  });
});
