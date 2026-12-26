import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { __resetIdempotencyStoreForTests } from '../src/middleware/idempotency';

const GITHUB_ISSUE = {
  number: 77,
  title: 'Support paginated open issues',
  labels: [{ name: 'backend' }],
  body: 'Support pagination and secondary rate limit recovery.\n\nMore details.',
};

let storeFile: string;
let originalFetch: typeof globalThis.fetch;
const originalEnv = { ...process.env };

beforeEach(() => {
  vi.resetModules();
  __resetIdempotencyStoreForTests();
  originalFetch = globalThis.fetch;

  storeFile = path.join(os.tmpdir(), `open-issues-boundary-${randomUUID()}.json`);
  fs.writeFileSync(storeFile, '[]', 'utf8');
  process.env.BOUNTY_STORE_PATH = storeFile;
  process.env.NODE_ENV = 'test';
  process.env.OPEN_ISSUES_REPO = 'stellar/bounty-board';
  process.env.OPEN_ISSUES_MAX_RETRIES = '2';
  process.env.OPEN_ISSUES_RETRY_DELAY_MS = '0';
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  process.env = { ...originalEnv };
  try {
    fs.unlinkSync(storeFile);
  } catch {
    /* best-effort */
  }
  try {
    fs.unlinkSync(storeFile.replace(/\.json$/, '.audit.json'));
  } catch {
    /* best-effort */
  }
});

async function getApp() {
  const { app } = await import('../src/app');
  return app;
}

describe('GET /api/open-issues — boundary behavior (#1860)', () => {
  it('returns 200 with empty list, repo, and 10-minute cache status when repository has no open issues', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: (_key: string) => null },
      json: async () => [],
    });
    (globalThis as any).fetch = fetchMock;

    const app = await getApp();
    const res1 = await request(app).get('/api/open-issues').expect(200);

    expect(res1.headers['cache-control']).toBe('max-age=600');
    expect(res1.headers['x-open-issues-repo']).toBe('stellar/bounty-board');
    expect(res1.headers['x-open-issues-cache-status']).toBe('miss');
    expect(res1.body).toEqual({
      data: [],
      meta: {
        repo: 'stellar/bounty-board',
        page: 1,
        perPage: 30,
        hasMore: false,
        cacheStatus: 'miss',
        cacheTtlSeconds: 600,
      },
    });

    const res2 = await request(app).get('/api/open-issues').expect(200);
    expect(res2.headers['x-open-issues-cache-status']).toBe('hit');
    expect(res2.body.meta.cacheStatus).toBe('hit');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('supports paginated repositories, preserves repo and issueNumber, and surfaces hasMore from Link header', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: {
        get: (key: string) =>
          key.toLowerCase() === 'link'
            ? '<https://api.github.com/repos/stellar/bounty-board/issues?state=open&page=3&per_page=50>; rel="next"'
            : null,
      },
      json: async () => [GITHUB_ISSUE],
    });
    (globalThis as any).fetch = fetchMock;

    const app = await getApp();
    const res = await request(app)
      .get('/api/open-issues')
      .query({ page: '2', per_page: '50' })
      .expect(200);

    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.github.com/repos/stellar/bounty-board/issues?state=open&page=2&per_page=50',
      expect.any(Object)
    );
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0]).toMatchObject({
      id: 'GH-77',
      repo: 'stellar/bounty-board',
      issueNumber: 77,
    });
    expect(res.body.meta).toEqual({
      repo: 'stellar/bounty-board',
      page: 2,
      perPage: 50,
      hasMore: true,
      cacheStatus: 'miss',
      cacheTtlSeconds: 600,
    });
  });

  it('rejects out-of-range or non-integer pagination query params with 400 INVALID_QUERY', async () => {
    const fetchMock = vi.fn();
    (globalThis as any).fetch = fetchMock;
    const app = await getApp();

    for (const query of [
      { page: '0' },
      { page: '101' },
      { page: 'abc' },
      { per_page: '0' },
      { per_page: '101' },
    ]) {
      const res = await request(app).get('/api/open-issues').query(query).expect(400);
      expect(res.body.error).toMatch(/INVALID_QUERY/i);
    }

    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('GET /api/open-issues — 403 secondary rate limit recovery (#1861)', () => {
  it('recovers via bounded retry when GitHub returns a transient 403 secondary rate limit', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 403,
        headers: {
          get: (k: string) => (k.toLowerCase() === 'retry-after' ? '1' : null),
        },
        json: async () => ({
          message: 'You have exceeded a secondary rate limit. Please wait a few minutes before you try again.',
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => [GITHUB_ISSUE],
      });
    (globalThis as any).fetch = fetchMock;

    const app = await getApp();
    const res = await request(app).get('/api/open-issues').expect(200);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].issueNumber).toBe(77);
    expect(res.body.meta.cacheStatus).toBe('miss');
  });

  it('bounds retries and surfaces 503 with Retry-After when 403 secondary rate limit persists and no cache exists', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 403,
      headers: {
        get: (k: string) => (k.toLowerCase() === 'retry-after' ? '60' : null),
      },
      json: async () => ({
        message: 'You have exceeded a secondary rate limit.',
      }),
    });
    (globalThis as any).fetch = fetchMock;

    const app = await getApp();
    const res = await request(app).get('/api/open-issues').expect(503);

    // 1 initial attempt + 2 bounded retries = 3 calls
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(res.headers['retry-after']).toBe('60');
    expect(res.body.error).toMatch(/rate limit/i);

    // Read-only endpoint never mutates bounty store
    expect(fs.readFileSync(storeFile, 'utf8')).toBe('[]');
  });
});
