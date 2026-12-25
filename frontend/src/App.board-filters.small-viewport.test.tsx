import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Bounty } from './types';

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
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

function makeBounty(index: number): Bounty {
  return {
    id: `BNTY-${index}`,
    repo: 'ritik4ever/stellar-bounty-board',
    issueNumber: index,
    title: `Bounty ${index}`,
    summary: 'Filter bar responsive test bounty.',
    maintainer: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
    tokenSymbol: 'XLM',
    amount: index * 10,
    labels: [{ name: 'frontend', color: '0e8a16' }],
    status: 'open',
    createdAt: 1_700_000_000 + index,
    deadlineAt: 9_999_999_999,
    version: 1,
    events: [],
  };
}

function renderNarrow() {
  return render(
    <div style={{ width: '320px', maxWidth: '320px', overflowX: 'hidden', fontSize: '200%' }}>
      <App />
    </div>
  );
}

function mockBoard(pages: Record<number, Bounty[]>, total: number) {
  vi.mocked(api.listOpenIssues).mockResolvedValue([]);
  vi.mocked(api.listBounties).mockImplementation(async (options) => {
    const page = options.page;
    return {
      data: pages[page] ?? [],
      total,
      page,
      pageSize: 10,
      hasMore: page * 10 < total,
    };
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  window.history.pushState(null, '', '/');
});

describe('bounty board filters at narrow widths (#1793)', () => {
  it('keeps status, sort, query, reward range and visible count rendered in wrap-safe containers', async () => {
    mockBoard({ 1: [makeBounty(1)] }, 1);
    const { container } = renderNarrow();

    await waitFor(() => expect(screen.getByText('Bounty 1')).toBeInTheDocument());

    expect(screen.getByTestId('visible-bounty-count')).toHaveTextContent('Showing 1 of 1 bounties');

    const search = screen.getByRole('searchbox', { name: /search bounties/i });
    expect(search).toHaveAttribute('placeholder', 'Search by repo, title, or label...');

    const sort = screen.getByLabelText('Sort by');
    expect(sort).toHaveValue('newest');

    expect(screen.getByRole('button', { name: /filter by reserved/i })).toBeInTheDocument();
    expect(screen.getByTestId('status-glossary-toggle')).toBeInTheDocument();
    expect(container.querySelector('.filter-chips')).toBeInTheDocument();
    expect(container.querySelector('.board-sort')).toBeInTheDocument();

    expect(container.querySelector('.reward-range-filter')).toBeInTheDocument();
    expect(container.querySelector('.reward-range-inputs')).toBeInTheDocument();
    expect(screen.getByTestId('min-reward-filter')).toHaveClass('reward-range-input');
    expect(screen.getByTestId('max-reward-filter')).toHaveClass('reward-range-input');
    expect(screen.getByTestId('min-reward-filter')).not.toHaveStyle({ width: '90px' });
    expect(screen.getByTestId('max-reward-filter')).not.toHaveStyle({ width: '90px' });

    expect(container.querySelector('.pagination-controls')).toBeInTheDocument();
    expect(screen.getByText(/Page 1 of 1 · 1 bounties/)).toBeInTheDocument();
  });

  it('keeps sort and query changes wired to the API at 320px', async () => {
    mockBoard({ 1: [makeBounty(1)] }, 1);
    const user = userEvent.setup();
    renderNarrow();

    await waitFor(() => expect(screen.getByText('Bounty 1')).toBeInTheDocument());

    await user.selectOptions(screen.getByLabelText('Sort by'), 'reward-high');
    await waitFor(() =>
      expect(api.listBounties).toHaveBeenLastCalledWith(
        expect.objectContaining({ sort: 'amount', order: 'desc' }),
        expect.anything()
      )
    );

    await user.type(screen.getByRole('searchbox', { name: /search bounties/i }), 'escrow');
    await waitFor(
      () =>
        expect(api.listBounties).toHaveBeenLastCalledWith(
          expect.objectContaining({ q: 'escrow' }),
          expect.anything()
        ),
      { timeout: 2000 }
    );
  });

  it('shows a readable empty state and zero count for an empty search', async () => {
    window.history.pushState(null, '', '/?search=does-not-exist');
    mockBoard({}, 0);

    renderNarrow();

    expect(
      await screen.findByRole('heading', { name: /no results for "does-not-exist"/i })
    ).toBeInTheDocument();
    expect(screen.getByTestId('visible-bounty-count')).toHaveTextContent('Showing 0 of 0 bounties');
    expect(api.listBounties).toHaveBeenCalledWith(
      expect.objectContaining({ q: 'does-not-exist', page: 1 }),
      expect.anything()
    );
  });

  it('keeps the final page of a filtered list readable and disables the next control', async () => {
    window.history.pushState(null, '', '/?status=open');
    mockBoard(
      {
        1: Array.from({ length: 10 }, (_, index) => makeBounty(index + 1)),
        2: Array.from({ length: 10 }, (_, index) => makeBounty(index + 11)),
        3: [makeBounty(21)],
      },
      21
    );

    const user = userEvent.setup();
    renderNarrow();

    await waitFor(() => expect(screen.getByText('Bounty 1')).toBeInTheDocument());
    expect(screen.getByTestId('visible-bounty-count')).toHaveTextContent('Showing 10 of 21 bounties');

    await user.click(screen.getByRole('button', { name: 'Next page' }));
    await waitFor(() => expect(screen.getByText('Bounty 11')).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: 'Next page' }));
    await waitFor(() =>
      expect(screen.getByText(/Page 3 of 3 · 21 bounties/)).toBeInTheDocument()
    );

    expect(screen.getByTestId('visible-bounty-count')).toHaveTextContent('Showing 1 of 21 bounties');
    expect(screen.getByRole('button', { name: 'Next page' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Previous page' })).toBeEnabled();
    expect(api.listBounties).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: 'open', page: 3 }),
      expect.anything()
    );
  });
});
