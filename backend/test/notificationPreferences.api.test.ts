import { randomUUID } from 'node:crypto';
import * as os from 'node:os';
import * as path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../src/app';
import * as notificationService from '../src/services/notificationService';

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  process.env.NOTIFICATION_CHANNEL = 'EMAIL';
  process.env.SENDGRID_API_KEY = 'SG.test-key';
  process.env.NOTIFICATION_DELIVERY_STORE_PATH = path.join(
    os.tmpdir(),
    `notification-preferences-${randomUUID()}.json`
  );
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  notificationService.clearNotificationOptIns();
  notificationService.clearNotificationDeliveryJournal();
});

afterEach(() => {
  notificationService.clearNotificationOptIns();
  notificationService.clearNotificationDeliveryJournal();
  vi.unstubAllGlobals();
  delete process.env.NOTIFICATION_CHANNEL;
  delete process.env.SENDGRID_API_KEY;
  delete process.env.NOTIFICATION_DELIVERY_STORE_PATH;
});

describe('notification preference routes', () => {
  it('updates the same address twice and returns its latest stored channel preference', async () => {
    const address = 'GTESTCONTRIBUTOR';
    const email = 'contributor@example.test';

    const optedIn = await request(app)
      .post('/api/notifications/opt-in')
      .send({ address, optIn: true, email })
      .expect(200);
    expect(optedIn.body.data).toMatchObject({ address, optIn: true, email });
    expect(typeof optedIn.body.data.updatedAt).toBe('number');

    const optedOut = await request(app)
      .post('/api/notifications/opt-in')
      .send({ address, optIn: false, email })
      .expect(200);
    expect(optedOut.body.data).toMatchObject({ address, optIn: false, email });
    expect(typeof optedOut.body.data.updatedAt).toBe('number');

    const preference = await request(app)
      .get(`/api/notification-preferences/${address}`)
      .expect(200);
    expect(Object.keys(preference.body)).toEqual(['data']);
    expect(preference.body.data).toMatchObject({
      address,
      optedIn: false,
      channels: { email: true, webhook: false, push: true },
      preference: { address, optIn: false, email },
    });
    expect(preference.body.data.supportedTransitions).toEqual(
      notificationService.NOTIFICATION_LIFECYCLE_TRANSITIONS
    );
    expect(
      Object.values(preference.body.data.events).every((enabled: unknown) => enabled === false)
    ).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('skips a queued recipient who opts out through the API and does not replay a completed delivery', async () => {
    const first = { address: 'GTESTFIRST', role: 'maintainer' };
    const queued = { address: 'GTESTQUEUED', role: 'contributor' };
    const firstEmail = 'maintainer@example.test';
    const queuedEmail = 'contributor@example.test';

    for (const [recipient, email] of [
      [first, firstEmail],
      [queued, queuedEmail],
    ] as const) {
      await request(app)
        .post('/api/notifications/opt-in')
        .send({ address: recipient.address, optIn: true, email })
        .expect(200);
    }

    let preferenceResponseStatus: number | undefined;
    let preferenceResponseData: unknown;
    fetchMock.mockImplementationOnce(async (_input, init) => {
      const preferenceResponse = await request(app)
        .post('/api/notifications/opt-in')
        .send({ address: queued.address, optIn: false, email: queuedEmail });
      preferenceResponseStatus = preferenceResponse.status;
      preferenceResponseData = preferenceResponse.body.data;
      return new Response(null, { status: 202 });
    });

    const deliveryRef = 'notification-preference-race-1';
    const send = () =>
      notificationService.sendNotification(
        [first, queued],
        'bounty_created',
        { bountyId: 'BNT-1' },
        { deliveryRef }
      );

    const result = await send();
    expect(preferenceResponseStatus).toBe(200);
    expect(preferenceResponseData).toMatchObject({
      address: queued.address,
      optIn: false,
      email: queuedEmail,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body)).personalizations[0].to).toEqual([
      { email: firstEmail },
    ]);
    expect(result.outcomes).toEqual([
      { address: first.address, channel: 'EMAIL', status: 'sent' },
      {
        address: queued.address,
        channel: 'EMAIL',
        status: 'skipped',
        reason: 'opted_out',
      },
    ]);

    const queuedPreference = await request(app)
      .get(`/api/notification-preferences/${queued.address}`)
      .expect(200);
    expect(queuedPreference.body.data).toMatchObject({
      address: queued.address,
      optedIn: false,
      channels: { email: true, webhook: false, push: true },
      preference: { address: queued.address, optIn: false, email: queuedEmail },
    });

    await expect(send()).resolves.toEqual(result);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('preserves stored channel choice and address when the same address toggles opt-in twice', async () => {
    const address = 'GTESTTOGGLE';
    const email = 'toggle@example.test';

    const first = await request(app)
      .put(`/api/notification-preferences/${address}`)
      .send({
        address,
        optIn: true,
        email,
        channels: { email: true, webhook: false, push: true },
        events: { bounty_created: true },
      })
      .expect(200);
    expect(first.body.data).toMatchObject({
      address,
      optedIn: true,
      channels: { email: true, webhook: false, push: true },
      events: { bounty_created: true },
      preference: { address, optIn: true, email },
    });

    const second = await request(app)
      .put(`/api/notification-preferences/${address}`)
      .send({ address, optedIn: false })
      .expect(200);
    expect(second.body.data).toMatchObject({
      address,
      optedIn: false,
      channels: { email: true, webhook: false, push: true },
      preference: { address, optIn: false, email },
    });

    const stored = await request(app)
      .get(`/api/notification-preferences/${address}`)
      .expect(200);
    expect(stored.body.data).toMatchObject({
      address,
      optedIn: false,
      channels: { email: true, webhook: false, push: true },
      preference: { address, optIn: false, email },
    });
  });

  it('returns documented 400 errors for invalid preference requests', async () => {
    const address = 'GTESTINVALID';

    const missingAddress = await request(app)
      .post('/api/notifications/opt-in')
      .send({ optIn: true })
      .expect(400);
    expect(missingAddress.body.error).toBe('address is required.');

    const nonBooleanOptIn = await request(app)
      .post('/api/notifications/opt-in')
      .send({ address, optIn: 'true' })
      .expect(400);
    expect(nonBooleanOptIn.body.error).toBe('optIn must be a boolean.');

    const invalidEmail = await request(app)
      .put(`/api/notification-preferences/${address}`)
      .send({ address, optIn: true, email: 'not-an-email' })
      .expect(400);
    expect(invalidEmail.body.error).toContain('email');

    const invalidWebhook = await request(app)
      .put(`/api/notification-preferences/${address}`)
      .send({ address, optIn: true, webhookUrl: 'http://hooks.example.test' })
      .expect(400);
    expect(invalidWebhook.body.error).toContain('https');

    const mismatchedAddress = await request(app)
      .put(`/api/notification-preferences/${address}`)
      .send({ address: 'GTESTOTHER', optIn: true })
      .expect(400);
    expect(mismatchedAddress.body.error).toMatch(/match the request path/i);

    const conflictingOptIn = await request(app)
      .put(`/api/notification-preferences/${address}`)
      .send({ address, optIn: true, optedIn: false })
      .expect(400);
    expect(conflictingOptIn.body.error).toMatch(/must match/i);

    const injectedBountyFields = await request(app)
      .put(`/api/notification-preferences/${address}`)
      .send({ address, optIn: true, status: 'released', amount: 1000 })
      .expect(400);
    expect(injectedBountyFields.body.error).toContain('Unrecognized');

    const missingCollectionAddress = await request(app)
      .put('/api/notification-preferences')
      .send({ optIn: true })
      .expect(400);
    expect(missingCollectionAddress.body.error).toBe('address is required.');

    const invalidPathAddress = await request(app)
      .get('/api/notification-preferences/%20%20')
      .expect(400);
    expect(invalidPathAddress.body.error).toBe('address is required.');

    const stored = await request(app)
      .get(`/api/notification-preferences/${address}`)
      .expect(200);
    expect(stored.body.data.preference).toBeNull();
  });

  it('keeps unrelated addresses isolated when one address toggles twice', async () => {
    const address = 'GTESTISOLATED';
    const other = 'GTESTOTHERUSER';

    await request(app)
      .put(`/api/notification-preferences/${address}`)
      .send({ address, optIn: true, email: 'isolated@example.test' })
      .expect(200);
    await request(app)
      .put(`/api/notification-preferences/${address}`)
      .send({ address, optIn: false })
      .expect(200);

    const untouched = await request(app)
      .get(`/api/notification-preferences/${other}`)
      .expect(200);
    expect(untouched.body.data.preference).toBeNull();
  });
});
