import React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'jest-axe';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import NotificationSettingsPage from './NotificationSettingsPage';
import * as api from './api';
import type { NotificationPreferences } from './types';

vi.mock('./api', () => ({
  getNotificationPreferences: vi.fn(),
  updateNotificationPreferences: vi.fn(),
}));

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

const ACCOUNT_A = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const ACCOUNT_B = 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB222';

const mockPrefsA: NotificationPreferences = {
  address: ACCOUNT_A,
  optedIn: true,
  channels: {
    email: true,
    webhook: false,
    push: true,
  },
  events: {
    bounty_created: true,
    bounty_reserved: true,
    bounty_submitted: true,
    bounty_released: true,
    bounty_refunded: true,
    bounty_disputed: true,
  },
  preference: {
    address: ACCOUNT_A,
    optIn: true,
    email: 'alice@example.com',
  },
  supportedTransitions: ['bounty_created', 'bounty_released'],
};

describe('NotificationSettingsPage accessibility (#1817)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    if (typeof localStorage !== 'undefined' && typeof localStorage.clear === 'function') {
      localStorage.clear();
    }
    vi.mocked(api.getNotificationPreferences).mockResolvedValue(mockPrefsA);
    vi.mocked(api.updateNotificationPreferences).mockResolvedValue(mockPrefsA);
  });

  it('has zero axe violations in loaded, opted-out, and error states', async () => {
    const { container, unmount } = render(
      <NotificationSettingsPage address={ACCOUNT_A} onBack={() => {}} />
    );

    await waitFor(() => {
      expect(screen.queryByTestId('settings-loading')).not.toBeInTheDocument();
    });

    expect(await axe(container)).toHaveNoViolations();

    // Opted-out state
    const user = userEvent.setup();
    await user.click(screen.getByRole('switch', { name: /master notification opt-in/i }));
    expect(await axe(container)).toHaveNoViolations();

    unmount();

    // Error state
    vi.mocked(api.getNotificationPreferences).mockRejectedValueOnce(new Error('Network offline'));
    const { container: errorContainer } = render(
      <NotificationSettingsPage address={ACCOUNT_B} onBack={() => {}} />
    );
    await waitFor(() => {
      expect(screen.getByTestId('settings-info-banner')).toBeInTheDocument();
    });
    expect(await axe(errorContainer)).toHaveNoViolations();
  });

  it('exposes current address, chosen channels, and saved preference to screen readers', async () => {
    render(<NotificationSettingsPage address={ACCOUNT_A} onBack={() => {}} />);

    await waitFor(() => {
      expect(screen.queryByTestId('settings-loading')).not.toBeInTheDocument();
    });

    const summary = screen.getByTestId('notification-preferences-summary');
    expect(within(summary).getByText(ACCOUNT_A)).toBeInTheDocument();
    expect(screen.getByTestId('summary-chosen-channels')).toHaveTextContent('Email, Browser Push');
    expect(screen.getByTestId('summary-saved-preference')).toHaveTextContent(
      'Opted in (Email, Browser Push)'
    );

    // Toggling a channel updates chosen channels and marks unsaved changes
    const user = userEvent.setup();
    await user.click(screen.getByRole('switch', { name: /webhook notifications toggle/i }));
    expect(screen.getByTestId('summary-chosen-channels')).toHaveTextContent(
      'Email, Webhook, Browser Push'
    );
    expect(screen.getByTestId('summary-saved-preference')).toHaveTextContent('unsaved changes');
  });

  it('maintains sensible keyboard focus order and completes or abandons the flow', async () => {
    const onBack = vi.fn();
    const user = userEvent.setup();

    render(<NotificationSettingsPage address={ACCOUNT_A} onBack={onBack} />);

    await waitFor(() => {
      expect(screen.queryByTestId('settings-loading')).not.toBeInTheDocument();
    });

    // 1. Back button
    await user.tab();
    expect(screen.getByRole('button', { name: /back to bounties/i })).toHaveFocus();

    // 2. Master switch
    await user.tab();
    const masterSwitch = screen.getByRole('switch', { name: /master notification opt-in/i });
    expect(masterSwitch).toHaveFocus();
    expect(masterSwitch).toHaveAttribute('aria-describedby', 'master-toggle-description');

    // 3. Email toggle -> Email input
    await user.tab();
    expect(screen.getByRole('switch', { name: /email notifications toggle/i })).toHaveFocus();
    await user.tab();
    expect(screen.getByLabelText(/email address/i)).toHaveFocus();

    // 4. Webhook toggle
    await user.tab();
    expect(screen.getByRole('switch', { name: /webhook notifications toggle/i })).toHaveFocus();

    // 5. Push toggle
    await user.tab();
    expect(screen.getByRole('switch', { name: /browser push notifications toggle/i })).toHaveFocus();

    // Complete the flow via Save Preferences
    await user.click(screen.getByRole('button', { name: /save preferences/i }));
    await waitFor(() => {
      expect(screen.getByTestId('notification-live-status')).toHaveTextContent(
        /notification preferences saved/i
      );
    });

    // Abandon the flow via Cancel button
    const cancelBtn = screen.getByRole('button', { name: /^cancel$/i });
    cancelBtn.focus();
    await user.keyboard('{Enter}');
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('announces when a contributor opts out during a pending delivery', async () => {
    const user = userEvent.setup();

    // Case 1: Explicit pending delivery prop
    const { unmount } = render(
      <NotificationSettingsPage address={ACCOUNT_A} hasPendingDelivery={true} />
    );

    await waitFor(() => {
      expect(screen.queryByTestId('settings-loading')).not.toBeInTheDocument();
    });

    const masterSwitch = screen.getByRole('switch', { name: /master notification opt-in/i });
    await user.click(masterSwitch);

    expect(screen.getByTestId('notification-live-alert')).toHaveTextContent(
      /opted out of notifications while a delivery is pending/i
    );
    unmount();

    // Case 2: Opting out while a save/delivery update is in flight
    let resolveSave: ((value: NotificationPreferences) => void) | undefined;
    vi.mocked(api.updateNotificationPreferences).mockImplementationOnce(
      () =>
        new Promise<NotificationPreferences>((resolve) => {
          resolveSave = resolve;
        })
    );

    render(<NotificationSettingsPage address={ACCOUNT_A} />);
    await waitFor(() => {
      expect(screen.queryByTestId('settings-loading')).not.toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /save preferences/i }));
    await user.click(screen.getByRole('switch', { name: /master notification opt-in/i }));

    expect(screen.getByTestId('notification-live-alert')).toHaveTextContent(
      /opted out of notifications while a delivery is pending/i
    );

    resolveSave?.(mockPrefsA);
  });

  it('announces preference retrieval failure after account switch and clears stale account data', async () => {
    const { rerender } = render(<NotificationSettingsPage address={ACCOUNT_A} />);

    await waitFor(() => {
      expect(screen.getByLabelText(/email address/i)).toHaveValue('alice@example.com');
    });

    vi.mocked(api.getNotificationPreferences).mockRejectedValueOnce(
      new Error('503 Service Unavailable')
    );

    rerender(<NotificationSettingsPage address={ACCOUNT_B} />);

    await waitFor(() => {
      expect(screen.getByTestId('settings-info-banner')).toHaveAttribute('role', 'alert');
    });

    expect(screen.getByTestId('settings-info-banner')).toHaveTextContent(
      /preference retrieval failed after switching to account/i
    );
    expect(screen.getByTestId('notification-live-alert')).toHaveTextContent(
      /preference retrieval failed after switching to account/i
    );
    // Stale email from Account A must not leak into Account B
    expect(screen.getByLabelText(/email address/i)).toHaveValue('');
  });

  it('focuses invalid email input and announces validation error via role="alert"', async () => {
    const user = userEvent.setup();
    render(<NotificationSettingsPage address={ACCOUNT_A} />);

    await waitFor(() => {
      expect(screen.queryByTestId('settings-loading')).not.toBeInTheDocument();
    });

    const emailInput = screen.getByLabelText(/email address/i);
    await user.clear(emailInput);
    await user.type(emailInput, 'not-an-email');

    await user.click(screen.getByRole('button', { name: /save preferences/i }));

    const errorEl = screen.getByTestId('channel-email-error');
    expect(errorEl).toHaveAttribute('role', 'alert');
    expect(errorEl).toHaveTextContent(/please enter a valid email address/i);
    expect(emailInput).toHaveAttribute('aria-invalid', 'true');
    expect(emailInput).toHaveFocus();
  });
});
