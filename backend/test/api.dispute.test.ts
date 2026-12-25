import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { Keypair } from "@stellar/stellar-sdk";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONTRIBUTOR, MAINTAINER, OTHER_ACCOUNT, validCreateBody } from "./fixtures";

let storeFile: string;

beforeEach(async () => {
  storeFile = path.join(os.tmpdir(), `bounty-api-dispute-${randomUUID()}.json`);
  fs.writeFileSync(storeFile, "[]", "utf8");
  process.env.BOUNTY_STORE_PATH = storeFile;
  process.env.NODE_ENV = "test";
  delete process.env.STELLAR_AUTH_ENFORCED;
  delete process.env.ARBITER_ADDRESS;
  vi.resetModules();
});

afterEach(() => {
  delete process.env.BOUNTY_STORE_PATH;
  delete process.env.STELLAR_AUTH_ENFORCED;
  delete process.env.ARBITER_ADDRESS;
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

async function fullCycle(
  app: Express.Application,
  contributor = CONTRIBUTOR,
): Promise<string> {
  const id = await seedBounty(app);
  await request(app)
    .post(`/api/bounties/${id}/reserve`)
    .send({ contributor })
    .expect(200);
  await request(app)
    .post(`/api/bounties/${id}/submit`)
    .send({
      contributor,
      submissionUrl: "https://github.com/owner/repo-name/pull/1",
    })
    .expect(200);
  return id;
}

async function disputedCycle(app: Express.Application): Promise<string> {
  const id = await fullCycle(app);
  await request(app)
    .post(`/api/bounties/${id}/dispute`)
    .send(disputeBody(id, CONTRIBUTOR, "Maintainer did not review within the agreed timeframe."))
    .expect(200);
  return id;
}

function disputeBody(bountyId: string, contributor: string, reason: string) {
  return {
    contributor,
    reason,
    action: "dispute",
    bountyId,
    timestamp: Math.floor(Date.now() / 1000),
  };
}

describe("POST /api/bounties/:id/dispute", () => {
  it("disputes a submitted bounty successfully", async () => {
    const app = await getApp();
    const signer = Keypair.random();
    const contributor = signer.publicKey();
    const id = await fullCycle(app, contributor);
    process.env.STELLAR_AUTH_ENFORCED = "true";
    const payload = disputeBody(
      id,
      contributor,
      "Maintainer did not review within the agreed timeframe.",
    );
    const signature = signer.sign(Buffer.from(JSON.stringify(payload), "utf8")).toString("base64");
    const disputeRequest = () =>
      request(app)
        .post(`/api/bounties/${id}/dispute`)
        .set("x-stellar-signature", signature)
        .set("x-stellar-public-key", contributor)
        .send(payload);

    const res = await disputeRequest().expect(200);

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
    expect(disputedEvent.actor).toBe(contributor);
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
    expect(disputeAudit.actor).toBe(contributor);

    const duplicateRes = await disputeRequest().expect(401);
    expect(duplicateRes.body.error).toMatch(/replay attack/i);

    const retryEventsRes = await request(app).get(`/api/bounties/${id}/events`).expect(200);
    expect(
      retryEventsRes.body.data.filter((event: { type: string }) => event.type === "disputed"),
    ).toHaveLength(1);
    const retryAuditRes = await request(app)
      .get(`/api/bounties/${id}/audit-logs`)
      .query({ limit: 10, offset: 0 })
      .expect(200);
    expect(
      retryAuditRes.body.data.filter((entry: { transition: string }) => entry.transition === "dispute"),
    ).toHaveLength(1);
  });

  it("accepts a dispute reason at the 500-character limit", async () => {
    const app = await getApp();
    const id = await fullCycle(app);
    const reason = "x".repeat(500);

    const res = await request(app)
      .post(`/api/bounties/${id}/dispute`)
      .send(disputeBody(id, CONTRIBUTOR, reason))
      .expect(200);

    expect(res.body.data.status).toBe("disputed");
    expect(res.body.data.disputeReason).toBe(reason);
  });

  it("rejects a dispute after the deadline without changing the bounty", async () => {
    const app = await getApp();
    const id = await fullCycle(app);
    const records = JSON.parse(fs.readFileSync(storeFile, "utf8")) as Array<{
      id: string;
      deadlineAt: number;
    }>;
    const bounty = records.find((record) => record.id === id);
    expect(bounty).toBeDefined();
    bounty!.deadlineAt = Math.floor(Date.now() / 1000) - 1;
    fs.writeFileSync(storeFile, JSON.stringify(records), "utf8");

    const res = await request(app)
      .post(`/api/bounties/${id}/dispute`)
      .send(disputeBody(id, CONTRIBUTOR, "The review deadline passed."))
      .expect(400);

    expect(res.body.error).toMatch(/dispute window has expired/i);
    const bountyRes = await request(app).get(`/api/bounties/${id}`).expect(200);
    expect(bountyRes.body.data.status).toBe("submitted");
    expect(bountyRes.body.data.events.filter((event: { type: string }) => event.type === "disputed"))
      .toHaveLength(0);
  });

  it("returns 400 when contributor does not match the bounty contributor", async () => {
    const app = await getApp();
    const id = await fullCycle(app);

    const res = await request(app)
      .post(`/api/bounties/${id}/dispute`)
      .send(disputeBody(id, OTHER_ACCOUNT, "Not my bounty."))
      .expect(400);

    expect(res.body.error).toMatch(/Only the contributor/i);
  });

  it("returns 400 when bounty status is not submitted", async () => {
    const app = await getApp();
    const id = await seedBounty(app);

    // Bounty is 'open' - should fail
    const res = await request(app)
      .post(`/api/bounties/${id}/dispute`)
      .send(disputeBody(id, MAINTAINER, "Wrong status."))
      .expect(400);

    expect(res.body.error).toMatch(/Only submitted bounties can be disputed/i);
  });

  it("returns 400 when reason is empty", async () => {
    const app = await getApp();
    const id = await fullCycle(app);

    const res = await request(app)
      .post(`/api/bounties/${id}/dispute`)
      .send(disputeBody(id, CONTRIBUTOR, ""))
      .expect(400);

    expect(res.body.error).toBeDefined();
  });

  it("returns 400 when contributor address is invalid", async () => {
    const app = await getApp();
    const id = await fullCycle(app);

    const res = await request(app)
      .post(`/api/bounties/${id}/dispute`)
      .send(disputeBody(id, "not-a-valid-address", "Test reason."))
      .expect(400);

    expect(res.body.error).toBe("Validation failed");
    expect(res.body.details).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          message: expect.stringMatching(/valid Stellar public key/i),
        }),
      ]),
    );
  });

  it("returns 400 for unknown bounty id", async () => {
    const app = await getApp();

    const res = await request(app)
      .post("/api/bounties/BNT-9999/dispute")
      .send(disputeBody("BNT-9999", CONTRIBUTOR, "Bounty not found."))
      .expect(400);

    expect(res.body.error).toMatch(/not found/i);
  });
});

describe("POST /api/bounties/:id/resolve-dispute", () => {
  const VALID_TX_HASH_RELEASE = "a".repeat(64);
  const VALID_TX_HASH_REFUND = "b".repeat(64);

  it("resolves a disputed bounty in favor of the contributor (release: true)", async () => {
    process.env.ARBITER_ADDRESS = OTHER_ACCOUNT;
    const app = await getApp();
    const id = await disputedCycle(app);

    const res = await request(app)
      .post(`/api/bounties/${id}/resolve-dispute`)
      .send({
        arbiter: OTHER_ACCOUNT,
        release: true,
        transactionHash: VALID_TX_HASH_RELEASE,
      })
      .expect(200);

    expect(res.body).toHaveProperty("data");
    const bounty = res.body.data;
    expect(bounty.id).toBe(id);
    expect(bounty.status).toBe("released");
    expect(bounty.contributor).toBe(CONTRIBUTOR);
    expect(bounty.maintainer).toBe(MAINTAINER);
    expect(bounty.releasedAt).toBeGreaterThan(0);
    expect(bounty.releasedTxHash).toBe(VALID_TX_HASH_RELEASE);
    expect(bounty.refundedAt).toBeUndefined();
    expect(bounty.refundedTxHash).toBeUndefined();
    expect(bounty.version).toBeGreaterThan(1);

    const eventsRes = await request(app).get(`/api/bounties/${id}/events`).expect(200);
    const resolutionEvents = eventsRes.body.data.filter(
      (e: { type: string }) => e.type === "released" || e.type === "refunded",
    );
    expect(resolutionEvents).toHaveLength(1);
    expect(resolutionEvents[0].type).toBe("released");
    expect(resolutionEvents[0].actor).toBe(OTHER_ACCOUNT);
    expect(resolutionEvents[0].details).toMatchObject({ resolution: "released" });

    const auditRes = await request(app)
      .get(`/api/bounties/${id}/audit-logs`)
      .query({ limit: 20, offset: 0 })
      .expect(200);
    const resolveAudits = auditRes.body.data.filter(
      (entry: { transition: string }) => entry.transition === "resolve_dispute",
    );
    expect(resolveAudits).toHaveLength(1);
    expect(resolveAudits[0].fromStatus).toBe("disputed");
    expect(resolveAudits[0].toStatus).toBe("released");
    expect(resolveAudits[0].actor).toBe(OTHER_ACCOUNT);
    expect(resolveAudits[0].metadata).toMatchObject({
      release: true,
      transactionHash: VALID_TX_HASH_RELEASE,
    });
  });

  it("resolves a disputed bounty in favor of the maintainer (release: false)", async () => {
    process.env.ARBITER_ADDRESS = OTHER_ACCOUNT;
    const app = await getApp();
    const id = await disputedCycle(app);

    const res = await request(app)
      .post(`/api/bounties/${id}/resolve-dispute`)
      .send({
        arbiter: OTHER_ACCOUNT,
        release: false,
        transactionHash: VALID_TX_HASH_REFUND,
      })
      .expect(200);

    expect(res.body).toHaveProperty("data");
    const bounty = res.body.data;
    expect(bounty.id).toBe(id);
    expect(bounty.status).toBe("refunded");
    expect(bounty.maintainer).toBe(MAINTAINER);
    expect(bounty.contributor).toBe(CONTRIBUTOR);
    expect(bounty.refundedAt).toBeGreaterThan(0);
    expect(bounty.refundedTxHash).toBe(VALID_TX_HASH_REFUND);
    expect(bounty.releasedAt).toBeUndefined();
    expect(bounty.releasedTxHash).toBeUndefined();
    expect(bounty.version).toBeGreaterThan(1);

    const eventsRes = await request(app).get(`/api/bounties/${id}/events`).expect(200);
    const resolutionEvents = eventsRes.body.data.filter(
      (e: { type: string }) => e.type === "released" || e.type === "refunded",
    );
    expect(resolutionEvents).toHaveLength(1);
    expect(resolutionEvents[0].type).toBe("refunded");
    expect(resolutionEvents[0].actor).toBe(OTHER_ACCOUNT);
    expect(resolutionEvents[0].details).toMatchObject({ resolution: "refunded" });

    const auditRes = await request(app)
      .get(`/api/bounties/${id}/audit-logs`)
      .query({ limit: 20, offset: 0 })
      .expect(200);
    const resolveAudits = auditRes.body.data.filter(
      (entry: { transition: string }) => entry.transition === "resolve_dispute",
    );
    expect(resolveAudits).toHaveLength(1);
    expect(resolveAudits[0].fromStatus).toBe("disputed");
    expect(resolveAudits[0].toStatus).toBe("refunded");
    expect(resolveAudits[0].actor).toBe(OTHER_ACCOUNT);
    expect(resolveAudits[0].metadata).toMatchObject({
      release: false,
      transactionHash: VALID_TX_HASH_REFUND,
    });
  });

  it("rejects a second conflicting sequential resolution request with no duplicate effects", async () => {
    process.env.ARBITER_ADDRESS = OTHER_ACCOUNT;
    const app = await getApp();
    const id = await disputedCycle(app);

    const first = await request(app)
      .post(`/api/bounties/${id}/resolve-dispute`)
      .send({
        arbiter: OTHER_ACCOUNT,
        release: true,
        transactionHash: VALID_TX_HASH_RELEASE,
      })
      .expect(200);

    const second = await request(app)
      .post(`/api/bounties/${id}/resolve-dispute`)
      .send({
        arbiter: OTHER_ACCOUNT,
        release: false,
        transactionHash: VALID_TX_HASH_REFUND,
      })
      .expect(409);

    expect(second.body).toHaveProperty("error");
    expect(second.body.code).toBe("BOUNTY_STATE_CONFLICT");

    // Persisted bounty retains the single final decision and payee
    const getRes = await request(app).get(`/api/bounties/${id}`).expect(200);
    expect(getRes.body.data.status).toBe("released");
    expect(getRes.body.data.contributor).toBe(CONTRIBUTOR);
    expect(getRes.body.data.version).toBe(first.body.data.version);
    expect(getRes.body.data.releasedTxHash).toBe(VALID_TX_HASH_RELEASE);
    expect(getRes.body.data.refundedAt).toBeUndefined();
    expect(getRes.body.data.refundedTxHash).toBeUndefined();

    // Exactly one resolution event and one resolve_dispute audit log
    const eventsRes = await request(app).get(`/api/bounties/${id}/events`).expect(200);
    const resolutionEvents = eventsRes.body.data.filter(
      (e: { type: string }) => e.type === "released" || e.type === "refunded",
    );
    expect(resolutionEvents).toHaveLength(1);
    expect(resolutionEvents[0].type).toBe("released");

    const auditRes = await request(app)
      .get(`/api/bounties/${id}/audit-logs`)
      .query({ limit: 20, offset: 0 })
      .expect(200);
    const resolveAudits = auditRes.body.data.filter(
      (entry: { transition: string }) => entry.transition === "resolve_dispute",
    );
    expect(resolveAudits).toHaveLength(1);
    expect(resolveAudits[0].toStatus).toBe("released");
  });

  it("allows only one winner when two conflicting resolution requests race concurrently", async () => {
    process.env.ARBITER_ADDRESS = OTHER_ACCOUNT;
    const app = await getApp();
    const id = await disputedCycle(app);

    const [releaseRes, refundRes] = await Promise.all([
      request(app).post(`/api/bounties/${id}/resolve-dispute`).send({
        arbiter: OTHER_ACCOUNT,
        release: true,
        transactionHash: VALID_TX_HASH_RELEASE,
      }),
      request(app).post(`/api/bounties/${id}/resolve-dispute`).send({
        arbiter: OTHER_ACCOUNT,
        release: false,
        transactionHash: VALID_TX_HASH_REFUND,
      }),
    ]);

    const statuses = [releaseRes.status, refundRes.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);

    const winner = releaseRes.status === 200 ? releaseRes : refundRes;
    const loser = releaseRes.status === 200 ? refundRes : releaseRes;
    const winnerStatus = winner.body.data.status as "released" | "refunded";
    expect(["released", "refunded"]).toContain(winnerStatus);
    expect(loser.body.code).toBe("BOUNTY_STATE_CONFLICT");

    const getRes = await request(app).get(`/api/bounties/${id}`).expect(200);
    expect(getRes.body.data.status).toBe(winnerStatus);
    if (winnerStatus === "released") {
      expect(getRes.body.data.releasedTxHash).toBe(VALID_TX_HASH_RELEASE);
      expect(getRes.body.data.refundedAt).toBeUndefined();
      expect(getRes.body.data.refundedTxHash).toBeUndefined();
    } else {
      expect(getRes.body.data.refundedTxHash).toBe(VALID_TX_HASH_REFUND);
      expect(getRes.body.data.releasedAt).toBeUndefined();
      expect(getRes.body.data.releasedTxHash).toBeUndefined();
    }

    const eventsRes = await request(app).get(`/api/bounties/${id}/events`).expect(200);
    const resolutionEvents = eventsRes.body.data.filter(
      (e: { type: string }) => e.type === "released" || e.type === "refunded",
    );
    expect(resolutionEvents).toHaveLength(1);
    expect(resolutionEvents[0].type).toBe(winnerStatus);

    const auditRes = await request(app)
      .get(`/api/bounties/${id}/audit-logs`)
      .query({ limit: 20, offset: 0 })
      .expect(200);
    const resolveAudits = auditRes.body.data.filter(
      (entry: { transition: string }) => entry.transition === "resolve_dispute",
    );
    expect(resolveAudits).toHaveLength(1);
    expect(resolveAudits[0].toStatus).toBe(winnerStatus);
  });

  it("returns 403 when caller is not the configured arbiter", async () => {
    process.env.ARBITER_ADDRESS = OTHER_ACCOUNT;
    const app = await getApp();
    const id = await disputedCycle(app);

    const res = await request(app)
      .post(`/api/bounties/${id}/resolve-dispute`)
      .send({ arbiter: MAINTAINER, release: false })
      .expect(403);

    expect(res.body.error).toMatch(/Only the configured arbiter can resolve disputes/i);

    const getRes = await request(app).get(`/api/bounties/${id}`).expect(200);
    expect(getRes.body.data.status).toBe("disputed");
  });

  it("returns 400 when bounty is not in disputed status", async () => {
    process.env.ARBITER_ADDRESS = OTHER_ACCOUNT;
    const app = await getApp();
    const id = await fullCycle(app);

    const res = await request(app)
      .post(`/api/bounties/${id}/resolve-dispute`)
      .send({ arbiter: OTHER_ACCOUNT, release: true })
      .expect(400);

    expect(res.body.error).toMatch(/Only disputed bounties can be resolved/i);
  });

  it("returns 400 when transactionHash format is invalid", async () => {
    process.env.ARBITER_ADDRESS = OTHER_ACCOUNT;
    const app = await getApp();
    const id = await disputedCycle(app);

    const res = await request(app)
      .post(`/api/bounties/${id}/resolve-dispute`)
      .send({ arbiter: OTHER_ACCOUNT, release: true, transactionHash: "not-a-hex-hash" })
      .expect(400);

    expect(res.body.error).toMatch(/64 character hex string/i);
  });

  it("returns 400 for unknown bounty id", async () => {
    process.env.ARBITER_ADDRESS = OTHER_ACCOUNT;
    const app = await getApp();

    const res = await request(app)
      .post("/api/bounties/BNT-9999/resolve-dispute")
      .send({ arbiter: OTHER_ACCOUNT, release: true })
      .expect(404);

    expect(res.body.error).toMatch(/not found/i);
  });
});