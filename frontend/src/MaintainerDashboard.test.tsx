import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import MaintainerDashboard from './MaintainerDashboard';
import type { Bounty } from './types';

const bounty: Bounty = {
  id: 'BNTY-1',
  repo: 'owner/repo',
  issueNumber: 42,
  title: 'Review submitted work',
  summary: 'A bounty submitted for maintainer review.',
  maintainer: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
  contributor: 'GBE6AZEUPV75O3Z7OFW4RIMU7DF453AVK5HCXB3PV2I7BBTYEPCOYWSF',
  tokenSymbol: 'USDC',
  amount: 25,
  labels: [],
  status: 'submitted',
  createdAt: 1_700_000_000,
  deadlineAt: 1_700_000_002,
  submissionUrl: 'https://github.com/owner/repo/pull/42',
  version: 2,
  events: [],
};

afterEach(() => {
  vi.useRealTimers();
});

describe('MaintainerDashboard accessibility', () => {
  it('announces when a submitted bounty passes its review deadline', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_700_000_000_000));
    render(
      <MaintainerDashboard
        bounties={[bounty]}
        maintainerAddress={bounty.maintainer}
        onRelease={vi.fn()}
        onRefund={vi.fn()}
      />,
    );

    expect(screen.getByRole('status')).toHaveTextContent('Review deadline:');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000);
    });

    expect(screen.getByRole('status')).toHaveTextContent(
      'Review deadline passed. Bounty #42 is awaiting maintainer review.',
    );
  });

  it('uses contextual action names and avoids an extra card tab stop', () => {
    render(
      <MaintainerDashboard
        bounties={[bounty]}
        maintainerAddress={bounty.maintainer}
        onRelease={vi.fn()}
        onRefund={vi.fn()}
      />,
    );

    expect(
      screen.getByRole('button', { name: 'Approve and release payment for bounty #42: Review submitted work' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Refund escrow for bounty #42: Review submitted work' }))
      .toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'View details for bounty #42: Review submitted work' }))
      .toBeInTheDocument();
    expect(screen.getByRole('article')).not.toHaveAttribute('tabindex');
  });
});
