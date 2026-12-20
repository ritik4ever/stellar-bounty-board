import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONTRIBUTOR, MAINTAINER, OTHER_ACCOUNT, validCreateBody } from "./fixtures";

let storeFile: string;

beforeEach(async () => {
  storeFile = path.join(os.tmpdir(), `bounty-api-dispute-${randomUUID()}.json`);
  fs.writeFileSync(storeFile, "[]", "utf8");
  process.env.BOUNTY_STORE_PATH = storeFile;
  process.env.NODE_ENV = "test";
  vi.resetModules();
});

afterEach(() => {
  delete process.env.BOUNTY_STORE_PATH;
  try {
    fs.unlinkSync(storeFile);
  } catch {
    /* best-effort */
  }
  try {
    const auditStorePath = storeFile.replace(/\.json$/i, ".audit.json");
    fs.unlinkSync(auditStorePath);
  } catch {
    /* best-effort */
  }
});

async function getApp() {
  const { app } = await import("../src/app");
  return app;
}

/**
 * Seed bounties through the store directly (bypass middleware) so we can test
 * the dispute route in isolation. Returns the bounty IDs in order.
 */
async function seedBounty(
  app: Express.Application,
  overrides: Record<string, unknown> = {},
): Promise<string> {
  const body = { ...validCreateBody, ...overrides };
  const res = await request(app).post("/api/bounties").send(body).expect(201);
  return res.body.data.id as string;
}

async function fullCycle(app: Express.Application): Promise<string> {
  const id = await seedBounty(app);
  await request(app)
    .post(`/api/bounties/${id}/reserve`)
    .send({ contributor: CONTRIBUTOR })
    .expect(200);
  await request(app)
    .post(`/api/bounties/${id}/submit`)
    .send({
      contributor: CONTRIBUTOR,
      submissionUrl: "https://github.com/owner/repo-name/pull/1",
    })
    .expect(200);
  return id;
}

describe("POST /api/bounties/:id/dispute", () => {
  it("disputes a submitted bounty successfully", async () => {
    const app = await getApp();
    const id = await fullCycle(app);

    const res = await request(app)
      .post(`/api/bounties/${id}/dispute`)
      .send({ contributor: CONTRIBUTOR, reason: "Maintainer did not review within the agreed timeframe." })
      .expect(200);

    expect(res.body.data.status).toBe("disputed");
    expect(res.body.data.disputeReason).toBe("Maintainer did not review within the agreed timeframe.");
    expect(res.body.data.disputedAt).toBeGreaterThan(0);
    expect(res.body.data.version).toBeGreaterThan(1);

    // Verify the event log contains the disputed event
    const eventsRes = await request(app).get(`/api/bounties/${id}/events`).expect(200);
    const disputedEvent = eventsRes.body.data.find(
      (e: { type: string }) => e.type === "disputed",
    );
    expect(disputedEvent).toBeDefined();
    expect(disputedEvent.actor).toBe(CONTRIBUTOR);
    expect(disputedEvent.details.reason).toBe("Maintainer did not review within the agreed timeframe.");

    // Verify audit log
    const auditRes = await request(app)
      .get(`/api/bounties/${id}/audit-logs`)
      .query({ limit: 10, offset: 0 })
      .expect(200);
    const disputeAudit = auditRes.body.data.find(
      (entry: { transition: string }) => entry.transition === "dispute",
    );
    expect(disputeAudit).toBeDefined();
    expect(disputeAudit.fromStatus).toBe("submitted");
    expect(disputeAudit.toStatus).toBe("disputed");
    expect(disputeAudit.actor).toBe(CONTRIBUTOR);
  });

  it("returns 400 when contributor does not match the bounty contributor", async () => {
    const app = await getApp();
    const id = await fullCycle(app);

    const res = await request(app)
      .post(`/api/bounties/${id}/dispute`)
      .send({ contributor: OTHER_ACCOUNT, reason: "Not my bounty." })
      .expect(400);

    expect(res.body.error).toMatch(/Only the contributor/i);
  });

  it("returns 400 when bounty status is not submitted", async () => {
    const app = await getApp();
    const id = await seedBounty(app);

    // Bounty is 'open' - should fail
    const res = await request(app)
      .post(`/api/bounties/${id}/dispute`)
      .send({ contributor: MAINTAINER, reason: "Wrong status." })
      .expect(400);

    expect(res.body.error).toMatch(/Only submitted bounties can be disputed/i);
  });

  it("returns 400 when reason is empty", async () => {
    const app = await getApp();
    const id = await fullCycle(app);

    const res = await request(app)
      .post(`/api/bounties/${id}/dispute`)
      .send({ contributor: CONTRIBUTOR, reason: "" })
      .expect(400);

    expect(res.body.error).toBeDefined();
  });

  it("returns 400 when contributor address is invalid", async () => {
    const app = await getApp();
    const id = await fullCycle(app);

    const res = await request(app)
      .post(`/api/bounties/${id}/dispute`)
      .send({ contributor: "not-a-valid-address", reason: "Test reason." })
      .expect(400);

    expect(res.body.error).toBe("Validation failed");
    expect(JSON.stringify(res.body.details)).toMatch(/public key|Must be valid/i);
  });

  it("returns 400 for unknown bounty id", async () => {
    const app = await getApp();

    const res = await request(app)
      .post("/api/bounties/BNT-9999/dispute")
      .send({ contributor: CONTRIBUTOR, reason: "Bounty not found." })
      .expect(400);

    expect(res.body.error).toMatch(/not found/i);
  });

  it("rejects a late dispute after the bounty deadline has passed", async () => {
    const app = await getApp();
    const id = await fullCycle(app);

    // Move deadlineAt into the past so the dispute window has closed.
    const records = JSON.parse(fs.readFileSync(storeFile, "utf8")) as Array<{
      id: string;
      deadlineAt: number;
    }>;
    const pastDeadline = Math.floor(Date.now() / 1000) - 10;
    for (const r of records) {
      if (r.id === id) r.deadlineAt = pastDeadline;
    }
    fs.writeFileSync(storeFile, JSON.stringify(records, null, 2), "utf8");

    const res = await request(app)
      .post(`/api/bounties/${id}/dispute`)
      .send({ contributor: CONTRIBUTOR, reason: "Late dispute after deadline." })
      .expect(400);

    expect(res.body.error).toMatch(/deadline has passed/i);

    // Verify bounty remains submitted with no disputed event or audit log.
    const bountyRes = await request(app).get(`/api/bounties/${id}`).expect(200);
    expect(bountyRes.body.data.status).toBe("submitted");

    const eventsRes = await request(app).get(`/api/bounties/${id}/events`).expect(200);
    expect(eventsRes.body.data.some((e: { type: string }) => e.type === "disputed")).toBe(false);
  });

  it("allows a dispute at the exact deadline second (now === deadlineAt)", async () => {
    const app = await getApp();
    const id = await fullCycle(app);

    const exactNow = Math.floor(Date.now() / 1000);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(exactNow * 1000);
    try {
      const records = JSON.parse(fs.readFileSync(storeFile, "utf8")) as Array<{
        id: string;
        deadlineAt: number;
      }>;
      for (const r of records) {
        if (r.id === id) r.deadlineAt = exactNow;
      }
      fs.writeFileSync(storeFile, JSON.stringify(records, null, 2), "utf8");

      const res = await request(app)
        .post(`/api/bounties/${id}/dispute`)
        .send({ contributor: CONTRIBUTOR, reason: "Dispute at exact deadline." })
        .expect(200);

      expect(res.body.data.status).toBe("disputed");
    } finally {
      vi.useRealTimers();
    }
  });

  it("replays a successful dispute on retry with the same Idempotency-Key without duplicating effects", async () => {
    const app = await getApp();
    const id = await fullCycle(app);
    const reason = "Maintainer did not review within the agreed timeframe.";

    const first = await request(app)
      .post(`/api/bounties/${id}/dispute`)
      .set("Idempotency-Key", "dispute-retry-1")
      .send({ contributor: CONTRIBUTOR, reason })
      .expect(200);

    const second = await request(app)
      .post(`/api/bounties/${id}/dispute`)
      .set("Idempotency-Key", "dispute-retry-1")
      .send({ contributor: CONTRIBUTOR, reason })
      .expect(200);

    expect(second.headers["idempotent-replayed"]).toBe("true");
    expect(second.body.data).toEqual(first.body.data);

    const eventsRes = await request(app).get(`/api/bounties/${id}/events`).expect(200);
    const disputedEvents = eventsRes.body.data.filter(
      (e: { type: string }) => e.type === "disputed",
    );
    expect(disputedEvents).toHaveLength(1);

    const auditRes = await request(app)
      .get(`/api/bounties/${id}/audit-logs`)
      .query({ limit: 20, offset: 0 })
      .expect(200);
    const disputeAudits = auditRes.body.data.filter(
      (entry: { transition: string }) => entry.transition === "dispute",
    );
    expect(disputeAudits).toHaveLength(1);
  });

  it("coalesces concurrent dispute retries with the same Idempotency-Key", async () => {
    const app = await getApp();
    const id = await fullCycle(app);
    const reason = "Concurrent retry test.";

    const [first, second] = await Promise.all([
      request(app)
        .post(`/api/bounties/${id}/dispute`)
        .set("Idempotency-Key", "dispute-concurrent-1")
        .send({ contributor: CONTRIBUTOR, reason }),
      request(app)
        .post(`/api/bounties/${id}/dispute`)
        .set("Idempotency-Key", "dispute-concurrent-1")
        .send({ contributor: CONTRIBUTOR, reason }),
    ]);

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(first.body.data).toEqual(second.body.data);

    const eventsRes = await request(app).get(`/api/bounties/${id}/events`).expect(200);
    const disputedEvents = eventsRes.body.data.filter(
      (e: { type: string }) => e.type === "disputed",
    );
    expect(disputedEvents).toHaveLength(1);
  });

  it("rejects reuse of an Idempotency-Key with a different dispute payload with 422", async () => {
    const app = await getApp();
    const id = await fullCycle(app);

    await request(app)
      .post(`/api/bounties/${id}/dispute`)
      .set("Idempotency-Key", "dispute-reuse-1")
      .send({ contributor: CONTRIBUTOR, reason: "Initial dispute reason." })
      .expect(200);

    const reused = await request(app)
      .post(`/api/bounties/${id}/dispute`)
      .set("Idempotency-Key", "dispute-reuse-1")
      .send({ contributor: CONTRIBUTOR, reason: "Different dispute reason." })
      .expect(422);

    expect(reused.body.error).toMatch(/different request/i);
  });

  it("bounds retries at 3 attempts and surfaces 503 OUTCOME_UNKNOWN on repeated failures", async () => {
    const bountyStore = await import("../src/services/bountyStore");
    const spy = vi
      .spyOn(bountyStore, "disputeBounty")
      .mockRejectedValue(new Error("transient store lock timeout"));
    const app = await getApp();

    const payload = { contributor: CONTRIBUTOR, reason: "Transient failure test." };

    await request(app)
      .post("/api/bounties/BNT-0001/dispute")
      .set("Idempotency-Key", "dispute-unknown-1")
      .send(payload)
      .expect(400);

    await request(app)
      .post("/api/bounties/BNT-0001/dispute")
      .set("Idempotency-Key", "dispute-unknown-1")
      .send(payload)
      .expect(400);

    const third = await request(app)
      .post("/api/bounties/BNT-0001/dispute")
      .set("Idempotency-Key", "dispute-unknown-1")
      .send(payload)
      .expect(503);

    expect(third.body.error).toBe("OUTCOME_UNKNOWN");
    expect(third.body.message).toMatch(/3 attempts/i);

    const fourth = await request(app)
      .post("/api/bounties/BNT-0001/dispute")
      .set("Idempotency-Key", "dispute-unknown-1")
      .send(payload)
      .expect(503);

    expect(fourth.headers["idempotent-replayed"]).toBe("true");
    expect(fourth.body.error).toBe("OUTCOME_UNKNOWN");
    expect(spy).toHaveBeenCalledTimes(3);
  });

  it("recovers and replays 200 when the dispute was already durably persisted before a retry", async () => {
    const app = await getApp();
    const id = await fullCycle(app);
    const reason = "Persisted before response failure.";

    // Simulate a prior attempt that persisted the dispute before failing to respond.
    const { disputeBounty } = await import("../src/services/bountyStore");
    const persisted = await disputeBounty(id, CONTRIBUTOR, reason);

    const retry = await request(app)
      .post(`/api/bounties/${id}/dispute`)
      .set("Idempotency-Key", "dispute-recover-1")
      .send({ contributor: CONTRIBUTOR, reason })
      .expect(200);

    expect(retry.headers["idempotent-replayed"]).toBe("true");
    expect(retry.body.data).toEqual(persisted);
  });
});