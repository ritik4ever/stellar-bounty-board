import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Bounty, BountyStatus } from './types';

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
  Toaster: () => null,
}));

const mockFreighter = {
  isConnected: true,
  publicKey: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
  isOnCorrectNetwork: true,
  error: null,
  connecting: false,
  connect: vi.fn(),
  disconnect: vi.fn(),
  signPayload: vi.fn().mockResolvedValue({
    signature: 'mock-signature',
    publicKey: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
  }),
};

vi.mock('./hooks/useFreighter', () => ({
  useFreighter: () => mockFreighter,
}));

vi.mock('./api', () => ({
  bulkBountyAction: vi.fn(),
  createBounty: vi.fn(),
  exportReleasedPayoutsCsv: vi.fn(),
  getBounty: vi.fn(),
  listBounties: vi.fn(),
  listOpenIssues: vi.fn(),
  refundBountySigned: vi.fn(),
  releaseBountySigned: vi.fn(),
  reserveBounty: vi.fn(),
  submitBounty: vi.fn(),
}));

import * as api from './api';
import App from './App';
import { CHECKLIST_ITEMS } from './SubmissionChecklistModal';

const VALID_KEY = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';

function makeBounty(overrides: Partial<Bounty> & { id: string; title: string }): Bounty {
  return {
    repo: 'ritik4ever/stellar-bounty-board',
    issueNumber: 100,
    summary: 'Test bounty summary.',
    maintainer: VALID_KEY,
    tokenSymbol: 'XLM',
    amount: 250,
    labels: [{ name: 'frontend', color: '0e8a16' }],
    status: 'open' as BountyStatus,
    createdAt: 1_700_000_000,
    deadlineAt: 9_999_999_999,
    version: 1,
    events: [],
    ...overrides,
  };
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.clearAllMocks();
  window.history.pushState(null, '', '/');
  window.localStorage.clear();
  window.prompt = vi.fn();
  window.alert = vi.fn();

  HTMLDialogElement.prototype.showModal = vi.fn(function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '');
  });
  HTMLDialogElement.prototype.close = vi.fn(function close(this: HTMLDialogElement) {
    this.removeAttribute('open');
  });

  vi.mocked(api.listOpenIssues).mockResolvedValue([]);
});

describe('Bounty board filters edge and failure states (#1794)', () => {
  it('shows empty search state with 0 visible bounties and recovers when filters are cleared', async () => {
    const user = userEvent.setup();
    const initialBounties = [
      makeBounty({ id: 'BNTY-1', title: 'Implement wallet reconnect' }),
      makeBounty({ id: 'BNTY-2', title: 'Add pagination controls' }),
    ];

    vi.mocked(api.listBounties).mockImplementation(async (options) => {
      if (options.q === 'nonexistent-query') {
        return { data: [], total: 0, page: 1, pageSize: 10, hasMore: false };
      }
      return {
        data: initialBounties,
        total: initialBounties.length,
        page: 1,
        pageSize: 10,
        hasMore: false,
      };
    });

    render(<App />);
    expect(await screen.findByText('Implement wallet reconnect')).toBeInTheDocument();
    expect(screen.getByText(/Page 1 of 1 · 2 bounties/)).toBeInTheDocument();

    const searchInput = screen.getByPlaceholderText(/search by repo, title, or label/i);
    await user.type(searchInput, 'nonexistent-query');

    await waitFor(
      () => {
        expect(api.listBounties).toHaveBeenCalledWith(
          expect.objectContaining({
            q: 'nonexistent-query',
            page: 1,
            limit: 10,
            sort: 'createdAt',
            order: 'desc',
          }),
          expect.any(AbortSignal)
        );
      },
      { timeout: 2000 }
    );

    expect(await screen.findByText('No results for "nonexistent-query"')).toBeInTheDocument();
    expect(screen.getByText('Try a different search term or clear filters.')).toBeInTheDocument();
    expect(screen.getByText(/Page 1 of 1 · 0 bounties/)).toBeInTheDocument();
    expect(screen.queryByText('Implement wallet reconnect')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /clear filters/i }));

    expect(await screen.findByText('Implement wallet reconnect')).toBeInTheDocument();
    expect(screen.getByText(/Page 1 of 1 · 2 bounties/)).toBeInTheDocument();
    expect(searchInput).toHaveValue('');
  });

  it('navigates to the final page of a filtered and sorted list and disables Next page', async () => {
    const user = userEvent.setup();
    window.history.pushState(null, '', '/?status=reserved&sort=reward-high&direction=desc&search=sdk');

    const page1Bounties = Array.from({ length: 10 }, (_, idx) =>
      makeBounty({
        id: `BNTY-P1-${idx + 1}`,
        title: `SDK Reserved Bounty ${idx + 1}`,
        status: 'reserved',
        contributor: VALID_KEY,
        amount: 500 - idx * 10,
      })
    );
    const page2Bounties = [
      makeBounty({
        id: 'BNTY-P2-1',
        title: 'SDK Reserved Final 11',
        status: 'reserved',
        contributor: VALID_KEY,
        amount: 120,
      }),
      makeBounty({
        id: 'BNTY-P2-2',
        title: 'SDK Reserved Final 12',
        status: 'reserved',
        contributor: VALID_KEY,
        amount: 100,
      }),
    ];

    vi.mocked(api.listBounties).mockImplementation(async (options) => {
      if (options.page === 2) {
        return { data: page2Bounties, total: 12, page: 2, pageSize: 10, hasMore: false };
      }
      return { data: page1Bounties, total: 12, page: 1, pageSize: 10, hasMore: true };
    });

    render(<App />);
    expect(await screen.findByText('SDK Reserved Bounty 1')).toBeInTheDocument();
    expect(screen.getByText(/Page 1 of 2 · 12 bounties/)).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/search by repo, title, or label/i)).toHaveValue('sdk');

    const reservedChip = screen.getByRole('button', { name: /Filter by Reserved/i });
    expect(reservedChip).toHaveClass('active');

    expect(api.listBounties).toHaveBeenCalledWith(
      expect.objectContaining({
        page: 1,
        limit: 10,
        status: 'reserved',
        sort: 'amount',
        order: 'desc',
        q: 'sdk',
      }),
      expect.any(AbortSignal)
    );

    const nextButton = screen.getByRole('button', { name: 'Next page' });
    expect(nextButton).toBeEnabled();
    await user.click(nextButton);

    await waitFor(() => {
      expect(api.listBounties).toHaveBeenCalledWith(
        expect.objectContaining({
          page: 2,
          limit: 10,
          status: 'reserved',
          sort: 'amount',
          order: 'desc',
          q: 'sdk',
        }),
        expect.any(AbortSignal)
      );
    });

    expect(await screen.findByText('SDK Reserved Final 11')).toBeInTheDocument();
    expect(screen.getByText('SDK Reserved Final 12')).toBeInTheDocument();
    expect(screen.queryByText('SDK Reserved Bounty 1')).not.toBeInTheDocument();
    expect(screen.getByText(/Page 2 of 2 · 12 bounties/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next page' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Previous page' })).toBeEnabled();
  });

  it('ignores an older in-flight request that resolves after filters change', async () => {
    const user = userEvent.setup();
    const olderRequest = createDeferred<{
      data: Bounty[];
      total: number;
      page: number;
      pageSize: number;
      hasMore: boolean;
    }>();
    let olderSignal: AbortSignal | undefined;

    vi.mocked(api.listBounties).mockImplementation((options, signal) => {
      if (!options.status) {
        olderSignal = signal;
        return olderRequest.promise;
      }
      return Promise.resolve({
        data: [
          makeBounty({
            id: 'BNTY-SUBMITTED',
            title: 'Fresh submitted bounty',
            status: 'submitted',
          }),
        ],
        total: 1,
        page: 1,
        pageSize: 10,
        hasMore: false,
      });
    });

    render(<App />);
    await waitFor(() => {
      expect(olderSignal).toBeDefined();
    });

    const submittedChip = screen.getByRole('button', { name: /Filter by Submitted/i });
    await user.click(submittedChip);

    expect(await screen.findByText('Fresh submitted bounty')).toBeInTheDocument();
    expect(screen.getByText(/Page 1 of 1 · 1 bounties/)).toBeInTheDocument();
    expect(olderSignal?.aborted).toBe(true);

    olderRequest.resolve({
      data: [
        makeBounty({ id: 'BNTY-STALE-1', title: 'Stale unfiltered bounty 1' }),
        makeBounty({ id: 'BNTY-STALE-2', title: 'Stale unfiltered bounty 2' }),
      ],
      total: 2,
      page: 1,
      pageSize: 10,
      hasMore: false,
    });

    await waitFor(() => {
      expect(screen.getByText('Fresh submitted bounty')).toBeInTheDocument();
    });
    expect(screen.queryByText('Stale unfiltered bounty 1')).not.toBeInTheDocument();
    expect(screen.getByText(/Page 1 of 1 · 1 bounties/)).toBeInTheDocument();
  });

  it('recovers from a failed filtered request when Retry is clicked', async () => {
    const user = userEvent.setup();
    window.history.pushState(
      null,
      '',
      '/?status=reserved&sort=deadline-soonest&direction=asc&search=indexer'
    );

    vi.mocked(api.listBounties)
      .mockRejectedValueOnce(new Error('Filter query failed'))
      .mockResolvedValueOnce({
        data: [
          makeBounty({
            id: 'BNTY-REC',
            title: 'Indexer gap fix',
            status: 'reserved',
            contributor: VALID_KEY,
          }),
        ],
        total: 1,
        page: 1,
        pageSize: 10,
        hasMore: false,
      });

    render(<App />);
    expect(await screen.findByTestId('error-state')).toBeInTheDocument();
    expect(screen.getByText('Filter query failed')).toBeInTheDocument();

    await user.click(screen.getByTestId('retry-button'));

    await waitFor(() => {
      expect(api.listBounties).toHaveBeenCalledTimes(2);
    });
    expect(api.listBounties).toHaveBeenLastCalledWith(
      expect.objectContaining({
        status: 'reserved',
        sort: 'deadline',
        order: 'asc',
        q: 'indexer',
        page: 1,
      }),
      undefined
    );

    expect(await screen.findByText('Indexer gap fix')).toBeInTheDocument();
    expect(screen.queryByTestId('error-state')).not.toBeInTheDocument();
    expect(screen.getByText(/Page 1 of 1 · 1 bounties/)).toBeInTheDocument();
  });

  it('prevents duplicate submission when submitting a reserved bounty from the filtered board', async () => {
    const user = userEvent.setup();
    window.history.pushState(null, '', '/?status=reserved');

    const reservedBounty = makeBounty({
      id: 'BNTY-RES',
      title: 'Reserved filter workflow bounty',
      status: 'reserved',
      contributor: VALID_KEY,
    });
    const submitDeferred = createDeferred<Bounty>();

    vi.mocked(api.listBounties).mockResolvedValue({
      data: [reservedBounty],
      total: 1,
      page: 1,
      pageSize: 10,
      hasMore: false,
    });
    vi.mocked(api.submitBounty).mockReturnValueOnce(submitDeferred.promise);

    render(<App />);
    expect(await screen.findByText('Reserved filter workflow bounty')).toBeInTheDocument();

    await user.click(screen.getByTestId('action-button-submit'));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();

    await user.type(
      screen.getByLabelText(/pull request or demo url/i),
      'https://github.com/ritik4ever/stellar-bounty-board/pull/42'
    );
    for (const item of CHECKLIST_ITEMS) {
      await user.click(screen.getByLabelText(new RegExp(item.label, 'i')));
    }

    const submitButton = screen.getByRole('button', { name: /submit work/i });
    await user.dblClick(submitButton);

    expect(api.submitBounty).toHaveBeenCalledTimes(1);
    expect(api.submitBounty).toHaveBeenCalledWith(
      'BNTY-RES',
      VALID_KEY,
      'https://github.com/ritik4ever/stellar-bounty-board/pull/42',
      undefined
    );
    expect(screen.getByRole('button', { name: /submitting/i })).toBeDisabled();

    submitDeferred.resolve({ ...reservedBounty, status: 'submitted' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });
});
