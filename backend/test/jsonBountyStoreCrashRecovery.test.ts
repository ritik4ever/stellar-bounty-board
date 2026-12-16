import fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CONTRIBUTOR, MAINTAINER } from './fixtures';

/**
 * JSON bounty store crash boundary (Issue #1920 / SBB-2026-455).
 *
 * `atomicWriteJson` persists a new durable version through a unique sibling
 * temp file followed by a rename. These tests freeze the process at the two
 * crash points around that rename:
 *
 * 1. Crash between the temp-file write and the rename: nothing is committed, so
 *    a replayed transition must commit exactly once (one durable version bump,
 *    one appended event, one audit record).
 * 2. Crash between the `bounties.json` rename and the audit store append: the
 *    committed record keeps its complete event history, a replay is rejected
 *    without duplicating anything, and the audit backfill replay reconstructs
 *    the missing audit trail from the persisted event history exactly once.
 *
 * All fixtures are isolated temp files; no RPC endpoints, webhooks, or live
 * funds are involved.
 */

type PersistedEvent = { type: string; actor?: string };

type PersistedBounty = {
  id: string;
  status: string;
  version: number;
  contributor?: string;
  events: PersistedEvent[];
  createdAt: number;
};

type PersistedAuditRecord = {
  bountyId: string;
  transition: string;
  fromStatus: string;
  toStatus: string;
};

let directory: string;
let storeFile: string;
let auditFile: string;
let storeTempName: string;
let auditTempName: string;

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'json-store-crash-'));
  storeFile = path.join(directory, 'bounties.json');
  auditFile = path.join(directory, 'bounties.audit.json');
  storeTempName = `.${path.basename(storeFile)}.tmp-999999-1`;
  auditTempName = `.${path.basename(auditFile)}.tmp-999999-1`;
  fs.writeFileSync(storeFile, '[]', 'utf8');
  fs.writeFileSync(auditFile, '[]', 'utf8');
  process.env.BOUNTY_STORE_PATH = storeFile;
  vi.resetModules();
});

afterEach(() => {
  delete process.env.BOUNTY_STORE_PATH;
  vi.restoreAllMocks();
  fs.rmSync(directory, { recursive: true, force: true });
});

async function loadStore() {
  return import('../src/services/bountyStore');
}

function readPersistedBounties(): PersistedBounty[] {
  return JSON.parse(fs.readFileSync(storeFile, 'utf8')) as PersistedBounty[];
}

function readPersistedBounty(id: string): PersistedBounty {
  const bounty = readPersistedBounties().find((record) => record.id === id);
  expect(bounty).toBeDefined();
  return bounty as PersistedBounty;
}

function readPersistedAudits(): PersistedAuditRecord[] {
  return JSON.parse(fs.readFileSync(auditFile, 'utf8')) as PersistedAuditRecord[];
}

function listTempArtifacts(): string[] {
  return fs.readdirSync(directory).filter((entry) => entry.includes('.tmp-'));
}

/** Simulates a killed process by leaving an unrenamed temp payload behind. */
function strandTempFile(name: string, payload: unknown): void {
  const target = path.join(directory, name);
  fs.writeFileSync(target, JSON.stringify(payload, null, 2), 'utf8');
  const stale = new Date(Date.now() - 60 * 60 * 1000);
  fs.utimesSync(target, stale, stale);
}

async function createFixtureBounty(store: Awaited<ReturnType<typeof loadStore>>, issue: number) {
  return store.createBounty({
    repo: 'owner/repo-name',
    issueNumber: issue,
    title: 'JSON store crash boundary bounty',
    summary: 'Verifies temp-write/rename crash recovery.',
    maintainer: MAINTAINER,
    tokenSymbol: 'XLM',
    amount: 250,
    deadlineDays: 7,
    labels: [],
  });
}

describe('JSON bounty store crash recovery (#1920, SBB-2026-455)', () => {
  it('keeps the prior durable version when the process dies between temp-file write and rename, and replays the transition exactly once', async () => {
    const store = await loadStore();
    const created = await createFixtureBounty(store, 455);
    expect(readPersistedBounty(created.id)).toMatchObject({ status: 'open', version: 1 });

    // Crash point: the reserve payload reached the sibling temp files, the
    // process died, and neither rename ever ran.
    const strandedRecords = readPersistedBounties().map((record) =>
      record.id === created.id
        ? {
            ...record,
            status: 'reserved',
            contributor: CONTRIBUTOR,
            reservedAt: record.createdAt + 60,
            version: record.version + 1,
            events: [...record.events, { type: 'reserved', actor: CONTRIBUTOR }],
          }
        : record
    );
    strandTempFile(storeTempName, strandedRecords);
    strandTempFile(auditTempName, [
      {
        id: 'AUD-000001',
        bountyId: created.id,
        fromStatus: 'open',
        toStatus: 'reserved',
        transition: 'reserve',
        actor: CONTRIBUTOR,
        timestamp: created.createdAt + 60,
      },
    ]);

    // Durable files are untouched: one version, `created` only, no audit rows.
    expect(readPersistedBounty(created.id)).toMatchObject({
      status: 'open',
      version: 1,
    });
    expect(readPersistedBounty(created.id).events.map((event) => event.type)).toEqual(['created']);
    expect(readPersistedAudits()).toEqual([]);
    expect(listTempArtifacts().sort()).toEqual([auditTempName, storeTempName].sort());

    // Restart: a fresh module instance reopens the store from the same files.
    vi.resetModules();
    const restarted = await loadStore();
    expect(restarted.listBounties().find((b) => b.id === created.id)).toMatchObject({
      status: 'open',
      version: 1,
    });

    // Stranded temp payloads from the dead process are swept; they can never be
    // mistaken for the durable version.
    expect(listTempArtifacts()).toEqual([]);

    // Replay of the interrupted reserve commits exactly once.
    const reserved = await restarted.reserveBounty(created.id, CONTRIBUTOR, 1);
    expect(reserved).toMatchObject({ status: 'reserved', version: 2 });

    const persisted = readPersistedBounty(created.id);
    expect(persisted.status).toBe('reserved');
    expect(persisted.version).toBe(2);
    expect(persisted.events.map((event) => event.type)).toEqual(['created', 'reserved']);
    expect(readPersistedAudits().map((a) => a.transition)).toEqual(['reserve']);

    // A second replay of the same transition neither bumps the version again
    // nor duplicates the event or audit history.
    await expect(restarted.reserveBounty(created.id, CONTRIBUTOR, 1)).rejects.toThrow();
    expect(readPersistedBounty(created.id)).toMatchObject({ status: 'reserved', version: 2 });
    expect(readPersistedBounty(created.id).events.map((event) => event.type)).toEqual([
      'created',
      'reserved',
    ]);
    expect(readPersistedAudits().map((a) => a.transition)).toEqual(['reserve']);
    expect(listTempArtifacts()).toEqual([]);
  });

  it('keeps the committed record and its complete event history when the process dies between the store rename and the audit append', async () => {
    const store = await loadStore();
    const created = await createFixtureBounty(store, 456);

    // Crash point: `bounties.json` was renamed into place with the reserve
    // committed, but the process died before the audit store append ran. The
    // audit append payload is stranded in its temp file.
    const committedRecords = readPersistedBounties().map((record) =>
      record.id === created.id
        ? {
            ...record,
            status: 'reserved',
            contributor: CONTRIBUTOR,
            reservedAt: record.createdAt + 120,
            version: record.version + 1,
            events: [...record.events, { type: 'reserved', actor: CONTRIBUTOR }],
          }
        : record
    );
    fs.writeFileSync(storeFile, JSON.stringify(committedRecords, null, 2), 'utf8');
    strandTempFile(auditTempName, [
      {
        id: 'AUD-000001',
        bountyId: created.id,
        fromStatus: 'open',
        toStatus: 'reserved',
        transition: 'reserve',
        actor: CONTRIBUTOR,
        timestamp: created.createdAt + 120,
      },
    ]);

    // Restart: the committed transition stays at exactly one durable version
    // with a complete event history.
    vi.resetModules();
    const restarted = await loadStore();
    expect(restarted.listBounties().find((b) => b.id === created.id)).toMatchObject({
      status: 'reserved',
      version: 2,
    });
    expect(restarted.getBountyEvents(created.id).map((event) => event.type)).toEqual([
      'created',
      'reserved',
    ]);
    expect(listTempArtifacts()).toEqual([]);

    // Replaying the reserve cannot duplicate the committed transition.
    await expect(restarted.reserveBounty(created.id, CONTRIBUTOR, 1)).rejects.toThrow(
      /Only open bounties can be reserved/
    );
    expect(readPersistedBounty(created.id)).toMatchObject({ status: 'reserved', version: 2 });
    expect(readPersistedBounty(created.id).events.map((event) => event.type)).toEqual([
      'created',
      'reserved',
    ]);

    // The audit trail heals from the persisted event history on replay, once.
    const firstReplay = await restarted.backfillBountiesToPostgresAuditLog();
    expect(firstReplay.backfilledCount).toBe(2); // created + reserved
    const auditEntries = await restarted.getPostgresAuditLogs({ entityId: created.id });
    expect(auditEntries.map((entry) => entry.action)).toEqual(['created', 'reserved']);

    const secondReplay = await restarted.backfillBountiesToPostgresAuditLog();
    expect(secondReplay.backfilledCount).toBe(0);
    const auditEntriesAfterReplay = await restarted.getPostgresAuditLogs({
      entityId: created.id,
    });
    expect(auditEntriesAfterReplay.map((entry) => entry.action)).toEqual(['created', 'reserved']);
  });

  it('sweeps only stale temp files so a concurrent in-flight writer is never disturbed', async () => {
    const staleTemp = path.join(directory, storeTempName);
    const freshTemp = path.join(directory, `.${path.basename(storeFile)}.tmp-${process.pid}-2`);
    const unrelated = path.join(directory, 'operator-notes.txt');
    fs.writeFileSync(staleTemp, '[]', 'utf8');
    const staleTime = new Date(Date.now() - 60 * 60 * 1000);
    fs.utimesSync(staleTemp, staleTime, staleTime);
    fs.writeFileSync(freshTemp, '[]', 'utf8');
    fs.writeFileSync(unrelated, 'keep me', 'utf8');

    const store = await loadStore();
    expect(store.listBounties()).toEqual([]);

    expect(fs.existsSync(staleTemp)).toBe(false);
    expect(fs.existsSync(freshTemp)).toBe(true);
    expect(fs.existsSync(unrelated)).toBe(true);
    expect(fs.readFileSync(unrelated, 'utf8')).toBe('keep me');
  });

  it('flushes temp payloads to disk before the rename and fails closed without advancing the durable version', async () => {
    const store = await loadStore();
    const created = await createFixtureBounty(store, 457);
    expect(readPersistedBounty(created.id)).toMatchObject({ status: 'open', version: 1 });

    // A failed flush is treated like a crash before the rename: the transition
    // rejects, the durable files stay at their prior version, and no temp file
    // is left behind for the next restart to trip over.
    const realFsync = fs.fsyncSync.bind(fs);
    const failingFsync = vi.spyOn(fs, 'fsyncSync').mockImplementation(() => {
      throw new Error('simulated flush failure');
    });
    await expect(store.reserveBounty(created.id, CONTRIBUTOR, 1)).rejects.toThrow(
      /bounty_store\.write_store failed \(json-store\)/
    );
    expect(readPersistedBounty(created.id)).toMatchObject({ status: 'open', version: 1 });
    expect(readPersistedBounty(created.id).events.map((event) => event.type)).toEqual(['created']);
    expect(readPersistedAudits()).toEqual([]);
    expect(listTempArtifacts()).toEqual([]);

    // A healthy retry commits once, and each atomic write flushes both the temp
    // payload and the directory entry that publishes it.
    failingFsync.mockRestore();
    const fsyncSpy = vi.spyOn(fs, 'fsyncSync').mockImplementation((fd: number) => realFsync(fd));
    const reserved = await store.reserveBounty(created.id, CONTRIBUTOR, 1);
    expect(reserved).toMatchObject({ status: 'reserved', version: 2 });
    expect(fsyncSpy.mock.calls.length).toBeGreaterThanOrEqual(4); // 2 writes × (payload + directory)

    expect(readPersistedBounty(created.id).events.map((event) => event.type)).toEqual([
      'created',
      'reserved',
    ]);
    expect(readPersistedAudits().map((a) => a.transition)).toEqual(['reserve']);
    expect(listTempArtifacts()).toEqual([]);
  });
});
