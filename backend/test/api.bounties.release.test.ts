import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BountyRecord } from '../src/services/bountyStore';
import { app } from '../src/app';
import { resetIdempotencyStore } from '../src/idempotency';
import { CONTRIBUTOR, MAINTAINER, OTHER_ACCOUNT } from './fixtures';

const bountyId = 'BNT-9371';
const reviewWindowEnd = 1_800_000_000;

function submittedBountyAtReviewWindowEnd(): BountyRecord {
  const now = reviewWindowEnd;
  return {
    id: bountyId,
    repo: 'owner/repo',
    issueNumber: 371,
    title: 'Release boundary test bounty',
    summary: 'A submitted bounty used to verify the release API boundary.',
    maintainer: MAINTAINER,
    contributor: CONTRIBUTOR,
    tokenSymbol: 'XLM',
    tokenAddress: 'CAS3J7YBBURBV347V3UAEAOAT2IZU7QHWG7YWCOOOFLBEBGKND655DHA',
    amount: 10,
    labels: [],
    status: 'submitted',
    createdAt: now - 60,
    deadlineAt: now,
    reservedAt: now - 30,
    submittedAt: now,
    submissionUrl: 'https://github.com/owner/repo/pull/371',
    version: 3,
    events: [
      { type: 'created', timestamp: now - 60, actor: MAINTAINER },
      { type: 'reserved', timestamp: now - 30, actor: CONTRIBUTOR },
      { type: 'submitted', timestamp: now, actor: CONTRIBUTOR },
    ],
  };
}

describe('POST /api/bounties/:id/release', () => {
  let storeFile: string;
  let previousStorePath: string | undefined;
  let auditStoreFile: string;
  let previousAuditStorePath: string | undefined;

  beforeEach(() => {
    previousStorePath = process.env.BOUNTY_STORE_PATH;
    previousAuditStorePath = process.env.BOUNTY_AUDIT_STORE_PATH;
    storeFile = path.join(os.tmpdir(), `release-api-${randomUUID()}.json`);
    auditStoreFile = storeFile.replace(/\.json$/i, '.audit.json');
    fs.writeFileSync(storeFile, JSON.stringify([submittedBountyAtReviewWindowEnd()]), 'utf8');
    process.env.BOUNTY_STORE_PATH = storeFile;
    process.env.BOUNTY_AUDIT_STORE_PATH = auditStoreFile;
    resetIdempotencyStore();
  });

  afterEach(() => {
    if (previousStorePath === undefined) {
      delete process.env.BOUNTY_STORE_PATH;
    } else {
      process.env.BOUNTY_STORE_PATH = previousStorePath;
    }
    if (previousAuditStorePath === undefined) {
      delete process.env.BOUNTY_AUDIT_STORE_PATH;
    } else {
      process.env.BOUNTY_AUDIT_STORE_PATH = previousAuditStorePath;
    }

    for (const file of [storeFile, auditStoreFile]) {
      try {
        fs.unlinkSync(file);
      } catch {
        // The audit store is not created by every test.
      }
    }
    resetIdempotencyStore();
  });

  it('replays a release after a response timeout at the review-window boundary', async () => {
    const body = { maintainer: MAINTAINER, transactionHash: 'a'.repeat(64) };
    const first = await request(app)
      .post(`/api/bounties/${bountyId}/release`)
      .set('Idempotency-Key', 'release-at-review-deadline')
      .send(body)
      .expect(200);
    // Retrying with the original key recovers the committed response if the first response was lost.
    const replay = await request(app)
      .post(`/api/bounties/${bountyId}/release`)
      .set('Idempotency-Key', 'release-at-review-deadline')
      .send(body)
      .expect(200);

    expect(first.body).toEqual({
      data: expect.objectContaining({
        id: bountyId,
        status: 'released',
        contributor: CONTRIBUTOR,
        releasedTxHash: body.transactionHash,
      }),
    });
    expect(Object.keys(first.body)).toEqual(['data']);
    expect(replay.body).toEqual(first.body);

    const [persisted] = JSON.parse(fs.readFileSync(storeFile, 'utf8')) as BountyRecord[];
    expect(persisted.status).toBe('released');
    expect(persisted.contributor).toBe(CONTRIBUTOR);
    expect(persisted.version).toBe(4);
    expect(persisted.events.filter((event) => event.type === 'released')).toHaveLength(1);
  });

  it('rejects a fresh-key retry after a timed-out release has already committed', async () => {
    const body = { maintainer: MAINTAINER, transactionHash: 'b'.repeat(64) };

    await request(app)
      .post(`/api/bounties/${bountyId}/release`)
      .set('Idempotency-Key', 'release-before-timeout')
      .send(body)
      .expect(200);

    const retry = await request(app)
      .post(`/api/bounties/${bountyId}/release`)
      .set('Idempotency-Key', 'release-retry-after-timeout')
      .send(body)
      .expect(400);

    expect(retry.body.error).toBe('Only submitted bounties can be released.');

    const [persisted] = JSON.parse(fs.readFileSync(storeFile, 'utf8')) as BountyRecord[];
    expect(persisted.status).toBe('released');
    expect(persisted.contributor).toBe(CONTRIBUTOR);
    expect(persisted.releasedTxHash).toBe(body.transactionHash);
    expect(persisted.version).toBe(4);
    expect(persisted.events.filter((event) => event.type === 'released')).toHaveLength(1);
  });

  it('does not create a second release when the same release is retried with a key', async () => {
    const body = { maintainer: MAINTAINER, transactionHash: 'b'.repeat(64) };

    const first = await request(app)
      .post(`/api/bounties/${bountyId}/release`)
      .set('Idempotency-Key', 'release-retry-after-commit')
      .send(body)
      .expect(200);
    const retry = await request(app)
      .post(`/api/bounties/${bountyId}/release`)
      .set('Idempotency-Key', 'release-retry-after-commit')
      .send(body)
      .expect(200);

    expect(retry.body).toEqual(first.body);

    const [persisted] = JSON.parse(fs.readFileSync(storeFile, 'utf8')) as BountyRecord[];
    expect(persisted.status).toBe('released');
    expect(persisted.events.filter((event) => event.type === 'released')).toHaveLength(1);
  });

  it('rejects invalid input and a client-supplied payout recipient with 400', async () => {
    const invalidRequests = [
      {
        path: `/api/bounties/${bountyId}/release`,
        body: { maintainer: MAINTAINER, contributor: OTHER_ACCOUNT },
      },
      {
        path: `/api/bounties/${bountyId}/release`,
        body: { maintainer: MAINTAINER, transactionHash: 'not-a-transaction-hash' },
      },
      {
        path: `/api/bounties/${bountyId}/release?unexpected=value`,
        body: { maintainer: MAINTAINER },
      },
    ];

    for (const invalid of invalidRequests) {
      const response = await request(app).post(invalid.path).send(invalid.body);
      expect(response.status).toBe(400);
      expect(response.body.error).toMatch(/^INVALID_INPUT:/);
    }

    const [persisted] = JSON.parse(fs.readFileSync(storeFile, 'utf8')) as BountyRecord[];
    expect(persisted.status).toBe('submitted');
    expect(persisted.contributor).toBe(CONTRIBUTOR);
  });

  it('returns 400 when the bounty does not exist', async () => {
    const response = await request(app)
      .post('/api/bounties/BNT-9999/release')
      .send({ maintainer: MAINTAINER });

    expect(response.status).toBe(400);
    expect(response.body.error).toBe('Bounty not found.');
  });
});
