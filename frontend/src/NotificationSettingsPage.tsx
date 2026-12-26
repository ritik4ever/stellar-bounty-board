import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { toast } from 'sonner';
import {
  Bell,
  Mail,
  Webhook,
  Smartphone,
  ArrowLeft,
  Save,
  AlertCircle,
} from 'lucide-react';
import { getNotificationPreferences, updateNotificationPreferences } from './api';
import type { NotificationPreferences } from './types';

const STORAGE_KEY_PREFIX = 'stellar-bounty-board-notification-preferences-';

const DEFAULT_EVENTS: Record<string, boolean> = {
  bounty_created: true,
  bounty_reserved: true,
  bounty_submitted: true,
  bounty_released: true,
  bounty_refunded: true,
  bounty_disputed: true,
};

const EVENT_LABELS: Record<string, { title: string; description: string }> = {
  bounty_created: {
    title: 'Bounty Created',
    description: 'Receive alerts when new bounties are funded and open for contribution.',
  },
  bounty_reserved: {
    title: 'Bounty Reserved',
    description: 'Notify when a contributor reserves a task.',
  },
  bounty_submitted: {
    title: 'Work Submitted',
    description: 'Get notified when pull requests or deliverables are submitted for review.',
  },
  bounty_released: {
    title: 'Payout Released',
    description: 'Receive instant alerts when bounty payouts are released to contributors.',
  },
  bounty_refunded: {
    title: 'Escrow Refunded',
    description: 'Notify when expired or cancelled bounties are refunded to maintainers.',
  },
  bounty_disputed: {
    title: 'Dispute Raised',
    description: 'Immediate alert when a bounty is flagged for arbitration.',
  },
};

interface SavedPreferenceSnapshot {
  optIn: boolean;
  channels: {
    email: boolean;
    webhook: boolean;
    push: boolean;
  };
}

interface NotificationSettingsPageProps {
  address?: string;
  onBack?: () => void;
  hasPendingDelivery?: boolean;
}

function formatAddressShort(addr: string): string {
  if (addr.length <= 12) return addr;
  return `${addr.slice(0, 6)}...${addr.slice(-4)}`;
}

function formatChosenChannels(
  optIn: boolean,
  channels: { email: boolean; webhook: boolean; push: boolean }
): string {
  if (!optIn) return 'None (opted out)';
  const active: string[] = [];
  if (channels.email) active.push('Email');
  if (channels.webhook) active.push('Webhook');
  if (channels.push) active.push('Browser Push');
  return active.length > 0 ? active.join(', ') : 'None selected';
}

export default function NotificationSettingsPage({
  address = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
  onBack,
  hasPendingDelivery = false,
}: NotificationSettingsPageProps) {
  const [optIn, setOptIn] = useState<boolean>(true);
  const [emailEnabled, setEmailEnabled] = useState<boolean>(true);
  const [email, setEmail] = useState<string>('');
  const [webhookEnabled, setWebhookEnabled] = useState<boolean>(false);
  const [webhookUrl, setWebhookUrl] = useState<string>('');
  const [pushEnabled, setPushEnabled] = useState<boolean>(true);
  const [events, setEvents] = useState<Record<string, boolean>>(DEFAULT_EVENTS);

  const [loading, setLoading] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [webhookError, setWebhookError] = useState<string | null>(null);
  const [savedSnapshot, setSavedSnapshot] = useState<SavedPreferenceSnapshot | null>(null);
  const [statusAnnouncement, setStatusAnnouncement] = useState<string>('');
  const [alertAnnouncement, setAlertAnnouncement] = useState<string>('');

  const previousAddressRef = useRef<string>(address);
  const emailInputRef = useRef<HTMLInputElement | null>(null);
  const webhookInputRef = useRef<HTMLInputElement | null>(null);

  // Load from local storage or backend
  useEffect(() => {
    let active = true;
    const isAccountSwitch = previousAddressRef.current !== address;
    previousAddressRef.current = address;

    // Reset state to defaults before loading the new account to avoid leaking prior account data
    let nextOptIn = true;
    let nextEmailEnabled = true;
    let nextWebhookEnabled = false;
    let nextPushEnabled = true;
    let nextEmail = '';
    let nextWebhookUrl = '';
    let nextEvents: Record<string, boolean> = { ...DEFAULT_EVENTS };

    // Load initial local storage cache if available
    try {
      const cached = localStorage.getItem(`${STORAGE_KEY_PREFIX}${address}`);
      if (cached) {
        const parsed = JSON.parse(cached);
        if (typeof parsed.optIn === 'boolean') nextOptIn = parsed.optIn;
        if (parsed.channels) {
          nextEmailEnabled = Boolean(parsed.channels.email);
          nextWebhookEnabled = Boolean(parsed.channels.webhook);
          nextPushEnabled = Boolean(parsed.channels.push);
        }
        if (parsed.email) nextEmail = parsed.email;
        if (parsed.webhookUrl) nextWebhookUrl = parsed.webhookUrl;
        if (parsed.events) nextEvents = { ...DEFAULT_EVENTS, ...parsed.events };
      }
    } catch {
      // ignore JSON parse error
    }

    setOptIn(nextOptIn);
    setEmailEnabled(nextEmailEnabled);
    setWebhookEnabled(nextWebhookEnabled);
    setPushEnabled(nextPushEnabled);
    setEmail(nextEmail);
    setWebhookUrl(nextWebhookUrl);
    setEvents(nextEvents);
    setEmailError(null);
    setWebhookError(null);
    setError(null);
    setSavedSnapshot(null);

    if (isAccountSwitch) {
      setStatusAnnouncement(
        `Switched to account ${formatAddressShort(address)}. Loading notification preferences.`
      );
    }

    // Fetch live preferences from backend
    setLoading(true);
    getNotificationPreferences(address)
      .then((data: NotificationPreferences) => {
        if (!active) return;
        const loadedOptIn = data.optedIn ?? true;
        const loadedEmail = data.channels?.email ?? true;
        const loadedWebhook = data.channels?.webhook ?? false;
        const loadedPush = data.channels?.push ?? true;

        setOptIn(loadedOptIn);
        setEmailEnabled(loadedEmail);
        setWebhookEnabled(loadedWebhook);
        setPushEnabled(loadedPush);
        if (data.preference?.email !== undefined) setEmail(data.preference.email);
        if (data.preference?.webhookUrl !== undefined) setWebhookUrl(data.preference.webhookUrl);
        if (data.events && Object.keys(data.events).length > 0) {
          setEvents({ ...DEFAULT_EVENTS, ...data.events });
        }
        setSavedSnapshot({
          optIn: loadedOptIn,
          channels: {
            email: loadedEmail,
            webhook: loadedWebhook,
            push: loadedPush,
          },
        });
        setError(null);
        setAlertAnnouncement('');
        if (isAccountSwitch) {
          setStatusAnnouncement(
            `Loaded saved notification preferences for account ${formatAddressShort(address)}.`
          );
        }
      })
      .catch((err) => {
        if (!active) return;
        const detail =
          err instanceof Error ? err.message : 'Using default notification configuration';
        const message = isAccountSwitch
          ? `Preference retrieval failed after switching to account ${formatAddressShort(address)}: ${detail}`
          : detail;
        setError(message);
        setAlertAnnouncement(message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [address]);

  const handleMasterOptInChange = useCallback(
    (nextChecked: boolean) => {
      setOptIn(nextChecked);
      if (!nextChecked) {
        if (saving || hasPendingDelivery) {
          setAlertAnnouncement(
            'Opted out of notifications while a delivery is pending. Pending deliveries may still complete, and future notifications are disabled.'
          );
        } else {
          setStatusAnnouncement(
            'Notifications opted out. All delivery channels and lifecycle events are disabled.'
          );
        }
      } else {
        setAlertAnnouncement('');
        setStatusAnnouncement('Notifications opted in.');
      }
    },
    [saving, hasPendingDelivery]
  );

  const handleToggleEvent = useCallback((eventKey: string) => {
    setEvents((prev) => ({
      ...prev,
      [eventKey]: !prev[eventKey],
    }));
  }, []);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;

    setEmailError(null);
    setWebhookError(null);

    if (emailEnabled && optIn && email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      const msg = 'Please enter a valid email address.';
      setEmailError(msg);
      setAlertAnnouncement(msg);
      toast.error(msg);
      emailInputRef.current?.focus();
      return;
    }

    if (webhookEnabled && optIn && webhookUrl.trim() && !/^https?:\/\//i.test(webhookUrl.trim())) {
      const msg = 'Webhook URL must start with http:// or https://';
      setWebhookError(msg);
      setAlertAnnouncement(msg);
      toast.error(msg);
      webhookInputRef.current?.focus();
      return;
    }

    setSaving(true);
    setStatusAnnouncement('Saving notification preferences...');
    try {
      const payload = {
        optIn,
        optedIn: optIn,
        email: emailEnabled ? email.trim() : undefined,
        webhookUrl: webhookEnabled ? webhookUrl.trim() : undefined,
        channels: {
          email: emailEnabled,
          webhook: webhookEnabled,
          push: pushEnabled,
        },
        events,
      };

      await updateNotificationPreferences(address, payload);

      // Persist to local storage
      try {
        localStorage.setItem(
          `${STORAGE_KEY_PREFIX}${address}`,
          JSON.stringify({ ...payload, updatedAt: Date.now() })
        );
      } catch {
        // ignore
      }

      const nextSnapshot: SavedPreferenceSnapshot = {
        optIn,
        channels: {
          email: emailEnabled,
          webhook: webhookEnabled,
          push: pushEnabled,
        },
      };
      setSavedSnapshot(nextSnapshot);
      const channelsSummary = formatChosenChannels(optIn, nextSnapshot.channels);
      setStatusAnnouncement(
        `Notification preferences saved for account ${formatAddressShort(address)}. Status: ${optIn ? 'Opted in' : 'Opted out'}. Chosen channels: ${channelsSummary}.`
      );
      toast.success('Notification preferences saved successfully!');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to save notification preferences.';
      setAlertAnnouncement(msg);
      toast.error(msg);
    } finally {
      setSaving(false);
    }
  };

  const chosenChannelsText = useMemo(
    () =>
      formatChosenChannels(optIn, {
        email: emailEnabled,
        webhook: webhookEnabled,
        push: pushEnabled,
      }),
    [optIn, emailEnabled, webhookEnabled, pushEnabled]
  );

  const savedPreferenceText = useMemo(() => {
    if (!savedSnapshot) {
      return loading ? 'Loading saved preference...' : 'Not yet saved (using default configuration)';
    }
    const statusLabel = savedSnapshot.optIn ? 'Opted in' : 'Opted out';
    const channelsLabel = formatChosenChannels(savedSnapshot.optIn, savedSnapshot.channels);
    const hasUnsavedChanges =
      savedSnapshot.optIn !== optIn ||
      savedSnapshot.channels.email !== emailEnabled ||
      savedSnapshot.channels.webhook !== webhookEnabled ||
      savedSnapshot.channels.push !== pushEnabled;
    return `${statusLabel} (${channelsLabel})${hasUnsavedChanges ? ' — unsaved changes' : ''}`;
  }, [savedSnapshot, loading, optIn, emailEnabled, webhookEnabled, pushEnabled]);

  return (
    <main
      className="notification-settings-page"
      data-testid="notification-settings-page"
      aria-labelledby="notification-settings-heading"
    >
      {/* Screen-reader live regions for polite status updates and assertive alerts */}
      <div
        className="sr-only"
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-testid="notification-live-status"
      >
        {statusAnnouncement}
      </div>
      <div
        className="sr-only"
        role="alert"
        aria-live="assertive"
        aria-atomic="true"
        data-testid="notification-live-alert"
      >
        {alertAnnouncement}
      </div>

      <div className="settings-header-nav">
        {onBack && (
          <button
            type="button"
            className="secondary-button back-button"
            onClick={onBack}
            data-testid="notification-back-button"
          >
            <ArrowLeft size={16} aria-hidden="true" />
            <span>Back to Bounties</span>
          </button>
        )}
      </div>

      <div className="settings-container">
        <header className="settings-title-section">
          <div className="title-with-icon">
            <Bell className="settings-icon" size={28} aria-hidden="true" />
            <div>
              <h1 id="notification-settings-heading">Notification Preferences</h1>
              <p className="subtitle">
                Configure your real-time alerts across channels and bounty lifecycle events.
              </p>
            </div>
          </div>
          <div
            className="wallet-badge"
            title={address}
            data-testid="notification-account-badge"
            aria-label={`Current account address: ${address}`}
          >
            <span>Account:</span>
            <code aria-hidden="true">{formatAddressShort(address)}</code>
            <span className="sr-only">{address}</span>
          </div>
        </header>

        <section
          className="settings-section notification-summary-section"
          aria-label="Current notification summary"
          data-testid="notification-preferences-summary"
        >
          <dl className="notification-summary-list">
            <div>
              <dt>Current address</dt>
              <dd>{address}</dd>
            </div>
            <div>
              <dt>Chosen channels</dt>
              <dd data-testid="summary-chosen-channels">{chosenChannelsText}</dd>
            </div>
            <div>
              <dt>Saved preference</dt>
              <dd data-testid="summary-saved-preference">{savedPreferenceText}</dd>
            </div>
          </dl>
        </section>

        {loading && (
          <div
            className="loading-state"
            data-testid="settings-loading"
            role="status"
            aria-live="polite"
          >
            <p>Loading notification preferences...</p>
          </div>
        )}

        {error && !loading && (
          <div
            className="info-banner"
            data-testid="settings-info-banner"
            role="alert"
            aria-live="assertive"
          >
            <AlertCircle size={18} aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        <form
          onSubmit={handleSave}
          className="settings-form"
          data-testid="notification-form"
          aria-busy={loading || saving}
          noValidate
        >
          {/* Master Opt-in Section */}
          <section
            className="settings-section master-toggle-section"
            aria-labelledby="master-toggle-heading"
          >
            <div className="section-header">
              <div>
                <h2 id="master-toggle-heading">Master Notification Switch</h2>
                <p id="master-toggle-description">
                  Enable or disable all notifications for this account.
                </p>
              </div>
              <label className="toggle-switch">
                <input
                  id="master-opt-in-toggle"
                  type="checkbox"
                  role="switch"
                  data-testid="master-opt-in-toggle"
                  checked={optIn}
                  onChange={(e) => handleMasterOptInChange(e.target.checked)}
                  aria-label="Master notification opt-in"
                  aria-describedby="master-toggle-description"
                  aria-checked={optIn}
                />
                <span className="slider round" aria-hidden="true"></span>
              </label>
            </div>
          </section>

          {/* Delivery Channels */}
          <section className="settings-section" aria-labelledby="delivery-channels-heading">
            <div className="section-title">
              <h2 id="delivery-channels-heading">Delivery Channels</h2>
              <p>Choose where you would like to receive bounty updates.</p>
            </div>

            <div className="channel-list">
              {/* Email Channel */}
              <div className="channel-item">
                <div className="channel-main">
                  <div className="channel-info">
                    <Mail size={20} className="channel-icon" aria-hidden="true" />
                    <div>
                      <strong>Email Alerts</strong>
                      <p id="channel-email-description">
                        Receive rich email summaries for key lifecycle transitions.
                      </p>
                    </div>
                  </div>
                  <label className="toggle-switch">
                    <input
                      id="channel-email-toggle"
                      type="checkbox"
                      role="switch"
                      data-testid="channel-email-toggle"
                      checked={emailEnabled && optIn}
                      disabled={!optIn}
                      onChange={(e) => setEmailEnabled(e.target.checked)}
                      aria-label="Email notifications toggle"
                      aria-describedby="channel-email-description"
                      aria-checked={emailEnabled && optIn}
                    />
                    <span className="slider round" aria-hidden="true"></span>
                  </label>
                </div>
                {emailEnabled && optIn && (
                  <div className="channel-input-field">
                    <label htmlFor="email-input">Email Address</label>
                    <input
                      ref={emailInputRef}
                      id="email-input"
                      type="email"
                      data-testid="channel-email-input"
                      placeholder="developer@example.com"
                      value={email}
                      onChange={(e) => {
                        setEmail(e.target.value);
                        if (emailError) setEmailError(null);
                      }}
                      aria-invalid={Boolean(emailError)}
                      aria-describedby={emailError ? 'email-input-error' : undefined}
                    />
                    {emailError && (
                      <p
                        id="email-input-error"
                        className="field-error"
                        role="alert"
                        data-testid="channel-email-error"
                      >
                        {emailError}
                      </p>
                    )}
                  </div>
                )}
              </div>

              {/* Webhook Channel */}
              <div className="channel-item">
                <div className="channel-main">
                  <div className="channel-info">
                    <Webhook size={20} className="channel-icon" aria-hidden="true" />
                    <div>
                      <strong>Webhook Integration</strong>
                      <p id="channel-webhook-description">
                        Post signed JSON payloads to your custom server endpoint or bot.
                      </p>
                    </div>
                  </div>
                  <label className="toggle-switch">
                    <input
                      id="channel-webhook-toggle"
                      type="checkbox"
                      role="switch"
                      data-testid="channel-webhook-toggle"
                      checked={webhookEnabled && optIn}
                      disabled={!optIn}
                      onChange={(e) => setWebhookEnabled(e.target.checked)}
                      aria-label="Webhook notifications toggle"
                      aria-describedby="channel-webhook-description"
                      aria-checked={webhookEnabled && optIn}
                    />
                    <span className="slider round" aria-hidden="true"></span>
                  </label>
                </div>
                {webhookEnabled && optIn && (
                  <div className="channel-input-field">
                    <label htmlFor="webhook-input">Webhook URL</label>
                    <input
                      ref={webhookInputRef}
                      id="webhook-input"
                      type="url"
                      data-testid="channel-webhook-input"
                      placeholder="https://api.myproject.org/webhooks/bounties"
                      value={webhookUrl}
                      onChange={(e) => {
                        setWebhookUrl(e.target.value);
                        if (webhookError) setWebhookError(null);
                      }}
                      aria-invalid={Boolean(webhookError)}
                      aria-describedby={webhookError ? 'webhook-input-error' : undefined}
                    />
                    {webhookError && (
                      <p
                        id="webhook-input-error"
                        className="field-error"
                        role="alert"
                        data-testid="channel-webhook-error"
                      >
                        {webhookError}
                      </p>
                    )}
                  </div>
                )}
              </div>

              {/* Browser Push */}
              <div className="channel-item">
                <div className="channel-main">
                  <div className="channel-info">
                    <Smartphone size={20} className="channel-icon" aria-hidden="true" />
                    <div>
                      <strong>Browser & In-App Alerts</strong>
                      <p id="channel-push-description">
                        Instant desktop and mobile push notifications via Web Push.
                      </p>
                    </div>
                  </div>
                  <label className="toggle-switch">
                    <input
                      id="channel-push-toggle"
                      type="checkbox"
                      role="switch"
                      data-testid="channel-push-toggle"
                      checked={pushEnabled && optIn}
                      disabled={!optIn}
                      onChange={(e) => setPushEnabled(e.target.checked)}
                      aria-label="Browser push notifications toggle"
                      aria-describedby="channel-push-description"
                      aria-checked={pushEnabled && optIn}
                    />
                    <span className="slider round" aria-hidden="true"></span>
                  </label>
                </div>
              </div>
            </div>
          </section>

          {/* Event Lifecycle Types */}
          <section className="settings-section" aria-labelledby="lifecycle-events-heading">
            <div className="section-title">
              <h2 id="lifecycle-events-heading">Bounty Lifecycle Events</h2>
              <p>Select which specific milestones trigger notification dispatches.</p>
            </div>

            <div className="events-grid">
              {Object.entries(EVENT_LABELS).map(([eventKey, info]) => {
                const isChecked = Boolean(events[eventKey] && optIn);
                const descId = `event-desc-${eventKey}`;
                return (
                  <div key={eventKey} className="event-item" data-testid={`event-item-${eventKey}`}>
                    <div className="event-info">
                      <strong>{info.title}</strong>
                      <p id={descId}>{info.description}</p>
                    </div>
                    <label className="toggle-switch">
                      <input
                        id={`event-toggle-${eventKey}`}
                        type="checkbox"
                        role="switch"
                        data-testid={`event-toggle-${eventKey}`}
                        checked={isChecked}
                        disabled={!optIn}
                        onChange={() => handleToggleEvent(eventKey)}
                        aria-label={`${info.title} event toggle`}
                        aria-describedby={descId}
                        aria-checked={isChecked}
                      />
                      <span className="slider round" aria-hidden="true"></span>
                    </label>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Action footer */}
          <div className="settings-footer">
            {onBack && (
              <button
                type="button"
                className="secondary-button cancel-button"
                onClick={onBack}
                data-testid="notification-cancel-button"
              >
                Cancel
              </button>
            )}
            <button
              type="submit"
              className="primary-button save-button"
              disabled={saving}
              data-testid="save-preferences-button"
            >
              <Save size={18} aria-hidden="true" />
              <span>{saving ? 'Saving Preferences...' : 'Save Preferences'}</span>
            </button>
          </div>
        </form>
      </div>
    </main>
  );
}
