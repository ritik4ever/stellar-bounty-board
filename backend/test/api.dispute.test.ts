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
  vi.resetModules();
});

afterEach(() => {
  delete process.env.BOUNTY_STORE_PATH;
  delete process.env.STELLAR_AUTH_ENFORCED;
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