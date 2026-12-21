import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Keypair } from '@stellar/stellar-sdk';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BountyRecord } from '../src/services/bountyStore';
import { CONTRIBUTOR, MAINTAINER } from './fixtures';

/**
 * SBB-2026-388 — authority for dispute resolution.
 *
 * These tests use generated in-memory keypairs and a temporary JSON store only.
 * No contract is called and no live funds are involved: the observable result
 * of a ruling is the bounty status and its recorded payout transaction hash.
 */

const bountyId = 'BNT-3881';
const txHash = 'a'.repeat(64);

const arbiterKeypair = Keypair.random();
const outsiderKeypair = Keypair.random();
const ARBITER = arbiterKeypair.publicKey();

let tempDir: string;
let storeFile: string;
let previousArbiter: string | undefined;
let previousMutationMax: string | undefined;

function disputedBounty(): BountyRecord {
  const now = Math.floor(Date.now() / 1000);
  return {
    id: bountyId,
    repo: 'owner/repo-name',
    issueNumber: 99,
    title: 'Dispute resolution authority test bounty',
    summary: 'A disputed bounty used to verify that only the arbiter can rule.',
    maintainer: MAINTAINER,
    contributor: CONTRIBUTOR,
    tokenSymbol: 'XLM',
    tokenAddress: 'CAS3J7YBBURBV347V3UAEAOAT2IZU7QHWG7YWCOOOFLBEBGKND655DHA',
    amount: 10,
    labels: [],
    status: 'disputed',
    createdAt: now - 120,
    deadlineAt: now - 60,
    reservedAt: now - 100,
    submittedAt: now - 90,
    submissionUrl: 'https://github.com/owner/repo-name/pull/99',
    disputedAt: now - 30,
    disputeReason: 'Maintainer did not review in time.',
    version: 4,
    events: [
      { type: 'created', timestamp: now - 120, actor: MAINTAINER },
      { type: 'reserved', timestamp: now - 100, actor: CONTRIBUTOR },
      { type: 'submitted', timestamp: now - 90, actor: CONTRIBUTOR },
      { type: 'disputed', timestamp: now - 30, actor: CONTRIBUTOR },
    ],
  };
}

beforeEach(() => {
  previousArbiter = process.env.ARBITER_ADDRESS;
  previousMutationMax = process.env.RATE_LIMIT_MUTATION_MAX;
  // mkdtemp creates a private, unpredictable directory so the store file cannot
  // be pre-created or symlinked by another local user.
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bounty-resolve-authority-'));
  storeFile = path.join(tempDir, 'bounties.json');
  fs.writeFileSync(storeFile, JSON.stringify([disputedBounty()]), 'utf8');
  process.env.BOUNTY_STORE_PATH = storeFile;
  process.env.NODE_ENV = 'test';
  process.env.ARBITER_ADDRESS = ARBITER;
  process.env.RATE_LIMIT_MUTATION_MAX = '100';
  vi.resetModules();
});

afterEach(() => {
  if (previousArbiter === undefined) delete process.env.ARBITER_ADDRESS;
  else process.env.ARBITER_ADDRESS = previousArbiter;
  if (previousMutationMax === undefined) delete process.env.RATE_LIMIT_MUTATION_MAX;
  else process.env.RATE_LIMIT_MUTATION_MAX = previousMutationMax;
  delete process.env.BOUNTY_STORE_PATH;
  delete process.env.NODE_ENV;
  vi.resetModules();
  try {
    fs.rmSync(tempDir, { recursive: true, force: true });
  } catch {
    /* best-effort */
  }
});

async function getApp() {
  const { app } = await import('../src/app');
  return app;
}

function signPayload(keypair: Keypair, payload: unknown): string {
  return keypair.sign(Buffer.from(JSON.stringify(payload), 'utf8')).toString('base64');
}

function resolutionBody(release: boolean, overrides: Record<string, unknown> = {}) {
  return {
    action: 'resolve_dispute',
    bountyId,
    repo: 'owner/repo-name',
    issueNumber: 99,
    arbiter: ARBITER,
    release,
    timestamp: Math.floor(Date.now() / 1000),
    transactionHash: txHash,
    ...overrides,
  };
}

function readStored(): BountyRecord {
  const [record] = JSON.parse(fs.readFileSync(storeFile, 'utf8')) as BountyRecord[];
  return record;
}

function expectUnchanged() {
  const stored = readStored();
  expect(stored.status).toBe('disputed');
  expect(stored.releasedAt).toBeUndefined();
  expect(stored.releasedTxHash).toBeUndefined();
  expect(stored.refundedAt).toBeUndefined();
  expect(stored.refundedTxHash).toBeUndefined();
  expect(stored.version).toBe(4);
}

describe('POST /api/bounties/:id/resolve-dispute — arbiter authority (SBB-2026-388)', () => {
  it('rejects an unsigned ruling without changing the bounty', async () => {
    const app = await getApp();

    const res = await request(app)
      .post(`/api/bounties/${bountyId}/resolve-dispute`)
      .send(resolutionBody(true))
      .expect(401);

    expect(res.body.error).toMatch(/x-stellar-signature/i);
    expectUnchanged();
  });

  it('rejects a signed ruling from a wallet other than the configured arbiter', async () => {
    const app = await getApp();
    const body = resolutionBody(true);
    const signature = signPayload(outsiderKeypair, body);

    const res = await request(app)
      .post(`/api/bounties/${bountyId}/resolve-dispute`)
      .set('X-Stellar-Public-Key', outsiderKeypair.publicKey())
      .set('X-Stellar-Signature', signature)
      .send(body)
      .expect(401);

    expect(res.body.error).toMatch(/unauthorized/i);
    expectUnchanged();
  });

  it('rejects a contributor or maintainer trying to act as the arbiter', async () => {
    const app = await getApp();
    // Signed by the arbiter, but the body names the contributor as decision maker.
    const body = resolutionBody(true, { arbiter: CONTRIBUTOR });
    const signature = signPayload(arbiterKeypair, body);

    const res = await request(app)
      .post(`/api/bounties/${bountyId}/resolve-dispute`)
      .set('X-Stellar-Public-Key', ARBITER)
      .set('X-Stellar-Signature', signature)
      .send(body)
      .expect(401);

    expect(res.body.error).toMatch(/arbiter.*signer/i);
    expectUnchanged();
  });

  it('rejects a ruling whose repository identity does not match the bounty', async () => {
    const app = await getApp();
    const body = resolutionBody(true, { repo: 'attacker/repo', issueNumber: 1 });
    const signature = signPayload(arbiterKeypair, body);

    const res = await request(app)
      .post(`/api/bounties/${bountyId}/resolve-dispute`)
      .set('X-Stellar-Public-Key', ARBITER)
      .set('X-Stellar-Signature', signature)
      .send(body)
      .expect(403);

    expect(res.body.error).toMatch(/repository identity/i);
    expectUnchanged();
  });

  it('rejects a ruling whose payout decision was changed after signing', async () => {
    const app = await getApp();
    const signed = resolutionBody(true);
    const signature = signPayload(arbiterKeypair, signed);
    const tampered = { ...signed, release: false };

    const res = await request(app)
      .post(`/api/bounties/${bountyId}/resolve-dispute`)
      .set('X-Stellar-Public-Key', ARBITER)
      .set('X-Stellar-Signature', signature)
      .send(tampered)
      .expect(401);

    expect(res.body.error).toMatch(/invalid stellar signature/i);
    expectUnchanged();
  });

  it('rejects a stale ruling', async () => {
    const app = await getApp();
    const body = resolutionBody(true, { timestamp: Math.floor(Date.now() / 1000) - 120 });
    const signature = signPayload(arbiterKeypair, body);

    const res = await request(app)
      .post(`/api/bounties/${bountyId}/resolve-dispute`)
      .set('X-Stellar-Public-Key', ARBITER)
      .set('X-Stellar-Signature', signature)
      .send(body)
      .expect(401);

    expect(res.body.error).toMatch(/timestamp.*expired/i);
    expectUnchanged();
  });

  it('fails closed when no arbiter address is configured', async () => {
    delete process.env.ARBITER_ADDRESS;
    const app = await getApp();
    const body = resolutionBody(true);
    const signature = signPayload(arbiterKeypair, body);

    const res = await request(app)
      .post(`/api/bounties/${bountyId}/resolve-dispute`)
      .set('X-Stellar-Public-Key', ARBITER)
      .set('X-Stellar-Signature', signature)
      .send(body)
      .expect(500);

    expect(res.body.error).toMatch(/arbiter.*configuration/i);
    expectUnchanged();
  });

  it('lets the configured arbiter release the bounty to its stored contributor', async () => {
    const app = await getApp();
    const body = resolutionBody(true);
    const signature = signPayload(arbiterKeypair, body);

    const res = await request(app)
      .post(`/api/bounties/${bountyId}/resolve-dispute`)
      .set('X-Stellar-Public-Key', ARBITER)
      .set('X-Stellar-Signature', signature)
      .send(body)
      .expect(200);

    expect(res.body.data).toMatchObject({
      id: bountyId,
      status: 'released',
      contributor: CONTRIBUTOR,
      releasedTxHash: txHash,
    });

    const stored = readStored();
    expect(stored.status).toBe('released');
    expect(stored.contributor).toBe(CONTRIBUTOR);
    expect(stored.version).toBe(5);
    expect(stored.events.at(-1)).toMatchObject({
      type: 'released',
      actor: ARBITER,
      details: { resolution: 'released' },
    });
  });

  it('lets the configured arbiter refund the maintainer', async () => {
    const app = await getApp();
    const body = resolutionBody(false);
    const signature = signPayload(arbiterKeypair, body);

    const res = await request(app)
      .post(`/api/bounties/${bountyId}/resolve-dispute`)
      .set('X-Stellar-Public-Key', ARBITER)
      .set('X-Stellar-Signature', signature)
      .send(body)
      .expect(200);

    expect(res.body.data.status).toBe('refunded');
    expect(res.body.data.refundedTxHash).toBe(txHash);
    expect(readStored().status).toBe('refunded');
  });

  it('does not let a conflicting second ruling overwrite the first', async () => {
    const app = await getApp();
    const first = resolutionBody(true);
    const firstSignature = signPayload(arbiterKeypair, first);

    await request(app)
      .post(`/api/bounties/${bountyId}/resolve-dispute`)
      .set('X-Stellar-Public-Key', ARBITER)
      .set('X-Stellar-Signature', firstSignature)
      .send(first)
      .expect(200);

    const conflicting = resolutionBody(false);
    const conflictingSignature = signPayload(arbiterKeypair, conflicting);
    const second = await request(app)
      .post(`/api/bounties/${bountyId}/resolve-dispute`)
      .set('X-Stellar-Public-Key', ARBITER)
      .set('X-Stellar-Signature', conflictingSignature)
      .send(conflicting)
      .expect(400);

    expect(second.body.error).toMatch(/Only disputed bounties can be resolved/i);

    const stored = readStored();
    expect(stored.status).toBe('released');
    expect(stored.contributor).toBe(CONTRIBUTOR);
    expect(stored.releasedTxHash).toBe(txHash);
    expect(stored.refundedAt).toBeUndefined();
    expect(stored.refundedTxHash).toBeUndefined();
    expect(stored.version).toBe(5);
  });

  it('allows only one ruling when conflicting requests arrive concurrently', async () => {
    const app = await getApp();
    const release = resolutionBody(true);
    const refund = resolutionBody(false);
    const headers = (body: ReturnType<typeof resolutionBody>) => ({
      'X-Stellar-Public-Key': ARBITER,
      'X-Stellar-Signature': signPayload(arbiterKeypair, body),
    });

    const [releaseRes, refundRes] = await Promise.all([
      request(app)
        .post(`/api/bounties/${bountyId}/resolve-dispute`)
        .set(headers(release))
        .send(release),
      request(app)
        .post(`/api/bounties/${bountyId}/resolve-dispute`)
        .set(headers(refund))
        .send(refund),
    ]);

    expect([releaseRes.status, refundRes.status].sort()).toEqual([200, 400]);
    const stored = readStored();
    expect(['released', 'refunded']).toContain(stored.status);
    expect(stored.version).toBe(5);
    expect(stored.events.filter((event) => event.type === 'released' || event.type === 'refunded'))
      .toHaveLength(1);
  });

  it('rejects replay of the same signed ruling', async () => {
    const app = await getApp();
    const body = resolutionBody(true);
    const signature = signPayload(arbiterKeypair, body);

    await request(app)
      .post(`/api/bounties/${bountyId}/resolve-dispute`)
      .set('X-Stellar-Public-Key', ARBITER)
      .set('X-Stellar-Signature', signature)
      .send(body)
      .expect(200);

    const replay = await request(app)
      .post(`/api/bounties/${bountyId}/resolve-dispute`)
      .set('X-Stellar-Public-Key', ARBITER)
      .set('X-Stellar-Signature', signature)
      .send(body)
      .expect(401);

    expect(replay.body.error).toMatch(/replay/i);
    expect(readStored().status).toBe('released');
  });
});
