import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import DisputePanel from './DisputePanel';
import { disputeBounty } from './api';
import type { Bounty } from './types';

vi.mock('./api', () => ({
  disputeBounty: vi.fn(),
  resolveDisputeBounty: vi.fn(),
}));

const contributor = 'GCONTRIBUTOR';
const bounty: Bounty = {
  id: 'BNTY-1',
  repo: 'test/repo',
  issueNumber: 1,
  title: 'Test bounty',
  summary: 'Test summary',
  maintainer: 'GMAINTAINER',
  contributor,
  tokenSymbol: 'XLM',
  amount: 100,
  labels: [],
  status: 'submitted',
  createdAt: 1_700_000_000,
  deadlineAt: Math.floor(Date.now() / 1000) + 3600,
  version: 1,
  events: [],
};

describe('DisputePanel', () => {

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('signs and submits a dispute as the assigned contributor', async () => {
    const user = userEvent.setup();
    const signPayload = vi.fn().mockResolvedValue({
      signature: 'signed-payload',
      publicKey: contributor,
    });
    vi.mocked(disputeBounty).mockResolvedValue({ ...bounty, status: 'disputed' });

    render(
      <DisputePanel
        bounty={bounty}
        contributorWalletAddress={contributor}
        signPayload={signPayload}
      />,
    );

    await user.click(screen.getByRole('button', { name: /raise dispute/i }));
    await user.type(screen.getByLabelText(/reason for dispute/i), 'Review deadline passed.');
    await user.click(screen.getByRole('button', { name: /submit dispute to arbiter/i }));

    await waitFor(() => {
      expect(disputeBounty).toHaveBeenCalledWith(
        bounty.id,
        expect.objectContaining({
          contributor,
          reason: 'Review deadline passed.',
          action: 'dispute',
          bountyId: bounty.id,
        }),
        'signed-payload',
        contributor,
      );
    });
    expect(signPayload).toHaveBeenCalledWith(
      expect.objectContaining({ contributor, action: 'dispute', bountyId: bounty.id }),
    );
  });

  it('does not sign a dispute from a wallet other than the assigned contributor', async () => {
    const user = userEvent.setup();
    const signPayload = vi.fn();

    render(
      <DisputePanel
        bounty={bounty}
        contributorWalletAddress="GOTHER"
        signPayload={signPayload}
      />,
    );

    await user.click(screen.getByRole('button', { name: /raise dispute/i }));
    await user.type(screen.getByLabelText(/reason for dispute/i), 'Review deadline passed.');
    await user.click(screen.getByRole('button', { name: /submit dispute to arbiter/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      /connect the assigned contributor wallet/i,
    );
    expect(signPayload).not.toHaveBeenCalled();
    expect(disputeBounty).not.toHaveBeenCalled();
  });
});
