import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../src/app';
import { logger } from '../src/logger';
import * as notificationService from '../src/services/notificationService';
import { NOTIFICATION_PREFERENCE_LOG_EVENTS } from '../src/services/notificationPreferenceTrace';
import { redactReference } from '../src/services/stateUpdateTrace';

/**
 * Focused observability tests for the Notification preference API (SBB-2026-399).
 * Verifies actionable logs carry the redacted request reference, stored address,
 * and channel choice without exposing signatures, emails, or webhook secrets.
 */
describe('notification preference observability (#1868 / SBB-2026-399)', () => {
  const fetchMock = vi.fn<typeof fetch>();
  let journalPath: string;
  let infoSpy: ReturnType<typeof vi.spyOn>;
  let warnSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    journalPath = path.join(os.tmpdir(), `notification-preference-obs-${randomUUID()}.json`);
    process.env.NOTIFICATION_DELIVERY_STORE_PATH = journalPath;
    process.env.NOTIFICATION_CHANNEL = 'EMAIL';
    process.env.SENDGRID_API_KEY = 'SG.test-key';
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    notificationService.clearNotificationOptIns();
    notificationService.clearNotificationDeliveryJournal();
    infoSpy = vi.spyOn(logger, 'info').mockImplementation(() => undefined as never);
    warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined as never);
    errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => undefined as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    delete process.env.NOTIFICATION_DELIVERY_STORE_PATH;
    delete process.env.NOTIFICATION_CHANNEL;
    delete process.env.SENDGRID_API_KEY;
    notificationService.clearNotificationOptIns();
    notificationService.clearNotificationDeliveryJournal();
    try {
      if (fs.existsSync(journalPath)) fs.unlinkSync(journalPath);
    } catch {
      /* best effort */
    }
  });

  function callsFor(spy: ReturnType<typeof vi.spyOn>, message: string) {
    return spy.mock.calls
      .filter(([, msg]) => msg === message)
      .map(([fields]) => fields as Record<string, unknown>);
  }

  it('logs a successful update with a redacted request reference, address, and channels only', async () => {
    const address = 'GTESTOBSERVED';
    const response = await request(app)
      .put(`/api/notification-preferences/${address}`)
      .set('x-request-id', 'obs-request-success-1')
      .set('x-stellar-signature', 'super-secret-signature-value')
      .send({
        address,
        optIn: true,
        email: 'private-contact@example.test',
        webhookUrl: 'https://hooks.example.test/notify?token=secret-webhook-token',
        channels: { email: true, webhook: false, push: true },
      })
      .expect(200);
    expect(response.body.data.address).toBe(address);

    const [fields] = callsFor(infoSpy, NOTIFICATION_PREFERENCE_LOG_EVENTS.updated);
    expect(fields).toMatchObject({
      requestRef: redactReference('obs-request-success-1'),
      operation: 'update_preferences',
      address,
      optedIn: true,
      channels: 'email,push',
      emailChannelConfigured: true,
      webhookChannelConfigured: true,
      queuedDeliveryCount: 0,
    });
    expect(fields?.requestRef).toMatch(/^sha256:[0-9a-f]{16}$/);

    const serialized = JSON.stringify(fields);
    expect(serialized).not.toContain('super-secret-signature-value');
    expect(serialized).not.toContain('private-contact@example.test');
    expect(serialized).not.toContain('secret-webhook-token');
    expect(serialized).not.toContain('obs-request-success-1');
  });

  it('logs a rejected update with the redacted request reference and reason', async () => {
    const address = 'GTESTOBSREJECT';
    await request(app)
      .put(`/api/notification-preferences/${address}`)
      .set('x-request-id', 'obs-request-reject-1')
      .send({ address, optIn: true, email: 'secret-invalid-email' })
      .expect(400);

    const [fields] = callsFor(warnSpy, NOTIFICATION_PREFERENCE_LOG_EVENTS.rejected);
    expect(fields).toMatchObject({
      requestRef: redactReference('obs-request-reject-1'),
      statusCode: 400,
      reason: 'invalid_body',
      address,
    });
    const serialized = JSON.stringify(fields);
    expect(serialized).not.toContain('secret-invalid-email');
    expect(serialized).not.toContain('obs-request-reject-1');
  });

  it('logs a preference change while a delivery is queued and the later skipped delivery', async () => {
    const address = 'GTESTOBSQUEUED';
    const queued = { role: 'contributor', address };
    notificationService.setNotificationOptIn(address, true, {
      email: 'queued@example.test',
    });
    fetchMock.mockResolvedValueOnce(new Response('rate limited', { status: 429 }));
    const deliveryRef = 'obs-queued-delivery-ref-raw';
    await notificationService.sendNotification(
      [queued],
      'bounty_created',
      { bountyId: 'BNT-1' },
      { deliveryRef }
    );
    expect(notificationService.getPendingNotificationDeliveries()).toHaveLength(1);

    await request(app)
      .put(`/api/notification-preferences/${address}`)
      .set('x-request-id', 'obs-request-queued-1')
      .send({ address, optIn: false })
      .expect(200);

    const [updated] = callsFor(infoSpy, NOTIFICATION_PREFERENCE_LOG_EVENTS.updated);
    expect(updated).toMatchObject({
      requestRef: redactReference('obs-request-queued-1'),
      address,
      optedIn: false,
      queuedDeliveryCount: 1,
    });

    const [queuedLog] = callsFor(
      infoSpy,
      NOTIFICATION_PREFERENCE_LOG_EVENTS.changedWithQueuedDelivery
    );
    expect(queuedLog).toMatchObject({
      requestRef: redactReference('obs-request-queued-1'),
      address,
      optedIn: false,
      channels: 'email,push',
      queuedDeliveryRefs: [redactReference(deliveryRef)],
    });
    expect(JSON.stringify(queuedLog)).not.toContain(deliveryRef);
    expect(JSON.stringify(queuedLog)).not.toContain('queued@example.test');

    fetchMock.mockClear();
    await notificationService.resumePendingNotificationDeliveries();
    expect(fetchMock).not.toHaveBeenCalled();
    const [skipped] = callsFor(
      infoSpy,
      NOTIFICATION_PREFERENCE_LOG_EVENTS.deliverySkippedPreferenceChanged
    );
    expect(skipped).toMatchObject({
      deliveryRef: redactReference(deliveryRef),
      event: 'bounty_created',
      address,
      channel: 'EMAIL',
      reason: 'opted_out',
    });
    expect(JSON.stringify(skipped)).not.toContain(deliveryRef);
    expect(errorSpy).not.toHaveBeenCalledWith(
      expect.objectContaining({ outcomeUnknown: true }),
      expect.anything()
    );
  });
});
