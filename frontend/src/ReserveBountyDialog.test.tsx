import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'jest-axe';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
  Toaster: () => null,
}));

vi.mock('./api', () => ({
  reserveBounty: vi.fn(),
  getBounty: vi.fn(),
  ApiError: class ApiError extends Error {},
}));

import * as api from './api';
import ReserveBountyDialog from './ReserveBountyDialog';
import type { Bounty } from './types';

const MAINTAINER = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const CONTRIBUTOR_A = `G${'A'.repeat(55)}`;
const CONTRIBUTOR_B = `G${'B'.repeat(55)}`;

const openBounty: Bounty = {
  id: 'BNTY-400',
  repo: 'ritik4ever/stellar-bounty-board',
  issueNumber: 400,
  title: 'Reservation edge states',
  summary: 'Cover contention and version conflicts for contributor reservations.',
  maintainer: MAINTAINER,
  tokenSymbol: 'USDC',
  amount: 150,
  labels: [{ name: 'enhancement', color: 'a2eeef' }],
  status: 'open',
  createdAt: 1_700_000_000,
  deadlineAt: 9_999_999_999,
  version: 1,
  events: [],
};

function versionConflictError(overrides: Record<string, unknown> = {}) {
  return Object.assign(
    new Error(
      'Only open bounties can be reserved. Bounty is at version 2, not the expected version 1. Refresh the bounty and retry.'
    ),
    {
      name: 'ApiError',
      status: 409,
      code: 'BOUNTY_VERSION_CONFLICT',
      currentVersion: 2,
      currentStatus: 'reserved',
      ...overrides,
    }
  );
}

function renderDialog(overrides: Partial<React.ComponentProps<typeof ReserveBountyDialog>> = {}) {
  const onClose = vi.fn();
  const onReserved = vi.fn();
  const result = render(
    <ReserveBountyDialog bounty={openBounty} onClose={onClose} onReserved={onReserved} {...overrides} />
  );
  return { ...result, onClose, onReserved };
}

beforeEach(() => {
  vi.clearAllMocks();
  HTMLDialogElement.prototype.showModal = vi.fn(function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '');
  });
  HTMLDialogElement.prototype.close = vi.fn(function close(this: HTMLDialogElement) {
    this.removeAttribute('open');
  });
});

describe('ReserveBountyDialog edge and failure states (#1799, #1796)', () => {
  it('shows owner, current version, and reservation status before reserving', async () => {
    renderDialog();

    expect(screen.getByTestId('reserve-summary-owner')).toHaveTextContent('ritik4ever');
    expect(screen.getByTestId('reserve-summary-version')).toHaveTextContent('1');
    expect(screen.getByTestId('reserve-summary-status')).toHaveTextContent('Open');
    expect(screen.getByTestId('reserve-summary-reserved-by')).toHaveTextContent('Not reserved');

    const addressInput = screen.getByLabelText(/contributor stellar address/i);
    await waitFor(() => expect(addressInput).toHaveFocus());
  });

  it('does not let a second contributor reserve a bounty already reserved by the first', async () => {
    const user = userEvent.setup();
    const reservedBounty: Bounty = {
      ...openBounty,
      status: 'reserved',
      contributor: CONTRIBUTOR_A,
      version: 2,
    };

    // Contributor B still holds the old open snapshot at version 1.
    vi.mocked(api.reserveBounty).mockRejectedValue(versionConflictError());
    vi.mocked(api.getBounty).mockResolvedValue(reservedBounty);

    const { onReserved } = renderDialog();
    const addressInput = screen.getByLabelText(/contributor stellar address/i);
    await user.type(addressInput, CONTRIBUTOR_B);
    await user.click(screen.getByTestId('reserve-submit-button'));

    // Version conflict is announced, the latest version and status are shown,
    // and the entered address is preserved.
    const conflictAlert = await screen.findByTestId('reserve-conflict-alert');
    expect(conflictAlert).toHaveAttribute('role', 'alert');
    expect(conflictAlert).toHaveTextContent(/version conflict/i);
    expect(screen.getByTestId('reserve-summary-version')).toHaveTextContent('2');
    expect(screen.getByTestId('reserve-summary-status')).toHaveTextContent('Reserved');
    expect(screen.getByTestId('reserve-summary-reserved-by')).toHaveTextContent(
      'Another contributor'
    );
    expect(addressInput).toHaveValue(CONTRIBUTOR_B);
    expect(screen.getByTestId('reserve-announcement')).toHaveTextContent(
      /version conflict.*version 2.*reservation status reserved/i
    );

    expect(api.reserveBounty).toHaveBeenCalledTimes(1);
    expect(api.reserveBounty).toHaveBeenCalledWith('BNTY-400', CONTRIBUTOR_B, 1);

    // The recovery action only refreshes when the bounty is no longer open.
    const refreshButton = screen.getByTestId('reserve-retry-button');
    expect(refreshButton).toHaveTextContent(/refresh status/i);
    await waitFor(() => expect(refreshButton).toHaveFocus());
    await user.click(refreshButton);

    await waitFor(() => expect(api.getBounty).toHaveBeenCalledWith('BNTY-400'));
    expect(await screen.findByTestId('reserve-notice')).toHaveTextContent(
      /reserved by/i
    );
    expect(screen.getByTestId('reserve-summary-owner')).toHaveTextContent('ritik4ever');
    expect(screen.getByTestId('reserve-summary-version')).toHaveTextContent('2');
    expect(screen.getByTestId('reserve-summary-status')).toHaveTextContent('Reserved');
    expect(screen.getByTestId('reserve-summary-reserved-by')).toHaveTextContent(CONTRIBUTOR_A);
    expect(addressInput).toHaveValue(CONTRIBUTOR_B);

    // No duplicate submission: the only reserve call was the stale attempt.
    expect(api.reserveBounty).toHaveBeenCalledTimes(1);
    expect(onReserved).not.toHaveBeenCalled();
  });

  it('retries with the refreshed version after a conflict and keeps the entered address', async () => {
    const user = userEvent.setup();
    const refreshedOpen: Bounty = { ...openBounty, version: 2 };
    const reserved: Bounty = {
      ...refreshedOpen,
      status: 'reserved',
      contributor: CONTRIBUTOR_B,
      version: 3,
    };

    vi.mocked(api.reserveBounty)
      .mockRejectedValueOnce(versionConflictError({ currentStatus: 'open' }))
      .mockResolvedValueOnce(reserved);
    vi.mocked(api.getBounty).mockResolvedValue(refreshedOpen);

    const { onReserved } = renderDialog();
    const addressInput = screen.getByLabelText(/contributor stellar address/i);
    await user.type(addressInput, CONTRIBUTOR_B);
    await user.click(screen.getByTestId('reserve-submit-button'));

    const conflictAlert = await screen.findByTestId('reserve-conflict-alert');
    expect(conflictAlert).toBeInTheDocument();
    expect(addressInput).toHaveValue(CONTRIBUTOR_B);
    expect(api.reserveBounty).toHaveBeenCalledTimes(1);

    const retryButton = screen.getByTestId('reserve-retry-button');
    expect(retryButton).toHaveTextContent(/refresh and retry/i);
    await waitFor(() => expect(retryButton).toHaveFocus());
    await user.click(retryButton);

    await waitFor(() => expect(onReserved).toHaveBeenCalledTimes(1));
    expect(onReserved).toHaveBeenCalledWith(reserved);
    expect(api.getBounty).toHaveBeenCalledWith('BNTY-400');
    expect(api.reserveBounty).toHaveBeenCalledTimes(2);
    expect(api.reserveBounty).toHaveBeenNthCalledWith(1, 'BNTY-400', CONTRIBUTOR_B, 1);
    expect(api.reserveBounty).toHaveBeenNthCalledWith(2, 'BNTY-400', CONTRIBUTOR_B, 2);
    expect(addressInput).toHaveValue(CONTRIBUTOR_B);
    expect(screen.getByTestId('reserve-submit-button')).toBeDisabled();
    expect(screen.getByTestId('reserve-announcement')).toHaveTextContent(
      /bounty reserved.*version 3/i
    );
  });

  it('sends one request when Reserve is clicked repeatedly while in flight', async () => {
    const user = userEvent.setup();
    let resolveReserve: (bounty: Bounty) => void = () => {};
    vi.mocked(api.reserveBounty).mockReturnValue(
      new Promise<Bounty>((resolve) => {
        resolveReserve = resolve;
      })
    );

    const { onReserved } = renderDialog();
    await user.type(screen.getByLabelText(/contributor stellar address/i), CONTRIBUTOR_A);

    const submit = screen.getByTestId('reserve-submit-button');
    fireEvent.click(submit);
    fireEvent.click(submit);
    fireEvent.submit(submit.closest('form') as HTMLFormElement);

    expect(api.reserveBounty).toHaveBeenCalledTimes(1);
    expect(submit).toBeDisabled();
    expect(submit).toHaveTextContent(/reserving/i);

    resolveReserve({ ...openBounty, status: 'reserved', contributor: CONTRIBUTOR_A, version: 2 });
    await waitFor(() => expect(onReserved).toHaveBeenCalledTimes(1));
    expect(api.reserveBounty).toHaveBeenCalledTimes(1);
    expect(api.reserveBounty).toHaveBeenCalledWith('BNTY-400', CONTRIBUTOR_A, 1);
  });

  it('validates the contributor address without sending a request', async () => {
    const user = userEvent.setup();
    renderDialog();

    await user.type(screen.getByLabelText(/contributor stellar address/i), 'not-a-key');
    await user.click(screen.getByTestId('reserve-submit-button'));

    expect(
      await screen.findByText(/enter a stellar public key/i, { selector: '.field-error' })
    ).toBeInTheDocument();
    expect(api.reserveBounty).not.toHaveBeenCalled();
  });
});

describe('ReserveBountyDialog accessibility (#1797)', () => {
  it('exposes labelled controls and has no axe violations', async () => {
    const { container } = renderDialog();

    expect(screen.getByRole('dialog')).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByLabelText(/contributor stellar address/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reserve bounty' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Close reservation dialog' })).toBeInTheDocument();

    expect(await axe(container)).toHaveNoViolations();
  });

  it('traps Tab focus inside the dialog and closes with Escape', async () => {
    const user = userEvent.setup();
    const { onClose } = renderDialog();

    const input = screen.getByLabelText(/contributor stellar address/i);
    const closeButton = screen.getByRole('button', { name: 'Close' });
    const submitButton = screen.getByRole('button', { name: 'Reserve bounty' });
    const iconClose = screen.getByRole('button', { name: 'Close reservation dialog' });

    await waitFor(() => expect(input).toHaveFocus());

    fireEvent.keyDown(input, { key: 'Tab' });
    expect(closeButton).toHaveFocus();

    fireEvent.keyDown(closeButton, { key: 'Tab' });
    expect(submitButton).toHaveFocus();

    fireEvent.keyDown(submitButton, { key: 'Tab' });
    expect(iconClose).toHaveFocus();

    fireEvent.keyDown(iconClose, { key: 'Tab' });
    expect(input).toHaveFocus();

    fireEvent.keyDown(input, { key: 'Tab', shiftKey: true });
    expect(iconClose).toHaveFocus();

    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('abandons the flow with the Close button without sending a request', async () => {
    const user = userEvent.setup();
    const { onClose } = renderDialog();

    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(api.reserveBounty).not.toHaveBeenCalled();
  });
});
