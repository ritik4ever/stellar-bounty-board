import { Keypair } from '@stellar/stellar-sdk';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../src/app';
import { listBounties } from '../src/services/bountyStore';
import * as notificationService from '../src/services/notificationService';

/**
 * Focused authority tests for the Notification preference API (SBB-2026-398).
 * No live network or funds are used.
 */
describe('notification preference authority (#1867 / SBB-2026-398)', () => {
  const owner = Keypair.random();
  const attacker = Keypair.random();
  const address = owner.publicKey();

  beforeEach(() => {
    process.env.STELLAR_AUTH_ENFORCED = 'true';
    notificationService.clearNotificationOptIns();
    notificationService.clearNotificationDeliveryJournal();
  });

  afterEach(() => {
    delete process.env.STELLAR_AUTH_ENFORCED;
    notificationService.clearNotificationOptIns();
    notificationService.clearNotificationDeliveryJournal();
    vi.restoreAllMocks();
  });

  function signedHeaders(keypair: Keypair, body: unknown) {
    const payload = Buffer.from(JSON.stringify(body), 'utf8');
    const signature = keypair.sign(payload).toString('base64');
    return {
      'x-stellar-public-key': keypair.publicKey(),
      'x-stellar-signature': signature,
    };
  }

  it('rejects unsigned preference mutations with 401', async () => {
    await request(app)
      .post('/api/notifications/opt-in')
      .send({ address, optIn: true, email: 'owner@example.test' })
      .expect(401);
    await request(app)
      .put(`/api/notification-preferences/${address}`)
      .send({ address, optIn: true })
      .expect(401);
    await request(app)
      .put('/api/notification-preferences')
      .send({ address, optIn: true })
      .expect(401);
    expect(notificationService.getNotificationOptIn(address)).toBeNull();
  });

  it('rejects a signer that does not match the preference address with 403', async () => {
    const body = { address, optIn: true, email: 'owner@example.test' };
    const response = await request(app)
      .put(`/api/notification-preferences/${address}`)
      .set(signedHeaders(attacker, body))
      .send(body)
      .expect(403);

    expect(response.body.error).toMatch(/does not match the preference address/i);
    expect(notificationService.getNotificationOptIn(address)).toBeNull();
  });

  it('rejects a matching signer with an invalid or tampered signature with 401', async () => {
    const body = { address, optIn: true, email: 'owner@example.test' };
    const validHeaders = signedHeaders(owner, body);

    const tampered = await request(app)
      .put(`/api/notification-preferences/${address}`)
      .set(validHeaders)
      .send({ ...body, optIn: false })
      .expect(401);
    expect(tampered.body.error).toMatch(/Invalid Stellar signature/i);

    const badSignature = await request(app)
      .put(`/api/notification-preferences/${address}`)
      .set({
        'x-stellar-public-key': address,
        'x-stellar-signature': Buffer.from('not-a-signature').toString('base64'),
      })
      .send(body)
      .expect(401);
    expect(badSignature.body.error).toMatch(/Invalid Stellar signature/i);

    expect(notificationService.getNotificationOptIn(address)).toBeNull();
  });

  it('accepts a signed caller toggling the same address twice', async () => {
    const firstBody = { address, optIn: true, email: 'owner@example.test' };
    const first = await request(app)
      .post('/api/notifications/opt-in')
      .set(signedHeaders(owner, firstBody))
      .send(firstBody)
      .expect(200);
    expect(first.body.data).toMatchObject({ address, optIn: true, email: 'owner@example.test' });

    const secondBody = { address, optIn: false };
    const second = await request(app)
      .put(`/api/notification-preferences/${address}`)
      .set(signedHeaders(owner, secondBody))
      .send(secondBody)
      .expect(200);
    expect(second.body.data).toMatchObject({
      address,
      optedIn: false,
      preference: { address, optIn: false, email: 'owner@example.test' },
    });
  });

  it('accepts a signed PUT to the collection route only for the signer address', async () => {
    const body = { address, optIn: true, email: 'owner@example.test' };
    await request(app)
      .put('/api/notification-preferences')
      .set(signedHeaders(owner, body))
      .send(body)
      .expect(200);

    const attackedBody = {
      address: attacker.publicKey(),
      optIn: true,
      email: 'attacker@example.test',
    };
    await request(app)
      .put('/api/notification-preferences')
      .set(signedHeaders(owner, attackedBody))
      .send(attackedBody)
      .expect(403);

    expect(notificationService.getNotificationOptIn(attacker.publicKey())).toBeNull();
  });

  it('rejects bounty or payout fields even when the caller is correctly signed', async () => {
    const before = JSON.stringify(listBounties());
    const body = {
      address,
      optIn: true,
      status: 'released',
      amount: 10_000,
      contributor: attacker.publicKey(),
    };

    const response = await request(app)
      .put(`/api/notification-preferences/${address}`)
      .set(signedHeaders(owner, body))
      .send(body)
      .expect(400);

    expect(response.body.error).toContain('Unrecognized');
    expect(notificationService.getNotificationOptIn(address)).toBeNull();
    expect(JSON.stringify(listBounties())).toBe(before);
  });
});
