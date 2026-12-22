import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import DisputePanel, { isConfirmationTimeoutError } from './DisputePanel';
import * as api from './api';
import type { Bounty } from './types';

vi.mock('./api', () => ({
  disputeBounty: vi.fn(),
  resolveDisputeBounty: vi.fn(),
  getBounty: vi.fn(),
}));

const VALID_TX_HASH = 'a'.repeat(64);
const CORRECTED_TX_HASH = 'b'.repeat(64);
const ARBITER_ADDR = 'GARBITER1234567890ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890AB';

function makeDisputedBounty(overrides: Partial<Bounty> = {}): Bounty {
  return {
    id: 'BNT-1811',
    title: 'Test Dispute Bounty',
    summary: 'Bounty under arbitration',
    repo: 'org/repo',
    issueNumber: 42,
    amount: 250,
    tokenSymbol: 'USDC',
    labels: [],
    status: 'disputed',
    maintainer: 'GMAINTAINER1234567890ABCDEFGHIJKLMNOPQRSTUVWXYZ123456789',
    contributor: 'GCONTRIBUTOR1234567890ABCDEFGHIJKLMNOPQRSTUVWXYZ12345678',
    deadlineAt: Math.floor(Date.now() / 1000) + 86_400,
    createdAt: Math.floor(Date.now() / 1000) - 86_400,
    disputedAt: Math.floor(Date.now() / 1000) - 3_600,
    disputeReason: 'Deliverables incomplete',
    version: 1,
    events: [],
    ...overrides,
  };
}

describe('isConfirmationTimeoutError', () => {
  it('recognizes AbortError, TimeoutError, and timeout/504 messages', () => {
    const abortErr = new Error('The operation was aborted');
    abortErr.name = 'AbortError';
    expect(isConfirmationTimeoutError(abortErr)).toBe(true);

    const timeoutErr = new Error('Request timed out');
    timeoutErr.name = 'TimeoutError';
    expect(isConfirmationTimeoutError(timeoutErr)).toBe(true);

    expect(isConfirmationTimeoutError(new Error('504 Gateway Timeout'))).toBe(true);
    expect(isConfirmationTimeoutError(new Error('Transaction confirmation timed out'))).toBe(true);
    expect(isConfirmationTimeoutError(new Error('Invalid arbiter signature'))).toBe(false);
    expect(isConfirmationTimeoutError('not an error')).toBe(false);
  });
});

describe('DisputePanel resolution recovery', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('resolves dispute on happy path and calls onBountyUpdated', async () => {
    const user = userEvent.setup();
    const bounty = makeDisputedBounty();
    const resolvedBounty = makeDisputedBounty({ status: 'released' });
    const onBountyUpdated = vi.fn();

    vi.mocked(api.resolveDisputeBounty).mockResolvedValueOnce(resolvedBounty);

    render(<DisputePanel bounty={bounty} onBountyUpdated={onBountyUpdated} />);

    await user.type(screen.getByTestId('arbiter-address-input'), ARBITER_ADDR);
    await user.type(screen.getByTestId('tx-hash-input'), VALID_TX_HASH);
    await user.click(screen.getByTestId('resolve-release-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('dispute-success-alert')).toHaveTextContent(
        'Dispute resolved: Escrow funds released to contributor.'
      );
    });
    expect(onBountyUpdated).toHaveBeenCalledWith(resolvedBounty);
    expect(api.resolveDisputeBounty).toHaveBeenCalledTimes(1);
    expect(api.resolveDisputeBounty).toHaveBeenCalledWith(
      bounty.id,
      ARBITER_ADDR,
      true,
      VALID_TX_HASH,
      expect.objectContaining({
        idempotencyKey: expect.stringContaining(`resolve-dispute:${bounty.id}:release:`),
        signal: expect.any(AbortSignal),
      })
    );
  });

  it('shows timeout recovery banner, preserves entered data, and retries with the same idempotency key', async () => {
    const user = userEvent.setup();
    const bounty = makeDisputedBounty();
    const resolvedBounty = makeDisputedBounty({ status: 'released' });
    const onBountyUpdated = vi.fn();

    vi.mocked(api.resolveDisputeBounty)
      .mockRejectedValueOnce(new Error('Transaction confirmation timed out'))
      .mockResolvedValueOnce(resolvedBounty);
    vi.mocked(api.getBounty).mockResolvedValueOnce(bounty);

    render(<DisputePanel bounty={bounty} onBountyUpdated={onBountyUpdated} />);

    await user.type(screen.getByTestId('arbiter-address-input'), ARBITER_ADDR);
    await user.type(screen.getByTestId('tx-hash-input'), VALID_TX_HASH);
    await user.click(screen.getByTestId('resolve-release-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('dispute-timeout-recovery')).toBeInTheDocument();
    });

    // Entered data is preserved after timeout
    expect(screen.getByTestId('arbiter-address-input')).toHaveValue(ARBITER_ADDR);
    expect(screen.getByTestId('tx-hash-input')).toHaveValue(VALID_TX_HASH);

    const firstKey = vi.mocked(api.resolveDisputeBounty).mock.calls[0][4]?.idempotencyKey;
    expect(firstKey).toBeTruthy();

    // Retry confirmation
    await user.click(screen.getByTestId('retry-resolution-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('dispute-success-alert')).toHaveTextContent(
        'Dispute resolved: Escrow funds released to contributor.'
      );
    });

    expect(api.getBounty).toHaveBeenCalledWith(bounty.id);
    expect(api.resolveDisputeBounty).toHaveBeenCalledTimes(2);
    const secondKey = vi.mocked(api.resolveDisputeBounty).mock.calls[1][4]?.idempotencyKey;
    expect(secondKey).toBe(firstKey);
    expect(onBountyUpdated).toHaveBeenCalledWith(resolvedBounty);
  });

  it('does not duplicate escrow or payout on retry when the timed-out transaction already settled', async () => {
    const user = userEvent.setup();
    const bounty = makeDisputedBounty();
    const settledBounty = makeDisputedBounty({ status: 'refunded' });
    const onBountyUpdated = vi.fn();

    vi.mocked(api.resolveDisputeBounty).mockRejectedValueOnce(new Error('504 Gateway Timeout'));
    vi.mocked(api.getBounty).mockResolvedValueOnce(settledBounty);

    render(<DisputePanel bounty={bounty} onBountyUpdated={onBountyUpdated} />);

    await user.type(screen.getByTestId('arbiter-address-input'), ARBITER_ADDR);
    await user.type(screen.getByTestId('tx-hash-input'), VALID_TX_HASH);
    await user.click(screen.getByTestId('resolve-refund-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('dispute-timeout-recovery')).toBeInTheDocument();
    });

    await user.click(screen.getByTestId('retry-resolution-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('dispute-success-alert')).toHaveTextContent(
        'Dispute resolution was already confirmed: Escrow funds were refunded to the maintainer.'
      );
    });

    // Crucial: resolveDisputeBounty was NOT called a second time
    expect(api.resolveDisputeBounty).toHaveBeenCalledTimes(1);
    expect(api.getBounty).toHaveBeenCalledWith(bounty.id);
    expect(onBountyUpdated).toHaveBeenCalledWith(settledBounty);
  });

  it('supports checking status after timeout when still disputed and allows correcting txHash before retry', async () => {
    const user = userEvent.setup();
    const bounty = makeDisputedBounty();
    const resolvedBounty = makeDisputedBounty({ status: 'released' });
    const onBountyUpdated = vi.fn();

    vi.mocked(api.resolveDisputeBounty)
      .mockRejectedValueOnce(new Error('Confirmation timeout'))
      .mockResolvedValueOnce(resolvedBounty);
    vi.mocked(api.getBounty)
      .mockResolvedValueOnce(bounty)
      .mockResolvedValueOnce(bounty);

    render(<DisputePanel bounty={bounty} onBountyUpdated={onBountyUpdated} />);

    await user.type(screen.getByTestId('arbiter-address-input'), ARBITER_ADDR);
    await user.type(screen.getByTestId('tx-hash-input'), VALID_TX_HASH);
    await user.click(screen.getByTestId('resolve-release-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('dispute-timeout-recovery')).toBeInTheDocument();
    });

    // Check status while still disputed
    await user.click(screen.getByTestId('check-resolution-status-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('dispute-status-note')).toHaveTextContent(
        'Dispute is still pending on-chain confirmation.'
      );
    });

    // Correct txHash while keeping arbiterAddress preserved
    const txInput = screen.getByTestId('tx-hash-input');
    await user.clear(txInput);
    await user.type(txInput, CORRECTED_TX_HASH);
    expect(screen.getByTestId('arbiter-address-input')).toHaveValue(ARBITER_ADDR);

    // Retry with corrected txHash
    await user.click(screen.getByTestId('retry-resolution-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('dispute-success-alert')).toBeInTheDocument();
    });

    expect(api.resolveDisputeBounty).toHaveBeenLastCalledWith(
      bounty.id,
      ARBITER_ADDR,
      true,
      CORRECTED_TX_HASH,
      expect.any(Object)
    );
  });

  it('triggers timeout recovery when confirmation exceeds confirmationTimeoutMs', async () => {
    const user = userEvent.setup();
    const bounty = makeDisputedBounty();

    vi.mocked(api.resolveDisputeBounty).mockImplementationOnce(
      (_id, _arbiter, _release, _txHash, options) =>
        new Promise((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => {
            const abortErr = new Error('The operation was aborted');
            abortErr.name = 'AbortError';
            reject(abortErr);
          });
        })
    );

    render(<DisputePanel bounty={bounty} confirmationTimeoutMs={25} />);

    await user.type(screen.getByTestId('arbiter-address-input'), ARBITER_ADDR);
    await user.click(screen.getByTestId('resolve-release-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('dispute-timeout-recovery')).toBeInTheDocument();
    });
    expect(screen.getByTestId('arbiter-address-input')).toHaveValue(ARBITER_ADDR);
  });

  it('displays standard error alert for non-timeout failures without entering timeout recovery', async () => {
    const user = userEvent.setup();
    const bounty = makeDisputedBounty();

    vi.mocked(api.resolveDisputeBounty).mockRejectedValueOnce(
      new Error('Unauthorized arbiter address')
    );

    render(<DisputePanel bounty={bounty} />);

    await user.type(screen.getByTestId('arbiter-address-input'), ARBITER_ADDR);
    await user.click(screen.getByTestId('resolve-release-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('dispute-error-alert')).toHaveTextContent(
        'Unauthorized arbiter address'
      );
    });
    expect(screen.queryByTestId('dispute-timeout-recovery')).not.toBeInTheDocument();
  });
});
