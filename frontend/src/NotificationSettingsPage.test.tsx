import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock('@stellar/freighter-api', () => ({
  isConnected: vi.fn(),
  requestAccess: vi.fn(),
}));

vi.mock('./api', () => ({
  getNotificationPreferences: vi.fn(),
  updateNotificationPreferences: vi.fn(),
}));

import { isConnected, requestAccess } from '@stellar/freighter-api';
import { toast } from 'sonner';
import { getNotificationPreferences, updateNotificationPreferences } from './api';
import { useWallet } from './hooks/useWallet';
import NotificationSettingsPage from './NotificationSettingsPage';
import type { NotificationPreferences } from './types';

const WALLET_A = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const WALLET_B = 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBWHF';
const WALLET_STORAGE_KEY = 'stellar-bounty-board-wallet';
const PREFERENCES_STORAGE_PREFIX = 'stellar-bounty-board-notification-preferences-';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makePreferences(
  overrides: Partial<NotificationPreferences> = {}
): NotificationPreferences {
  const address = overrides.address ?? WALLET_A;
  return {
    address,
    optedIn: true,
    channels: { email: true, webhook: false, push: true },
    events: {
      bounty_created: true,
      bounty_reserved: true,
      bounty_submitted: true,
      bounty_released: true,
      bounty_refunded: true,
      bounty_disputed: true,
    },
    preference: {
      address,
      optIn: true,
      email: 'alice@example.com',
    },
    supportedTransitions: ['reserved', 'submitted', 'released'],
    ...overrides,
  };
}

/**
 * Wallet test double: drives the real useWallet hook against a mocked Freighter
 * API and renders NotificationSettingsPage for the current wallet address.
 */
function WalletNotificationHarness() {
  const { address, connect, disconnect } = useWallet();

  return (
    <div>
      <output data-testid="wallet-address">{address ?? 'disconnected'}</output>
      <button type="button" data-testid="wallet-connect" onClick={() => void connect()}>
        Switch wallet
      </button>
      <button type="button" data-testid="wallet-disconnect" onClick={disconnect}>
        Disconnect wallet
      </button>
      {address ? (
        <NotificationSettingsPage address={address} />
      ) : (
        <p data-testid="wallet-disconnected">Connect a wallet to manage notifications.</p>
      )}
    </div>
  );
}

function connectWallet(address: string) {
  vi.mocked(requestAccess).mockResolvedValueOnce(address as never);
}

beforeEach(() => {
  vi.resetAllMocks();
  window.localStorage.clear();
  vi.mocked(isConnected).mockResolvedValue({ isConnected: true });
  vi.mocked(getNotificationPreferences).mockResolvedValue(makePreferences());
  vi.mocked(updateNotificationPreferences).mockResolvedValue(makePreferences());
});

describe('NotificationSettingsPage opt-in controls (#1819, SBB-2026-350)', () => {
  it('shows the connected wallet address, channels, and saved preferences', async () => {
    window.localStorage.setItem(WALLET_STORAGE_KEY, JSON.stringify(WALLET_A));
    vi.mocked(getNotificationPreferences).mockResolvedValue(
      makePreferences({
        address: WALLET_A,
        optedIn: true,
        channels: { email: true, webhook: true, push: false },
        events: {
          bounty_created: true,
          bounty_disputed: false,
        },
        preference: {
          address: WALLET_A,
          optIn: true,
          email: 'alice@example.com',
          webhookUrl: 'https://hooks.example.com/alice',
        },
      })
    );

    render(<WalletNotificationHarness />);

    expect(screen.getByTestId('wallet-address')).toHaveTextContent(WALLET_A);
    await waitFor(() => expect(screen.queryByTestId('settings-loading')).not.toBeInTheDocument());

    expect(getNotificationPreferences).toHaveBeenCalledTimes(1);
    expect(getNotificationPreferences).toHaveBeenCalledWith(WALLET_A);
    expect(screen.getByTitle(WALLET_A)).toBeInTheDocument();
    expect(
      screen.getByText(`${WALLET_A.slice(0, 6)}...${WALLET_A.slice(-4)}`)
    ).toBeInTheDocument();

    expect(screen.getByTestId('master-opt-in-toggle')).toBeChecked();
    expect(screen.getByTestId('channel-email-toggle')).toBeChecked();
    expect(screen.getByTestId('channel-webhook-toggle')).toBeChecked();
    expect(screen.getByTestId('channel-push-toggle')).not.toBeChecked();
    expect(screen.getByTestId('channel-email-input')).toHaveValue('alice@example.com');
    expect(screen.getByTestId('channel-webhook-input')).toHaveValue(
      'https://hooks.example.com/alice'
    );
    expect(screen.getByTestId('event-toggle-bounty_created')).toBeChecked();
    expect(screen.getByTestId('event-toggle-bounty_disputed')).not.toBeChecked();
    expect(screen.queryByTestId('settings-info-banner')).not.toBeInTheDocument();
  });

  it('opts out while a save is pending without duplicate submission and keeps unrelated state', async () => {
    const user = userEvent.setup();
    window.localStorage.setItem(WALLET_STORAGE_KEY, JSON.stringify(WALLET_A));

    const initial = makePreferences({
      address: WALLET_A,
      optedIn: true,
      channels: { email: true, webhook: false, push: true },
      preference: {
        address: WALLET_A,
        optIn: true,
        email: 'dev@example.com',
      },
    });
    vi.mocked(getNotificationPreferences).mockResolvedValue(initial);

    const firstSave = deferred<NotificationPreferences>();
    vi.mocked(updateNotificationPreferences)
      .mockImplementationOnce(() => firstSave.promise)
      .mockResolvedValueOnce(
        makePreferences({
          ...initial,
          optedIn: false,
          preference: {
            address: WALLET_A,
            optIn: false,
            email: 'ops@example.com',
            webhookUrl: 'https://hooks.example.com/notify',
          },
        })
      );

    render(<WalletNotificationHarness />);
    await waitFor(() => expect(screen.queryByTestId('settings-loading')).not.toBeInTheDocument());

    // Change unrelated state before saving.
    await user.click(screen.getByTestId('channel-webhook-toggle'));
    await user.type(
      screen.getByTestId('channel-webhook-input'),
      'https://hooks.example.com/notify'
    );
    const emailInput = screen.getByTestId('channel-email-input');
    await user.clear(emailInput);
    await user.type(emailInput, 'ops@example.com');
    await user.click(screen.getByTestId('event-toggle-bounty_created'));

    const saveButton = screen.getByTestId('save-preferences-button');
    await user.click(saveButton);
    await waitFor(() => expect(updateNotificationPreferences).toHaveBeenCalledTimes(1));

    expect(updateNotificationPreferences).toHaveBeenCalledWith(
      WALLET_A,
      expect.objectContaining({
        optIn: true,
        optedIn: true,
        email: 'ops@example.com',
        webhookUrl: 'https://hooks.example.com/notify',
        channels: { email: true, webhook: true, push: true },
        events: expect.objectContaining({ bounty_created: false }),
      })
    );

    // In-flight state is reflected while the save request is pending.
    expect(saveButton).toBeDisabled();
    expect(saveButton).toHaveTextContent('Saving Preferences...');

    // Contributor opts out while the previous save is still pending.
    await user.click(screen.getByTestId('master-opt-in-toggle'));
    expect(screen.getByTestId('master-opt-in-toggle')).not.toBeChecked();
    for (const channelTestId of [
      'channel-email-toggle',
      'channel-webhook-toggle',
      'channel-push-toggle',
      'event-toggle-bounty_created',
    ]) {
      const control = screen.getByTestId(channelTestId);
      expect(control).not.toBeChecked();
      expect(control).toBeDisabled();
    }
    expect(screen.queryByTestId('channel-email-input')).not.toBeInTheDocument();
    expect(screen.queryByTestId('channel-webhook-input')).not.toBeInTheDocument();

    // A duplicate click or form submit while pending must not send another PUT.
    fireEvent.click(saveButton);
    fireEvent.submit(screen.getByTestId('notification-form'));
    await act(async () => {
      await Promise.resolve();
    });
    expect(updateNotificationPreferences).toHaveBeenCalledTimes(1);
    expect(toast.success).not.toHaveBeenCalled();
    expect(screen.queryByTestId('settings-loading')).not.toBeInTheDocument();

    // Pending request resolves: the page returns to an idle save state.
    await act(async () => {
      firstSave.resolve(makePreferences({ ...initial, optedIn: true }));
    });
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(saveButton).not.toBeDisabled());
    expect(saveButton).toHaveTextContent('Save Preferences');
    expect(screen.getByTestId('master-opt-in-toggle')).not.toBeChecked();

    // A later explicit save persists the opt-out with unrelated state intact.
    await user.click(saveButton);
    await waitFor(() => expect(updateNotificationPreferences).toHaveBeenCalledTimes(2));
    expect(updateNotificationPreferences).toHaveBeenLastCalledWith(
      WALLET_A,
      expect.objectContaining({
        optIn: false,
        optedIn: false,
        email: 'ops@example.com',
        webhookUrl: 'https://hooks.example.com/notify',
        channels: { email: true, webhook: true, push: true },
        events: expect.objectContaining({ bounty_created: false }),
      })
    );

    await waitFor(() => {
      const cached = window.localStorage.getItem(`${PREFERENCES_STORAGE_PREFIX}${WALLET_A}`);
      expect(cached).not.toBeNull();
      expect(JSON.parse(cached as string)).toMatchObject({
        optIn: false,
        optedIn: false,
        email: 'ops@example.com',
        webhookUrl: 'https://hooks.example.com/notify',
        channels: { email: true, webhook: true, push: true },
      });
      expect(JSON.parse(cached as string).events.bounty_created).toBe(false);
    });
    expect(toast.success).toHaveBeenCalledTimes(2);
  });

  it('shows an error after an account switch fails to load, then recovers with re-fetched state', async () => {
    const user = userEvent.setup();
    window.localStorage.setItem(WALLET_STORAGE_KEY, JSON.stringify(WALLET_A));

    const initial = makePreferences({
      address: WALLET_A,
      optedIn: true,
      channels: { email: true, webhook: false, push: true },
      preference: {
        address: WALLET_A,
        optIn: true,
        email: 'alice@example.com',
      },
    });
    const recovery = deferred<NotificationPreferences>();

    vi.mocked(getNotificationPreferences)
      .mockResolvedValueOnce(initial)
      .mockRejectedValueOnce(new Error('Preferences service unavailable'))
      .mockImplementationOnce(() => recovery.promise);
    connectWallet(WALLET_B);
    connectWallet(WALLET_A);

    render(<WalletNotificationHarness />);
    await waitFor(() => expect(screen.queryByTestId('settings-loading')).not.toBeInTheDocument());
    expect(screen.getByTestId('channel-email-input')).toHaveValue('alice@example.com');

    // Switch to wallet B; preference retrieval fails.
    await user.click(screen.getByTestId('wallet-connect'));
    await waitFor(() => expect(getNotificationPreferences).toHaveBeenNthCalledWith(2, WALLET_B));
    await waitFor(() =>
      expect(screen.getByTestId('settings-info-banner')).toHaveTextContent(
        'Preferences service unavailable'
      )
    );

    expect(screen.queryByTestId('settings-loading')).not.toBeInTheDocument();
    expect(screen.getByTestId('wallet-address')).toHaveTextContent(WALLET_B);
    expect(screen.getByTitle(WALLET_B)).toBeInTheDocument();
    expect(screen.queryByTitle(WALLET_A)).not.toBeInTheDocument();
    expect(screen.getByTestId('notification-form')).toBeInTheDocument();
    expect(screen.getByTestId('save-preferences-button')).not.toBeDisabled();
    expect(updateNotificationPreferences).not.toHaveBeenCalled();

    // Recover by switching back to wallet A; a fresh request is started.
    await user.click(screen.getByTestId('wallet-connect'));
    await waitFor(() => expect(getNotificationPreferences).toHaveBeenNthCalledWith(3, WALLET_A));

    expect(screen.getByTestId('settings-loading')).toBeInTheDocument();
    expect(screen.queryByTestId('settings-info-banner')).not.toBeInTheDocument();
    expect(screen.getByTestId('wallet-address')).toHaveTextContent(WALLET_A);

    await act(async () => {
      recovery.resolve(
        makePreferences({
          address: WALLET_A,
          optedIn: true,
          channels: { email: false, webhook: true, push: false },
          events: {
            bounty_created: false,
            bounty_disputed: true,
          },
          preference: {
            address: WALLET_A,
            optIn: true,
            email: 'recovered@example.com',
            webhookUrl: 'https://hooks.example.com/recovered',
          },
        })
      );
    });

    await waitFor(() => expect(screen.queryByTestId('settings-loading')).not.toBeInTheDocument());
    expect(screen.queryByTestId('settings-info-banner')).not.toBeInTheDocument();
    expect(screen.getByTitle(WALLET_A)).toBeInTheDocument();
    expect(screen.getByTestId('master-opt-in-toggle')).toBeChecked();
    expect(screen.getByTestId('channel-email-toggle')).not.toBeChecked();
    expect(screen.getByTestId('channel-webhook-toggle')).toBeChecked();
    expect(screen.getByTestId('channel-push-toggle')).not.toBeChecked();
    expect(screen.queryByTestId('channel-email-input')).not.toBeInTheDocument();
    expect(screen.getByTestId('channel-webhook-input')).toHaveValue(
      'https://hooks.example.com/recovered'
    );
    expect(screen.getByTestId('event-toggle-bounty_created')).not.toBeChecked();
    expect(screen.getByTestId('event-toggle-bounty_disputed')).toBeChecked();
    expect(getNotificationPreferences).toHaveBeenCalledTimes(3);
    expect(updateNotificationPreferences).not.toHaveBeenCalled();
  });

  it('ignores a stale preference response from the previous wallet address', async () => {
    const user = userEvent.setup();
    window.localStorage.setItem(WALLET_STORAGE_KEY, JSON.stringify(WALLET_A));

    const firstWalletRequest = deferred<NotificationPreferences>();
    const secondWalletRequest = deferred<NotificationPreferences>();
    vi.mocked(getNotificationPreferences)
      .mockImplementationOnce(() => firstWalletRequest.promise)
      .mockImplementationOnce(() => secondWalletRequest.promise);
    connectWallet(WALLET_B);

    render(<WalletNotificationHarness />);
    await waitFor(() => expect(getNotificationPreferences).toHaveBeenNthCalledWith(1, WALLET_A));

    // Switch accounts before the first wallet's retrieval completes.
    await user.click(screen.getByTestId('wallet-connect'));
    await waitFor(() => expect(getNotificationPreferences).toHaveBeenNthCalledWith(2, WALLET_B));
    expect(screen.getByTestId('wallet-address')).toHaveTextContent(WALLET_B);

    await act(async () => {
      secondWalletRequest.resolve(
        makePreferences({
          address: WALLET_B,
          optedIn: false,
          channels: { email: false, webhook: true, push: false },
          preference: {
            address: WALLET_B,
            optIn: false,
            email: 'bob@example.com',
            webhookUrl: 'https://hooks.example.com/bob',
          },
        })
      );
    });

    await waitFor(() => expect(screen.queryByTestId('settings-loading')).not.toBeInTheDocument());
    expect(screen.getByTitle(WALLET_B)).toBeInTheDocument();
    expect(screen.getByTestId('master-opt-in-toggle')).not.toBeChecked();

    // Late response for wallet A must not overwrite wallet B's state.
    await act(async () => {
      firstWalletRequest.resolve(
        makePreferences({
          address: WALLET_A,
          optedIn: true,
          preference: {
            address: WALLET_A,
            optIn: true,
            email: 'alice@example.com',
          },
        })
      );
    });

    expect(screen.getByTestId('wallet-address')).toHaveTextContent(WALLET_B);
    expect(screen.getByTitle(WALLET_B)).toBeInTheDocument();
    expect(screen.getByTestId('master-opt-in-toggle')).not.toBeChecked();
    expect(screen.queryByTestId('settings-info-banner')).not.toBeInTheDocument();
    expect(getNotificationPreferences).toHaveBeenCalledTimes(2);
    expect(updateNotificationPreferences).not.toHaveBeenCalled();
  });
});
