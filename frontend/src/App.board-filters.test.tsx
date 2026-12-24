import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Bounty } from './types';

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
  Toaster: () => null,
}));

vi.mock('./api', () => ({
  createBounty: vi.fn(),
  exportReleasedPayoutsCsv: vi.fn(),
  getBounty: vi.fn(),
  listBounties: vi.fn(),
  listOpenIssues: vi.fn(),
  releaseBountySigned: vi.fn(),
  refundBountySigned: vi.fn(),
  reserveBounty: vi.fn(),
  submitBounty: vi.fn(),
  bulkBountyAction: vi.fn(),
}));

import * as api from './api';
import App from './App';

function makeBounty(overrides: Partial<Bounty> & Pick<Bounty, 'id' | 'title'>): Bounty {
  return {
    repo: 'ritik4ever/stellar-bounty-board',
    issueNumber: 300,
    summary: 'A test bounty.',
    maintainer: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
    tokenSymbol: 'USDC',
    amount: 150,
    labels: [{ name: 'frontend', color: '0e8a16' }],
    status: 'open',
    createdAt: 1_700_000_000,
    deadlineAt: 9_999_999_999,
    version: 1,
    events: [],
    ...overrides,
  };
}

function page(data: Bounty[], total = data.length, hasMore = false) {
  return { data, total, page: 1, pageSize: 10, hasMore };
}

function deferred<T>() {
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
  vi.mocked(api.listOpenIssues).mockResolvedValue([]);
  vi.mocked(api.getBounty).mockImplementation(async (id) =>
    makeBounty({ id, title: 'Detail Bounty' })
  );
});

describe('bounty board filter boundary guidance (#1790)', () => {
  it('shows filter state, accepted values, visible count and final-page guidance', async () => {
    vi.mocked(api.listBounties).mockResolvedValue(page([makeBounty({ id: 'B-1', title: 'Boundary Bounty' })]));

    render(<App />);

    expect(await screen.findByText('Boundary Bounty')).toBeInTheDocument();
    expect(screen.getByTestId('filters-status')).toHaveTextContent('Status: All statuses');
    expect(screen.getByTestId('filters-sort')).toHaveTextContent('Sort: Newest first');
    expect(screen.getByTestId('filters-query')).toHaveTextContent('Query: None');
    expect(screen.getByTestId('filters-visible-count')).toHaveTextContent('Visible: 1 of 1 bounties');
    expect(screen.getByTestId('board-filters-hint')).toHaveTextContent(/Accepted statuses: Open/);
    expect(screen.getByTestId('board-filters-hint')).toHaveTextContent(/Accepted sorts: Newest first/);
    expect(screen.queryByTestId('pagination-boundary')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Filter by Reserved/i }));
    fireEvent.change(screen.getByLabelText('Sort bounties'), { target: { value: 'reward-high' } });
    fireEvent.change(screen.getByPlaceholderText('Search by repo, title, or label...'), {
      target: { value: 'alpha' },
    });

    await waitFor(() => {
      expect(screen.getByTestId('filters-status')).toHaveTextContent('Status: Reserved');
      expect(screen.getByTestId('filters-sort')).toHaveTextContent('Sort: Highest reward');
      expect(screen.getByTestId('filters-query')).toHaveTextContent('Query: "alpha"');
    });

    await waitFor(() => {
      expect(api.listBounties).toHaveBeenLastCalledWith(
        expect.objectContaining({
          q: 'alpha',
          status: 'reserved',
          sort: 'amount',
          order: 'desc',
          page: 1,
        }),
        expect.anything()
      );
    });

    const boundary = await screen.findByTestId('pagination-boundary');
    expect(boundary).toHaveTextContent('Final page of filtered results');
    expect(boundary).toHaveTextContent('1 visible of 1 matching');
    expect(boundary).toHaveTextContent('Status: Reserved');
    expect(boundary).toHaveTextContent('Sort: Highest reward');
    expect(boundary).toHaveTextContent('Query: "alpha"');
  });

  it('explains the empty search state and accepted values next to clear filters', async () => {
    window.history.pushState(null, '', '/?search=zzz&status=reserved&sort=reward-high');
    vi.mocked(api.listBounties).mockResolvedValue(page([]));

    render(<App />);

    expect(await screen.findByRole('heading', { name: 'No results for "zzz"' })).toBeInTheDocument();
    const details = screen.getByTestId('empty-state-details');
    expect(details).toHaveTextContent('Status: Reserved');
    expect(details).toHaveTextContent('Sort: Highest reward');
    expect(details).toHaveTextContent('Query: "zzz"');
    expect(details).toHaveTextContent(/Accepted statuses: Open/);
    expect(details).toHaveTextContent(/Accepted sorts: Newest first/);
    expect(await screen.findByTestId('board-filters-summary')).toHaveTextContent(
      'Visible: 0 of 0 bounties'
    );
    expect(screen.getByRole('button', { name: 'Clear filters' })).toBeInTheDocument();
  });
});

describe('bounty board filter recovery (#1791)', () => {
  it('ignores an older response after filters change and retries current filters without mutations', async () => {
    const first = deferred<ReturnType<typeof page>>();
    const second = deferred<ReturnType<typeof page>>();
    const retry = deferred<ReturnType<typeof page>>();
    vi.mocked(api.listBounties)
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise)
      .mockImplementationOnce(() => retry.promise);

    render(<App />);
    await waitFor(() => expect(api.listBounties).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole('button', { name: /Filter by Reserved/i }));
    await waitFor(() => expect(api.listBounties).toHaveBeenCalledTimes(2));

    await act(async () => {
      second.resolve(page([makeBounty({ id: 'B-2', title: 'Second Bounty', status: 'reserved' })]));
    });
    expect(await screen.findByText('Second Bounty')).toBeInTheDocument();

    await act(async () => {
      first.resolve(page([makeBounty({ id: 'B-1', title: 'First Bounty' })]));
    });

    expect(await screen.findByTestId('stale-request-notice')).toBeInTheDocument();
    expect(screen.queryByText('First Bounty')).not.toBeInTheDocument();
    expect(screen.getByText('Second Bounty')).toBeInTheDocument();
    expect(screen.getByTestId('filters-status')).toHaveTextContent('Status: Reserved');

    const titleInput = screen.getByPlaceholderText('Add WebSocket updates...') as HTMLInputElement;
    fireEvent.change(titleInput, { target: { value: 'Draft work' } });

    fireEvent.click(screen.getByTestId('stale-retry-button'));
    await waitFor(() => expect(api.listBounties).toHaveBeenCalledTimes(3));
    expect(api.listBounties).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: 'reserved', page: 1 }),
      undefined
    );

    await act(async () => {
      retry.resolve(page([makeBounty({ id: 'B-3', title: 'Retried Bounty', status: 'reserved' })]));
    });
    expect(await screen.findByText('Retried Bounty')).toBeInTheDocument();
    expect(screen.queryByTestId('stale-request-notice')).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText('Add WebSocket updates...')).toHaveValue('Draft work');
    expect(screen.getByTestId('filters-status')).toHaveTextContent('Status: Reserved');

    expect(api.createBounty).not.toHaveBeenCalled();
    expect(api.reserveBounty).not.toHaveBeenCalled();
    expect(api.submitBounty).not.toHaveBeenCalled();
    expect(api.releaseBountySigned).not.toHaveBeenCalled();
    expect(api.refundBountySigned).not.toHaveBeenCalled();
  });

  it('preserves entered form data and filters when retrying a failed load', async () => {
    vi.mocked(api.listBounties)
      .mockRejectedValueOnce(new Error('Temporary network failure'))
      .mockResolvedValueOnce(page([makeBounty({ id: 'B-4', title: 'Recovered Bounty' })]));

    render(<App />);
    expect(await screen.findByTestId('error-state')).toBeInTheDocument();

    const titleInput = screen.getByPlaceholderText('Add WebSocket updates...');
    fireEvent.change(titleInput, { target: { value: 'Keep my draft' } });

    fireEvent.click(screen.getByTestId('retry-button'));
    expect(await screen.findByText('Recovered Bounty')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Add WebSocket updates...')).toHaveValue('Keep my draft');
    expect(api.listBounties).toHaveBeenCalledTimes(2);
    expect(api.createBounty).not.toHaveBeenCalled();
    expect(api.releaseBountySigned).not.toHaveBeenCalled();
    expect(api.refundBountySigned).not.toHaveBeenCalled();
  });
});
