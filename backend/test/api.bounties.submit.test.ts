import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';

vi.mock('../src/services/bountyStore', async (importOriginal) => {
  const actual: any = await importOriginal();
  return {
    ...actual,
    submitBounty: vi.fn(async (id: string, contributor: string, submissionUrl: string) => ({
      id,
      status: 'submitted',
      contributor,
      submissionUrl,
      version: 2,
    })),
  };
});

import { app } from '../src/app';
import { submitBounty } from '../src/services/bountyStore';
import { resetIdempotencyStore } from '../src/idempotency';

const contributor = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const validBody = {
  contributor,
  submissionUrl: 'https://github.com/owner/repo/pull/123',
};

describe('POST /api/bounties/:id/submit', () => {
  beforeEach(() => {
    resetIdempotencyStore();
    vi.clearAllMocks();
  });

  it('rejects malformed and mismatched GitHub PR URLs without submitting', async () => {
    const malformed = await request(app)
      .post('/api/bounties/BNTY-1/submit')
      .send({ ...validBody, submissionUrl: 'https://gitlab.com/owner/repo/pull/123' });
    expect(malformed.status).toBe(400);
    expect(malformed.body.error).toMatch(/github|submission|validation/i);

    vi.mocked(submitBounty).mockRejectedValueOnce(
      new Error('Submission URL repository must match bounty repo owner/repo.')
    );
    const mismatch = await request(app)
      .post('/api/bounties/BNTY-1/submit')
      .send({ ...validBody, submissionUrl: 'https://github.com/other/repo/pull/123' });
    expect(mismatch.status).toBe(400);
    expect(mismatch.body.error).toContain('repository must match');
  });

  it('replays a successful submit once and exposes the replay header', async () => {
    const first = await request(app)
      .post('/api/bounties/BNTY-1/submit')
      .set('Idempotency-Key', 'submit-success')
      .send(validBody);
    const second = await request(app)
      .post('/api/bounties/BNTY-1/submit')
      .set('Idempotency-Key', 'submit-success')
      .send(validBody);

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.body).toEqual(first.body);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(submitBounty).toHaveBeenCalledTimes(1);
  });

  it('coalesces concurrent submit retries', async () => {
    const [first, second] = await Promise.all([
      request(app)
        .post('/api/bounties/BNTY-1/submit')
        .set('Idempotency-Key', 'submit-concurrent')
        .send(validBody),
      request(app)
        .post('/api/bounties/BNTY-1/submit')
        .set('Idempotency-Key', 'submit-concurrent')
        .send(validBody),
    ]);

    expect(first.body).toEqual(second.body);
    expect(submitBounty).toHaveBeenCalledTimes(1);
  });

  it('rejects reuse of a submit key with a different payload', async () => {
    await request(app)
      .post('/api/bounties/BNTY-1/submit')
      .set('Idempotency-Key', 'submit-reuse')
      .send(validBody);

    const reused = await request(app)
      .post('/api/bounties/BNTY-1/submit')
      .set('Idempotency-Key', 'submit-reuse')
      .send({ ...validBody, submissionUrl: 'https://github.com/owner/repo/pull/456' });

    expect(reused.status).toBe(422);
    expect(reused.body.error).toContain('different request');
    expect(submitBounty).toHaveBeenCalledTimes(1);
  });
});
