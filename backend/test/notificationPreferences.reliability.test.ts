import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as notificationService from '../src/services/notificationService';
import { logger } from '../src/logger';
import { NOTIFICATION_PREFERENCE_LOG_EVENTS } from '../src/services/notificationPreferenceTrace';

/**
 * Focused retry-safety tests for the Notification preference API (SBB-2026-397).
 * Provider calls are stubbed; no live funds or network calls are used.
 */
describe('notification preference delivery recovery (#1866 / SBB-2026-397)', () => {
  const fetchMock = vi.fn<typeof fetch>();
  const recipient = { role: 'contributor', address: 'GTESTRELIABLE' };
  const payload = { bountyId: 'BNT-1', title: 'Retry safely', amount: 10, tokenSymbol: 'XLM' };
  let journalPath: string;

  beforeEach(() => {
    journalPath = path.join(os.tmpdir(), `notification-preference-retry-${randomUUID()}.json`);
    process.env.NOTIFICATION_DELIVERY_STORE_PATH = journalPath;
    process.env.NOTIFICATION_CHANNEL = 'EMAIL';
    process.env.SENDGRID_API_KEY = 'SG.test-key';
    process.env.NOTIFICATION_MAX_DELIVERY_ATTEMPTS = '2';
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    notificationService.clearNotificationOptIns();
    notificationService.clearNotificationDeliveryJournal();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.NOTIFICATION_DELIVERY_STORE_PATH;
    delete process.env.NOTIFICATION_CHANNEL;
    delete process.env.SENDGRID_API_KEY;
    delete process.env.NOTIFICATION_MAX_DELIVERY_ATTEMPTS;
    notificationService.clearNotificationOptIns();
    notificationService.clearNotificationDeliveryJournal();
    try {
      if (fs.existsSync(journalPath)) fs.unlinkSync(journalPath);
    } catch {
      /* best effort */
    }
  });

  it('bounds retries and marks an unknown outcome without sending duplicates', async () => {
    notificationService.setNotificationOptIn(recipient.address, true, {
      email: 'reliable@example.test',
    });
    const errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    fetchMock.mockImplementation(async () => new Response('rate limited', { status: 429 }));
    const deliveryRef = 'preference-bounded-retry-1';

    const first = await notificationService.sendNotification([recipient], 'bounty_created', payload, {
      deliveryRef,
    });
    expect(first.outcomes[0]).toMatchObject({ status: 'failed' });
    expect(notificationService.getPendingNotificationDeliveries()).toHaveLength(1);
    expect(notificationService.getNotificationDelivery(deliveryRef)).toMatchObject({
      status: 'pending',
      attempts: 1,
    });

    const summary = await notificationService.resumePendingNotificationDeliveries();
    expect(summary).toEqual({ resumed: 1, completed: 0, failed: 1, remaining: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(notificationService.getNotificationDelivery(deliveryRef)).toMatchObject({
      status: 'failed',
      attempts: 2,
      outcomeUnknown: true,
    });
    expect(notificationService.getPendingNotificationDeliveries()).toEqual([]);
    expect(
      errorSpy.mock.calls.some(
        ([, message]) => message === NOTIFICATION_PREFERENCE_LOG_EVENTS.deliveryOutcomeUnknown,
      ),
    ).toBe(true);

    fetchMock.mockClear();
    const secondSummary = await notificationService.resumePendingNotificationDeliveries();
    expect(secondSummary).toEqual({ resumed: 0, completed: 0, failed: 0, remaining: 0 });
    expect(fetchMock).not.toHaveBeenCalled();

    const replay = await notificationService.sendNotification([recipient], 'bounty_created', payload, {
      deliveryRef,
    });
    expect(replay.outcomes).toEqual(first.outcomes);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('respects a preference change while a delivery is queued and never replays it after opt-in', async () => {
    notificationService.setNotificationOptIn(recipient.address, true, {
      email: 'reliable@example.test',
    });
    fetchMock.mockImplementationOnce(async () => new Response('rate limited', { status: 429 }));
    const deliveryRef = 'preference-queued-change-1';

    await notificationService.sendNotification([recipient], 'bounty_created', payload, { deliveryRef });
    expect(notificationService.getPendingNotificationDeliveries()).toHaveLength(1);
    expect(notificationService.getQueuedNotificationDeliveryRefs(recipient.address)).toEqual([
      deliveryRef,
    ]);

    notificationService.setNotificationOptIn(recipient.address, false);

    fetchMock.mockClear();
    const summary = await notificationService.resumePendingNotificationDeliveries();
    expect(summary).toEqual({ resumed: 1, completed: 1, failed: 0, remaining: 0 });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(notificationService.getNotificationDelivery(deliveryRef)).toMatchObject({
      status: 'completed',
      outcomes: [
        { address: recipient.address, channel: 'EMAIL', status: 'skipped', reason: 'opted_out' },
      ],
    });

    notificationService.setNotificationOptIn(recipient.address, true, {
      email: 'reliable@example.test',
    });
    const replay = await notificationService.sendNotification([recipient], 'bounty_created', payload, {
      deliveryRef,
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(replay.outcomes).toEqual([
      { address: recipient.address, channel: 'EMAIL', status: 'skipped', reason: 'opted_out' },
    ]);
  });

  it('falls back to the bounded default for an invalid max-attempts value', () => {
    for (const invalid of ['0', '-1', 'abc', '101', '1.5', '']) {
      process.env.NOTIFICATION_MAX_DELIVERY_ATTEMPTS = invalid;
      expect(notificationService.getMaxDeliveryAttempts()).toBe(5);
    }
    process.env.NOTIFICATION_MAX_DELIVERY_ATTEMPTS = '3';
    expect(notificationService.getMaxDeliveryAttempts()).toBe(3);
  });
});
