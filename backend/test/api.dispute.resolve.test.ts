import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetIdempotencyStoreForTests } from '../src/middleware/idempotency';
import { CONTRIBUTOR, MAINTAINER, OTHER_ACCOUNT, validCreateBody } from './fixtures';

const ARBITER = OTHER_ACCOUNT;
const TX_HASH = 'a'.repeat(64);
const ALT_TX_HASH = 'b'.repeat(64);

let storeFile: string;
const originalEnv = { ...process.env };

beforeEach(() => {
  vi.resetModules();
  __resetIdempotencyStoreForTests();
  storeFile = path.join(os.tmpdir(), `bounty-resolve-dispute-${randomUUID()}.json`);
  fs.writeFileSync(storeFile, '[]', 'utf8');
  process.env.BOUNTY_STORE_PATH = storeFile;
  process.env.NODE_ENV = 'test';
  delete process.env.ARBITER_ADDRESS;
  delete process.env.STELLAR_AUTH_ENFORCED;
});

afterEach(() => {
  process.env = { ...originalEnv };
  try {
    fs.unlinkSync(storeFile);
  } catch {
    /* best-effort */
  }
  try {
    fs.unlinkSync(storeFile.replace(/\.json$/i, '.audit.json'));
  } catch {
    /* best-effort */
  }
});

async function getApp() {
  const { app } = await import('../src/app');
  return app;
}

async function seedDisputedBounty(app: any): Promise<{ id: string; version: number }> {
  const created = await request(app).post('/api/bounties').send(validCreateBody).expect(201);
  const id = created.body.data.id as string;

  await request(app)
    .post(`/api/bounties/${id}/reserve`)
    .send({ contributor: CONTRIBUTOR })
    .expect(200);

  await request(app)
    .post(`/api/bounties/${id}/submit`)
    .send({
      contributor: CONTRIBUTOR,
      submissionUrl: `https://github.com/${validCreateBody.repo}/pull/1`,
    })
    .expect(200);

  const disputed = await request(app)
    .post(`/api/bounties/${id}/dispute`)
    .send({
      contributor: CONTRIBUTOR,
      reason: 'Work completed but not reviewed.',
      action: 'dispute',
      bountyId: id,
      timestamp: Math.floor(Date.now() / 1000),
    })
    .expect(200);

  return { id, version: disputed.body.data.version as number };
}

describe('POST /api/bounties/:id/resolve-dispute — boundary behavior (#1855)', () => {
  it('resolves in favor of contributor and preserves one final decision and payee', async () => {
    const app = await getApp();
    const { id } = await seedDisputedBounty(app);

    const res = await request(app)
      .post(`/api/bounties/${id}/resolve-dispute`)
      .send({ arbiter: ARBITER, release: true, transactionHash: TX_HASH })
      .expect(200);

    expect(res.body.data.status).toBe('released');
    expect(res.body.data.releasedTxHash).toBe(TX_HASH);
    expect(res.body.data.disputeResolution).toMatchObject({
      decision: 'contributor',
      payee: CONTRIBUTOR,
      arbiter: ARBITER,
      transactionHash: TX_HASH,
    });
    expect(res.body.data.disputeResolution.resolvedAt).toBeGreaterThan(0);
  });

  it('resolves in favor of maintainer and preserves one final decision and payee', async () => {
    const app = await getApp();
    const { id } = await seedDisputedBounty(app);

    const res = await request(app)
      .post(`/api/bounties/${id}/resolve-dispute`)
      .send({ arbiter: ARBITER, release: false, transactionHash: ALT_TX_HASH })
      .expect(200);

    expect(res.body.data.status).toBe('refunded');
    expect(res.body.data.refundedTxHash).toBe(ALT_TX_HASH);
    expect(res.body.data.disputeResolution).toMatchObject({
      decision: 'maintainer',
      payee: MAINTAINER,
      arbiter: ARBITER,
      transactionHash: ALT_TX_HASH,
    });
  });

  it('returns 400 for invalid body, unknown fields, unknown query params, or non-disputed bounty', async () => {
    const app = await getApp();
    const { id } = await seedDisputedBounty(app);

    await request(app)
      .post(`/api/bounties/${id}/resolve-dispute`)
      .query({ extra: 'nope' })
      .send({ arbiter: ARBITER, release: true })
      .expect(400);

    await request(app)
      .post(`/api/bounties/${id}/resolve-dispute`)
      .send({ arbiter: ARBITER, release: true, unexpected: 'field' })
      .expect(400);

    await request(app)
      .post(`/api/bounties/${id}/resolve-dispute`)
      .send({ arbiter: 'not-a-stellar-key', release: true })
      .expect(400);

    const openBounty = await request(app).post('/api/bounties').send(validCreateBody).expect(201);
    await request(app)
      .post(`/api/bounties/${openBounty.body.data.id}/resolve-dispute`)
      .send({ arbiter: ARBITER, release: true })
      .expect(400);
  });

  it('returns 403 when ARBITER_ADDRESS is configured and caller does not match', async () => {
    process.env.ARBITER_ADDRESS = ARBITER;
    const app = await getApp();
    const { id } = await seedDisputedBounty(app);

    const res = await request(app)
      .post(`/api/bounties/${id}/resolve-dispute`)
      .send({ arbiter: MAINTAINER, release: false })
      .expect(403);

    expect(res.body.error).toMatch(/configured arbiter/i);
  });

  it('returns 404 when bounty does not exist', async () => {
    const app = await getApp();

    const res = await request(app)
      .post('/api/bounties/BNT-9999/resolve-dispute')
      .send({ arbiter: ARBITER, release: true })
      .expect(404);

    expect(res.body.error).toMatch(/not found/i);
  });
});

describe('POST /api/bounties/:id/resolve-dispute — reliability & conflict recovery (#1856)', () => {
  it('rejects a second conflicting resolution with 409 without duplicating events or audit logs', async () => {
    const app = await getApp();
    const { id } = await seedDisputedBounty(app);

    const first = await request(app)
      .post(`/api/bounties/${id}/resolve-dispute`)
      .send({ arbiter: ARBITER, release: true, transactionHash: TX_HASH })
      .expect(200);

    const second = await request(app)
      .post(`/api/bounties/${id}/resolve-dispute`)
      .send({ arbiter: ARBITER, release: false, transactionHash: ALT_TX_HASH })
      .expect(409);

    expect(second.body.code).toBe('BOUNTY_STATE_CONFLICT');
    expect(second.body.currentStatus).toBe('released');
    expect(second.body.currentVersion).toBe(first.body.data.version);

    const eventsRes = await request(app).get(`/api/bounties/${id}/events`).expect(200);
    const resolutionEvents = eventsRes.body.data.filter(
      (e: { type: string }) => e.type === 'released' || e.type === 'refunded'
    );
    expect(resolutionEvents).toHaveLength(1);
    expect(resolutionEvents[0].type).toBe('released');

    const auditRes = await request(app)
      .get(`/api/bounties/${id}/audit-logs`)
      .query({ limit: 20, offset: 0 })
      .expect(200);
    const resolveAudits = auditRes.body.data.filter(
      (entry: { transition: string }) => entry.transition === 'resolve_dispute'
    );
    expect(resolveAudits).toHaveLength(1);
  });

  it('handles two concurrent conflicting resolution requests safely with one 200 and one 409', async () => {
    const app = await getApp();
    const { id } = await seedDisputedBounty(app);

    const [resA, resB] = await Promise.all([
      request(app)
        .post(`/api/bounties/${id}/resolve-dispute`)
        .send({ arbiter: ARBITER, release: true, transactionHash: TX_HASH }),
      request(app)
        .post(`/api/bounties/${id}/resolve-dispute`)
        .send({ arbiter: ARBITER, release: false, transactionHash: ALT_TX_HASH }),
    ]);

    const statuses = [resA.status, resB.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);

    const stored = await request(app).get(`/api/bounties/${id}`).expect(200);
    expect(['released', 'refunded']).toContain(stored.body.data.status);
    expect(stored.body.data.disputeResolution).toBeDefined();

    const eventsRes = await request(app).get(`/api/bounties/${id}/events`).expect(200);
    const resolutionEvents = eventsRes.body.data.filter(
      (e: { type: string }) => e.type === 'released' || e.type === 'refunded'
    );
    expect(resolutionEvents).toHaveLength(1);
  });

  it('rejects stale expectedVersion with 409 BOUNTY_VERSION_CONFLICT', async () => {
    const app = await getApp();
    const { id, version } = await seedDisputedBounty(app);

    const res = await request(app)
      .post(`/api/bounties/${id}/resolve-dispute`)
      .send({ arbiter: ARBITER, release: true, expectedVersion: version + 5 })
      .expect(409);

    expect(res.body.code).toBe('BOUNTY_VERSION_CONFLICT');
    expect(res.body.currentVersion).toBe(version);
    expect(res.body.currentStatus).toBe('disputed');
  });

  it('replays the original 200 response on retry with the same Idempotency-Key without duplicating effects', async () => {
    const app = await getApp();
    const { id } = await seedDisputedBounty(app);
    const key = `resolve-${randomUUID()}`;

    const first = await request(app)
      .post(`/api/bounties/${id}/resolve-dispute`)
      .set('Idempotency-Key', key)
      .send({ arbiter: ARBITER, release: true, transactionHash: TX_HASH })
      .expect(200);

    const second = await request(app)
      .post(`/api/bounties/${id}/resolve-dispute`)
      .set('Idempotency-Key', key)
      .send({ arbiter: ARBITER, release: true, transactionHash: TX_HASH })
      .expect(200);

    expect(second.body).toEqual(first.body);

    const eventsRes = await request(app).get(`/api/bounties/${id}/events`).expect(200);
    const resolutionEvents = eventsRes.body.data.filter(
      (e: { type: string }) => e.type === 'released' || e.type === 'refunded'
    );
    expect(resolutionEvents).toHaveLength(1);
  });
});
