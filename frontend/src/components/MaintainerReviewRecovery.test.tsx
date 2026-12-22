import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import MaintainerReviewRecovery from './MaintainerReviewRecovery';
import type { PendingMaintainerAction } from '../maintainerActionRecovery';

const pending: PendingMaintainerAction = {
  action: 'release',
  bountyId: 'BNT-1806',
  payload: {
    maintainer: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
    transactionHash: 'a'.repeat(64),
    action: 'release',
    bountyId: 'BNT-1806',
    timestamp: 1_700_000_000,
  },
  signature: 'sig-1',
  publicKey: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
  idempotencyKey: 'maintainer-release-BNT-1806-key',
  message: 'Service unavailable',
  transactionHash: 'a'.repeat(64),
  createdAt: 1_700_000_000_000,
};

describe('MaintainerReviewRecovery', () => {
  it('renders the transaction reference and recovery controls', () => {
    render(
      <MaintainerReviewRecovery
        pending={pending}
        error="Service unavailable"
        onRetry={vi.fn()}
        onCheckStatus={vi.fn()}
        onDismiss={vi.fn()}
      />
    );

    expect(screen.getByTestId('maintainer-review-recovery')).toHaveAttribute('role', 'alert');
    expect(screen.getByRole('heading', { name: /release result unknown/i })).toBeInTheDocument();
    expect(screen.getByText('BNT-1806')).toBeInTheDocument();
    expect(screen.getByText('a'.repeat(64))).toBeInTheDocument();
    expect(screen.getByText('maintainer-release-BNT-1806-key')).toBeInTheDocument();
    expect(screen.getByText('Service unavailable')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /retry release/i })).toBeEnabled();
    expect(screen.getByRole('button', { name: /check status/i })).toBeEnabled();
    expect(screen.getByRole('button', { name: /dismiss/i })).toBeEnabled();
  });

  it('wires retry, check status, and dismiss actions', async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();
    const onCheckStatus = vi.fn();
    const onDismiss = vi.fn();

    render(
      <MaintainerReviewRecovery
        pending={pending}
        onRetry={onRetry}
        onCheckStatus={onCheckStatus}
        onDismiss={onDismiss}
      />
    );

    await user.click(screen.getByTestId('maintainer-recovery-retry'));
    await user.click(screen.getByTestId('maintainer-recovery-check-status'));
    await user.click(screen.getByTestId('maintainer-recovery-dismiss'));

    expect(onRetry).toHaveBeenCalledOnce();
    expect(onCheckStatus).toHaveBeenCalledOnce();
    expect(onDismiss).toHaveBeenCalledOnce();
  });

  it('disables recovery controls while a retry or status check is running', () => {
    const { rerender } = render(
      <MaintainerReviewRecovery
        pending={pending}
        retrying
        onRetry={vi.fn()}
        onCheckStatus={vi.fn()}
        onDismiss={vi.fn()}
      />
    );

    expect(screen.getByTestId('maintainer-recovery-retry')).toBeDisabled();
    expect(screen.getByTestId('maintainer-recovery-retry')).toHaveTextContent('Retrying...');
    expect(screen.getByTestId('maintainer-recovery-check-status')).toBeDisabled();
    expect(screen.getByTestId('maintainer-recovery-dismiss')).toBeDisabled();

    rerender(
      <MaintainerReviewRecovery
        pending={{ ...pending, action: 'refund' }}
        checking
        onRetry={vi.fn()}
        onCheckStatus={vi.fn()}
        onDismiss={vi.fn()}
      />
    );

    expect(screen.getByRole('heading', { name: /refund result unknown/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /retry refund/i })).toBeDisabled();
    expect(screen.getByTestId('maintainer-recovery-check-status')).toHaveTextContent(
      'Checking...'
    );
  });
});
