import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Bounty } from './types';

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
  Toaster: () => null,
}));

vi.mock('./api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./api')>();
  return {
    ...actual,
    listBounties: vi.fn(),
    listOpenIssues: vi.fn(),
    getBounty: vi.fn(),
    releaseBountySigned: vi.fn(),
    refundBountySigned: vi.fn(),
  };
});

const MAINTAINER = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const TX_HASH = 'f'.repeat(64);

const fakeFreighter = {
  isConnected: true,
  publicKey: MAINTAINER,
  isOnCorrectNetwork: true,
  error: null,
  connecting: false,
  connect: vi.fn(),
  disconnect: vi.fn(),
  signPayload: vi.fn(),
};

vi.mock('./hooks/useFreighter', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./hooks/useFreighter')>();
  return {
    ...actual,
    useFreighter: () => fakeFreighter,
  };
});

import * as api from './api';
import { toast } from 'sonner';
import App from './App';

const submittedBounty: Bounty = {
  id: 'BNT-1806',
  repo: 'ritik4ever/stellar-bounty-board',
  issueNumber: 1806,
  title: 'Review recovery UI bounty',
  summary: 'A submitted bounty for release recovery testing.',
  maintainer: MAINTAINER,
  contributor: 'GDBONLYFORTESTINGADDRESSAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
  tokenSymbol: 'XLM',
  amount: 100,
  labels: [],
  status: 'submitted',
  createdAt: 1_700_000_000,
  deadlineAt: 1_800_000_000,
  submittedAt: 1_700_000_100,
  submissionUrl: 'https://github.com/ritik4ever/stellar-bounty-board/pull/1806',
  version: 3,
  events: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  window.history.pushState(null, '', '/');
  vi.spyOn(window, 'prompt').mockReturnValue(TX_HASH);
  vi.mocked(api.listBounties).mockResolvedValue({
    data: [submittedBounty],
    total: 1,
    page: 1,
    pageSize: 10,
    hasMore: false,
  });
  vi.mocked(api.listOpenIssues).mockResolvedValue([]);
  vi.mocked(api.getBounty).mockRejectedValue(new TypeError('Failed to fetch'));
  vi.mocked(api.releaseBountySigned).mockRejectedValue(new TypeError('Failed to fetch'));
  fakeFreighter.signPayload.mockResolvedValue({
    signature: 'sig-1',
    publicKey: MAINTAINER,
  });
});

describe('App maintainer release recovery', () => {
  it('shows the recovery panel after an unknown result and reconciles on retry without sending twice', async () => {
    const user = userEvent.setup();
    render(<App />);

    await waitFor(() =>
      expect(screen.getByText('Review recovery UI bounty')).toBeInTheDocument()
    );

    await user.click(screen.getByRole('tab', { name: /maintainer dashboard/i }));
    await user.click(screen.getByRole('button', { name: /approve & release/i }));

    const panel = await screen.findByTestId('maintainer-review-recovery');
    expect(panel).toHaveTextContent('Release result unknown');
    expect(panel).toHaveTextContent('BNT-1806');
    expect(panel).toHaveTextContent(TX_HASH);
    expect(api.releaseBountySigned).toHaveBeenCalledTimes(1);
    const firstKey = vi.mocked(api.releaseBountySigned).mock.calls[0][4];
    expect(firstKey).toMatch(/^maintainer-release-BNT-1806-/);

    vi.mocked(api.getBounty).mockResolvedValue({
      ...submittedBounty,
      status: 'released',
      version: 4,
    });

    await user.click(screen.getByTestId('maintainer-recovery-retry'));

    await waitFor(() =>
      expect(screen.queryByTestId('maintainer-review-recovery')).not.toBeInTheDocument()
    );
    expect(api.releaseBountySigned).toHaveBeenCalledTimes(1);
    expect(window.prompt).toHaveBeenCalledTimes(1);
    expect(fakeFreighter.signPayload).toHaveBeenCalledTimes(1);
    expect(toast.success).toHaveBeenCalledWith(
      'Bounty is already released — no duplicate payout was sent.'
    );
  });
});
