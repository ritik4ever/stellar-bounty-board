import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAINTAINER, OTHER_ACCOUNT, validCreateBody } from './fixtures';

let storeFile: string;

function refFor(raw: string): string {
  return `sha256:${createHash('sha256').update(raw).digest('hex').slice(0, 16)}`;
}

function refundLogCalls(spy: ReturnType<typeof vi.spyOn>): Array<Record<string, unknown>> {
  return spy.mock.calls
    .map((call) => call[0])
    .filter(
      (record): record is Record<string, unknown> =>
        !!record &&
        typeof record === 'object' &&
        (record as Record<string, unknown>).event === 'bounty_refund_outcome'
    );
}

beforeEach(() => {
  storeFile = path.join(os.tmpdir(), `bounty-refund-outcomes-${randomUUID()}.json`);
  fs.writeFileSync(storeFile, '[]', 'utf8');
  process.env.BOUNTY_STORE_PATH = storeFile;
  vi.resetModules();
});

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.BOUNTY_STORE_PATH;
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

async function setup() {
  const { logger } = await import('../src/logger');
  const infoSpy = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  const { app } = await import('../src/app');
  return { app, infoSpy, warnSpy };
}

async function createBounty(app: Awaited<ReturnType<typeof setup>>['app']): Promise<string> {
  const res = await request(app).post('/api/bounties').send(validCreateBody).expect(201);
  return res.body.data.id as string;
}

describe('refund outcome observability', () => {
  it('logs a successful refund with a redacted request ID and refunded escrow status', async () => {
    const { app, infoSpy, warnSpy } = await setup();
    const id = await createBounty(app);
    const transactionHash = 'a'.repeat(64);
    const rawRequestId = 'refund-req-success-1';

    await request(app)
      .post(`/api/bounties/${id}/refund`)
      .set('X-Request-ID', rawRequestId)
      .set('x-stellar-signature', 'never-log-this-signature')
      .send({ maintainer: MAINTAINER, transactionHash })
      .expect(200);

    const records = refundLogCalls(infoSpy);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      event: 'bounty_refund_outcome',
      outcome: 'success',
      bountyId: id,
      requestRef: refFor(rawRequestId),
      actorRef: refFor(MAINTAINER),
      transactionHash,
      recordedTransactionHash: null,
      status: 'refunded',
      escrowStatus: 'refunded',
      replayed: false,
    });

    const serialized = JSON.stringify([...infoSpy.mock.calls, ...warnSpy.mock.calls]);
    expect(serialized).not.toContain(rawRequestId);
    expect(serialized).not.toContain('never-log-this-signature');
  });

  it('logs a rejected refund with its redacted request ID and unchanged escrow status', async () => {
    const { app, infoSpy, warnSpy } = await setup();
    const id = await createBounty(app);
    const rawRequestId = 'refund-req-rejected-1';

    await request(app)
      .post(`/api/bounties/${id}/refund`)
      .set('X-Request-ID', rawRequestId)
      .send({ maintainer: OTHER_ACCOUNT })
      .expect(400);

    expect(refundLogCalls(infoSpy)).toHaveLength(0);
    const records = refundLogCalls(warnSpy);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      event: 'bounty_refund_outcome',
      outcome: 'rejected',
      bountyId: id,
      requestRef: refFor(rawRequestId),
      status: 'open',
      escrowStatus: 'open',
      transactionHash: null,
      recordedTransactionHash: null,
      reason: 'Maintainer address does not match this bounty.',
    });
    expect(JSON.stringify(warnSpy.mock.calls)).not.toContain(rawRequestId);
  });

  it('logs a conflicting transaction-hash retry without changing the refunded escrow', async () => {
    const { app, infoSpy, warnSpy } = await setup();
    const id = await createBounty(app);
    const firstHash = 'b'.repeat(64);
    const conflictingHash = 'c'.repeat(64);
    const conflictRequestId = 'refund-req-conflict-1';

    await request(app)
      .post(`/api/bounties/${id}/refund`)
      .set('X-Request-ID', 'refund-req-first-1')
      .send({ maintainer: MAINTAINER, transactionHash: firstHash })
      .expect(200);

    const conflict = await request(app)
      .post(`/api/bounties/${id}/refund`)
      .set('X-Request-ID', conflictRequestId)
      .send({ maintainer: MAINTAINER, transactionHash: conflictingHash })
      .expect(400);

    expect(conflict.body.error).toMatch(/already finalized/i);

    const successRecords = refundLogCalls(infoSpy);
    expect(successRecords).toHaveLength(1);
    expect(successRecords[0]).toMatchObject({
      outcome: 'success',
      transactionHash: firstHash,
      status: 'refunded',
      escrowStatus: 'refunded',
    });

    const conflictRecords = refundLogCalls(warnSpy);
    expect(conflictRecords).toHaveLength(1);
    expect(conflictRecords[0]).toMatchObject({
      event: 'bounty_refund_outcome',
      outcome: 'conflict',
      bountyId: id,
      requestRef: refFor(conflictRequestId),
      transactionHash: conflictingHash,
      recordedTransactionHash: firstHash,
      status: 'refunded',
      escrowStatus: 'refunded',
      error: 'Error',
      reason: 'This bounty is already finalized.',
    });
    expect(JSON.stringify(warnSpy.mock.calls)).not.toContain(conflictRequestId);
  });

  it('treats a retry with the recorded transaction hash as an idempotent success', async () => {
    const { app, infoSpy } = await setup();
    const id = await createBounty(app);
    const transactionHash = 'd'.repeat(64);

    const first = await request(app)
      .post(`/api/bounties/${id}/refund`)
      .send({ maintainer: MAINTAINER, transactionHash })
      .expect(200);
    const retry = await request(app)
      .post(`/api/bounties/${id}/refund`)
      .send({ maintainer: MAINTAINER, transactionHash })
      .expect(200);

    expect(retry.body.data).toEqual(first.body.data);
    expect(retry.body.data.status).toBe('refunded');
    expect(retry.body.data.version).toBe(first.body.data.version);
    expect(
      retry.body.data.events.filter((event: { type: string }) => event.type === 'refunded')
    ).toHaveLength(1);

    const records = refundLogCalls(infoSpy);
    expect(records).toHaveLength(2);
    expect(records[0]).toMatchObject({ outcome: 'success', replayed: false });
    expect(records[1]).toMatchObject({
      outcome: 'success',
      replayed: true,
      transactionHash,
      recordedTransactionHash: transactionHash,
      status: 'refunded',
      escrowStatus: 'refunded',
    });
  });
});
