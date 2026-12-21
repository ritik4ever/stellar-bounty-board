import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { randomUUID, createHash } from "node:crypto";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONTRIBUTOR, MAINTAINER, OTHER_ACCOUNT, validCreateBody } from "./fixtures";
import { redactStellarSecrets } from "../src/logger";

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
  delete process.env.DISPUTE_WINDOW_SECONDS;
  delete process.env.DISPUTE_CREATION_WINDOW_SECONDS;
  vi.restoreAllMocks();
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

const REDACTED_ID = /^sha256:[0-9a-f]{16}$/;

async function captureLogs(): Promise<{ info: ReturnType<typeof vi.fn>; warn: ReturnType<typeof vi.fn> }> {
  const info = vi.fn();
  const warn = vi.fn();
  // `vi.resetModules()` runs in beforeEach, so import the logger the live app
  // is bound to after the app has (re)loaded. The dispute route logs through
  // `req.log`, a child logger created via `logger.child({ requestId })`, so we
  // intercept `child` to capture info/warn calls on that child logger.
  const { logger: appLogger } = await import("../src/logger");
  vi.spyOn(appLogger, "child").mockReturnValue({ info, warn } as unknown as typeof appLogger);
  return { info, warn };
}

function findByMsg(calls: unknown[], msg: string): Record<string, unknown> | undefined {
  const entry = calls.find((c) => Array.isArray(c) && c[1] === msg);
  return entry ? (entry[0] as Record<string, unknown>) : undefined;
}

function expectedRedactedId(raw: string): string {
  return `sha256:${createHash("sha256").update(raw).digest("hex").slice(0, 16)}`;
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

  it("accepts a reason at exactly 500 characters (boundary)", async () => {
    const app = await getApp();
    const id = await fullCycle(app);
    const reason = "x".repeat(500);

    const res = await request(app)
      .post(`/api/bounties/${id}/dispute`)
      .send({ contributor: CONTRIBUTOR, reason })
      .expect(200);

    expect(res.body.data.status).toBe("disputed");
    expect(res.body.data.disputeReason).toBe(reason);
    expect(res.body.data.disputedAt).toBeGreaterThan(0);
  });

  it("rejects a reason at 501 characters (beyond boundary)", async () => {
    const app = await getApp();
    const id = await fullCycle(app);

    const res = await request(app)
      .post(`/api/bounties/${id}/dispute`)
      .send({ contributor: CONTRIBUTOR, reason: "x".repeat(501) })
      .expect(400);

    expect(res.body.error).toBe("Validation failed");
    expect(res.body.details).toBeDefined();
    const reasonIssue = res.body.details.find(
      (d: { path: string[]; message: string }) =>
        d.path.includes("reason") && /500/i.test(d.message),
    );
    expect(reasonIssue).toBeDefined();
  });

  it("returns 400 when contributor address is invalid", async () => {
    const app = await getApp();
    const id = await fullCycle(app);

    const res = await request(app)
      .post(`/api/bounties/${id}/dispute`)
      .send({ contributor: "not-a-valid-address", reason: "Test reason." })
      .expect(400);

    expect(res.body.error).toMatch(/public key|Must be valid/i);
  });

  it("returns 400 for unknown bounty id", async () => {
    const app = await getApp();

    const res = await request(app)
      .post("/api/bounties/BNT-9999/dispute")
      .send({ contributor: CONTRIBUTOR, reason: "Bounty not found." })
      .expect(400);

    expect(res.body.error).toMatch(/not found/i);
  });

  it("logs dispute creation with a redacted request id and no exposed secrets", async () => {
    const app = await getApp();
    const { info, warn } = await captureLogs();
    const id = await fullCycle(app);
    const secret = "S" + "A".repeat(55);

    const res = await request(app)
      .post(`/api/bounties/${id}/dispute`)
      .set("X-Request-ID", "success-req-1")
      .send({ contributor: CONTRIBUTOR, reason: `Maintainer did not review. ${secret}` })
      .expect(200);

    expect(res.body.data.status).toBe("disputed");

    const created = findByMsg(info.mock.calls, "dispute_created");
    expect(created).toBeDefined();
    expect(created!.requestId).toMatch(REDACTED_ID);
    expect(created!.requestId).toBe(expectedRedactedId("success-req-1"));
    expect(created!.requestId).not.toBe("success-req-1");
    expect(created!.actor).toBe(CONTRIBUTOR);
    expect(created!.status).toBe("disputed");
    expect(created!.bountyId).toBe(id);
    // Stellar secrets in free-form reason text are scrubbed from logs (pino
    // value redaction), as are request IDs via redactReference.
    const scrubbedReason = redactStellarSecrets(created!.reason) as string;
    expect(scrubbedReason).toContain("[redacted-secret-key]");
    expect(scrubbedReason).not.toContain(secret);
    expect(warn.mock.calls).toHaveLength(0);
  });

  it("logs a rejected dispute with a redacted request id", async () => {
    const app = await getApp();
    const { info, warn } = await captureLogs();
    const id = await fullCycle(app);

    await request(app)
      .post(`/api/bounties/${id}/dispute`)
      .set("X-Request-ID", "reject-req-1")
      .send({ contributor: OTHER_ACCOUNT, reason: "Not my bounty." })
      .expect(400);

    const rejected = findByMsg(warn.mock.calls, "dispute_rejected");
    expect(rejected).toBeDefined();
    expect(rejected!.outcome).toBe("rejected");
    expect(rejected!.requestId).toMatch(REDACTED_ID);
    expect(rejected!.requestId).toBe(expectedRedactedId("reject-req-1"));
    expect(rejected!.requestId).not.toBe("reject-req-1");
    expect(rejected!.actor).toBe(OTHER_ACCOUNT);
  });

  it("logs a late dispute after the allowed window with a redacted request id", async () => {
    process.env.DISPUTE_CREATION_WINDOW_SECONDS = "60";
    const app = await getApp();
    const { warn } = await captureLogs();
    const id = await fullCycle(app);

    // Backdate the submission so the dispute window has elapsed.
    const records = JSON.parse(fs.readFileSync(storeFile, "utf8"));
    const bounty = records.find((r: { id: string }) => r.id === id);
    expect(bounty).toBeDefined();
    bounty.submittedAt = Math.floor(Date.now() / 1000) - 3600;
    fs.writeFileSync(storeFile, JSON.stringify(records, null, 2), "utf8");

    await request(app)
      .post(`/api/bounties/${id}/dispute`)
      .set("X-Request-ID", "late-req-1")
      .send({ contributor: CONTRIBUTOR, reason: "Too late." })
      .expect(400);

    const expired = findByMsg(warn.mock.calls, "dispute_window_expired");
    expect(expired).toBeDefined();
    expect(expired!.outcome).toBe("late_dispute");
    expect(expired!.requestId).toMatch(REDACTED_ID);
    expect(expired!.requestId).toBe(expectedRedactedId("late-req-1"));
    expect(expired!.requestId).not.toBe("late-req-1");
  });
});