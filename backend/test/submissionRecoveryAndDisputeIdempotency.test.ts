import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONTRIBUTOR, MAINTAINER, OTHER_ACCOUNT, validCreateBody } from "./fixtures";

let storeFile: string;
let originalFetch: typeof globalThis.fetch;

beforeEach(() => {
  storeFile = path.join(os.tmpdir(), `bounty-recovery-${randomUUID()}.json`);
  fs.writeFileSync(storeFile, "[]", "utf8");
  process.env.BOUNTY_STORE_PATH = storeFile;
  process.env.NODE_ENV = "test";
  delete process.env.ARBITER_ADDRESS;
  originalFetch = globalThis.fetch;
  vi.resetModules();
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  delete process.env.BOUNTY_STORE_PATH;
  delete process.env.ARBITER_ADDRESS;
  try {
    fs.unlinkSync(storeFile);
  } catch {
    /* best-effort */
  }
  try {
    fs.unlinkSync(storeFile.replace(/\.json$/, ".audit.json"));
  } catch {
    /* best-effort */
  }
});

async function getApp() {
  const { app } = await import("../src/app");
  return app;
}

async function seedSubmittedFlow(app: Awaited<ReturnType<typeof getApp>>) {
  const create = await request(app).post("/api/bounties").send(validCreateBody).expect(201);
  const id = create.body.data.id as string;
  await request(app).post(`/api/bounties/${id}/reserve`).send({ contributor: CONTRIBUTOR }).expect(200);
  await request(app)
    .post(`/api/bounties/${id}/submit`)
    .send({
      contributor: CONTRIBUTOR,
      submissionUrl: "https://github.com/owner/repo-name/pull/1",
    })
    .expect(200);
  return id;
}

describe("PR submission recovery (#1801)", () => {
  it("returns 409 RESERVATION_EXPIRED when the reservation expired and preserves data for retry", async () => {
    const app = await getApp();
    const create = await request(app).post("/api/bounties").send(validCreateBody).expect(201);
    const id = create.body.data.id as string;
    await request(app).post(`/api/bounties/${id}/reserve`).send({ contributor: CONTRIBUTOR }).expect(200);

    // Age the reservation past its timeout without running the background job.
    const records = JSON.parse(fs.readFileSync(storeFile, "utf8"));
    records[0].reservedAt = Math.floor(Date.now() / 1000) - 10 * 24 * 60 * 60;
    records[0].reservationTimeoutSeconds = 60;
    fs.writeFileSync(storeFile, JSON.stringify(records, null, 2), "utf8");

    const body = {
      contributor: CONTRIBUTOR,
      submissionUrl: "https://github.com/owner/repo-name/pull/1",
      notes: "Saved notes",
    };

    const expired = await request(app)
      .post(`/api/bounties/${id}/submit`)
      .set("Idempotency-Key", "retry-key-1")
      .send(body)
      .expect(409);

    expect(expired.body.code).toBe("RESERVATION_EXPIRED");
    expect(expired.body.error).toMatch(/reservation expired/i);
    expect(expired.body.currentStatus).toBe("open");

    // Re-reserve and retry with the preserved payload and same key.
    await request(app)
      .post(`/api/bounties/${id}/reserve`)
      .send({ contributor: CONTRIBUTOR })
      .expect(200);

    const retried = await request(app)
      .post(`/api/bounties/${id}/submit`)
      .set("Idempotency-Key", "retry-key-1")
      .send(body)
      .expect(200);

    expect(retried.body.data.status).toBe("submitted");
    expect(retried.body.data.notes).toBe("Saved notes");

    const replay = await request(app)
      .post(`/api/bounties/${id}/submit`)
      .set("Idempotency-Key", "retry-key-1")
      .send(body)
      .expect(200);

    expect(replay.headers["idempotent-replayed"]).toBe("true");
    expect(replay.body.data.version).toBe(retried.body.data.version);
    const events = replay.body.data.events.filter((event: { type: string }) => event.type === "submitted");
    expect(events).toHaveLength(1);
  });
});

describe("dispute resolution authority and idempotency (#1814)", () => {
  it("rejects an unauthorized arbiter without changing escrow state", async () => {
    process.env.ARBITER_ADDRESS = MAINTAINER;
    const app = await getApp();
    const id = await seedSubmittedFlow(app);
    await request(app)
      .post(`/api/bounties/${id}/dispute`)
      .send({ contributor: CONTRIBUTOR, reason: "Deliverable mismatch." })
      .expect(200);

    const rejected = await request(app)
      .post(`/api/bounties/${id}/resolve-dispute`)
      .set("Idempotency-Key", "resolve-unauthorized")
      .send({ arbiter: OTHER_ACCOUNT, release: true, transactionHash: "a".repeat(64) })
      .expect(400);

    expect(rejected.body.error).toMatch(/configured arbiter/i);

    const bounty = await request(app).get(`/api/bounties/${id}`).expect(200);
    expect(bounty.body.data.status).toBe("disputed");
    expect(bounty.body.data.releasedTxHash).toBeUndefined();
  });

  it("replays the same arbiter decision without a duplicate payout and rejects a different decision with the same key", async () => {
    process.env.ARBITER_ADDRESS = MAINTAINER;
    const app = await getApp();
    const id = await seedSubmittedFlow(app);
    await request(app)
      .post(`/api/bounties/${id}/dispute`)
      .send({ contributor: CONTRIBUTOR, reason: "Deliverable mismatch." })
      .expect(200);

    const payload = { arbiter: MAINTAINER, release: true, transactionHash: "b".repeat(64) };

    const first = await request(app)
      .post(`/api/bounties/${id}/resolve-dispute`)
      .set("Idempotency-Key", "resolve-key-1")
      .send(payload)
      .expect(200);

    expect(first.body.data.status).toBe("released");
    expect(first.body.data.releasedTxHash).toBe("b".repeat(64));

    const replay = await request(app)
      .post(`/api/bounties/${id}/resolve-dispute`)
      .set("Idempotency-Key", "resolve-key-1")
      .send(payload)
      .expect(200);

    expect(replay.headers["idempotent-replayed"]).toBe("true");
    expect(replay.body.data.version).toBe(first.body.data.version);
    const releaseEvents = replay.body.data.events.filter(
      (event: { type: string }) => event.type === "released"
    );
    expect(releaseEvents).toHaveLength(1);

    const conflicting = await request(app)
      .post(`/api/bounties/${id}/resolve-dispute`)
      .set("Idempotency-Key", "resolve-key-1")
      .send({ ...payload, release: false })
      .expect(422);
    expect(conflicting.body.error).toMatch(/different request/i);
  });
});
