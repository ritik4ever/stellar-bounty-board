import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { validCreateBody } from './fixtures';

/**
 * Create-bounty boundary (#1820): a duplicated repo+issue sent with a
 * distinct token must not split funding state across tokens.
 */
let storeFile: string;

beforeEach(() => {
  storeFile = path.join(os.tmpdir(), `bounty-dup-token-${randomUUID()}.json`);
  fs.writeFileSync(storeFile, '[]', 'utf8');
  process.env.BOUNTY_STORE_PATH = storeFile;
  vi.resetModules();
});

afterEach(() => {
  delete process.env.BOUNTY_STORE_PATH;
  for (const file of [storeFile, storeFile.replace(/\.json$/i, '.audit.json')]) {
    try {
      fs.unlinkSync(file);
    } catch {
      /* best-effort */
    }
  }
});

async function getApp() {
  const { app } = await import('../src/app');
  return app;
}

describe('POST /api/bounties — duplicate repo+issue with distinct token (#1820)', () => {
  it('rejects a distinct token with 409 naming the one linked bounty, creating nothing', async () => {
    const app = await getApp();
    const first = await request(app).post('/api/bounties').send(validCreateBody).expect(201);

    const res = await request(app)
      .post('/api/bounties')
      // Repo matching is case-insensitive; token differs (XLM -> USDC).
      .send({ ...validCreateBody, repo: 'Owner/Repo-Name', tokenSymbol: 'usdc' })
      .expect(409);

    expect(res.body.code).toBe('BOUNTY_ISSUE_TOKEN_CONFLICT');
    expect(res.body.existingBounty).toEqual({
      id: first.body.data.id,
      repo: validCreateBody.repo,
      issueNumber: validCreateBody.issueNumber,
      status: 'open',
      tokenSymbol: 'XLM',
      amount: validCreateBody.amount,
    });
    expect(res.body.requestedTokenSymbol).toBe('USDC');

    const list = await request(app).get('/api/bounties').expect(200);
    const linked = list.body.data.filter(
      (b: { repo: string; issueNumber: number }) =>
        b.repo.toLowerCase() === validCreateBody.repo && b.issueNumber === validCreateBody.issueNumber
    );
    expect(linked).toHaveLength(1);
    expect(linked[0].tokenSymbol).toBe('XLM');
  });

  it('still allows a same-token duplicate for the same repo+issue', async () => {
    const app = await getApp();
    await request(app).post('/api/bounties').send(validCreateBody).expect(201);
    await request(app).post('/api/bounties').send(validCreateBody).expect(201);
  });

  it('allows a distinct token for a different issue number', async () => {
    const app = await getApp();
    await request(app).post('/api/bounties').send(validCreateBody).expect(201);
    await request(app)
      .post('/api/bounties')
      .send({ ...validCreateBody, issueNumber: validCreateBody.issueNumber + 1, tokenSymbol: 'USDC' })
      .expect(201);
  });

  it('allows a distinct token once the linked bounty is terminal (refunded)', async () => {
    const app = await getApp();
    const first = await request(app).post('/api/bounties').send(validCreateBody).expect(201);
    await request(app)
      .post(`/api/bounties/${first.body.data.id}/refund`)
      .send({ maintainer: validCreateBody.maintainer })
      .expect(200);

    await request(app)
      .post('/api/bounties')
      .send({ ...validCreateBody, tokenSymbol: 'USDC' })
      .expect(201);
  });
});
