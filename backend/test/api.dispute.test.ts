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
  delete process.env.MAINTAINER_PUBLIC_KEY;
  vi.resetModules();
});

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.BOUNTY_STORE_PATH;
  delete process.env.STELLAR_AUTH_ENFORCED;
  delete process.env.MAINTAINER_PUBLIC_KEY;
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

    expect(JSON.stringify(res.body)).toMatch(/public key|Must be valid/i);
  });

  it("returns 400 for unknown bounty id", async () => {
    const app = await getApp();

    const res = await request(app)
      .post("/api/bounties/BNT-9999/dispute")
      .send({ contributor: CONTRIBUTOR, reason: "Bounty not found." })
      .expect(400);

    expect(res.body.error).toMatch(/not found/i);
  });

  it("accepts a rationale at the exact 500-character limit (including surrounding whitespace)", async () => {
    const app = await getApp();
    const id = await fullCycle(app);
    const maxReason = "a".repeat(500);

    const res = await request(app)
      .post(`/api/bounties/${id}/dispute`)
      .send({ contributor: CONTRIBUTOR, reason: `  ${maxReason}  ` })
      .expect(200);

    expect(res.body.data.status).toBe("disputed");
    expect(res.body.data.disputeReason).toBe(maxReason);
    expect(res.body.data.disputeReason).toHaveLength(500);
  });

  it("rejects a rationale exceeding 500 characters", async () => {
    const app = await getApp();
    const id = await fullCycle(app);

    await request(app)
      .post(`/api/bounties/${id}/dispute`)
      .send({ contributor: CONTRIBUTOR, reason: "a".repeat(501) })
      .expect(400);

    const checkRes = await request(app).get(`/api/bounties/${id}`).expect(200);
    expect(checkRes.body.data.status).toBe("submitted");
  });

  it("rejects a mismatched repository identity without changing the bounty", async () => {
    const app = await getApp();
    const id = await fullCycle(app);

    const res = await request(app)
      .post(`/api/bounties/${id}/dispute`)
      .send({
        contributor: CONTRIBUTOR,
        repo: "other-owner/other-repo",
        reason: "Repo mismatch test.",
      })
      .expect(400);

    expect(res.body.error).toMatch(/repository identity/i);

    const checkRes = await request(app).get(`/api/bounties/${id}`).expect(200);
    expect(checkRes.body.data.status).toBe("submitted");
  });

  it("accepts a dispute exactly at deadlineAt and rejects a late dispute after deadlineAt", async () => {
    const app = await getApp();
    const id = await fullCycle(app);

    const bountyRes = await request(app).get(`/api/bounties/${id}`).expect(200);
    const deadlineAt = bountyRes.body.data.deadlineAt as number;

    // Strictly after deadlineAt -> rejected as late dispute
    vi.spyOn(Date, "now").mockReturnValue((deadlineAt + 1) * 1000);
    const lateRes = await request(app)
      .post(`/api/bounties/${id}/dispute`)
      .send({ contributor: CONTRIBUTOR, reason: "Late dispute after deadline." })
      .expect(400);
    expect(lateRes.body.error).toMatch(/dispute window has expired/i);

    const stillSubmitted = await request(app).get(`/api/bounties/${id}`).expect(200);
    expect(stillSubmitted.body.data.status).toBe("submitted");

    // Exactly at deadlineAt -> allowed
    vi.spyOn(Date, "now").mockReturnValue(deadlineAt * 1000);
    const onTimeRes = await request(app)
      .post(`/api/bounties/${id}/dispute`)
      .send({ contributor: CONTRIBUTOR, reason: "Dispute at exact deadline." })
      .expect(200);
    expect(onTimeRes.body.data.status).toBe("disputed");
  });
});

describe("POST /api/bounties/:id/dispute with STELLAR_AUTH_ENFORCED=true", () => {
  function signPayload(keypair: Keypair, payload: unknown): string {
    return keypair.sign(Buffer.from(JSON.stringify(payload), "utf8")).toString("base64");
  }

  async function setupSignedSubmittedBounty(
    app: Express.Application,
    maintainerKeypair: Keypair,
    contributorKeypair: Keypair,
  ): Promise<string> {
    const createBody = {
      ...validCreateBody,
      maintainer: maintainerKeypair.publicKey(),
    };
    const createSig = signPayload(maintainerKeypair, {
      repo: createBody.repo,
      issueNumber: createBody.issueNumber,
      amount: createBody.amount,
      tokenSymbol: createBody.tokenSymbol,
      deadline: createBody.deadlineDays,
    });

    const created = await request(app)
      .post("/api/bounties")
      .set("x-stellar-public-key", maintainerKeypair.publicKey())
      .set("x-stellar-signature", createSig)
      .send(createBody)
      .expect(201);

    const id = created.body.data.id as string;

    await request(app)
      .post(`/api/bounties/${id}/reserve`)
      .send({ contributor: contributorKeypair.publicKey() })
      .expect(200);

    await request(app)
      .post(`/api/bounties/${id}/submit`)
      .send({
        contributor: contributorKeypair.publicKey(),
        submissionUrl: "https://github.com/owner/repo-name/pull/1",
      })
      .expect(200);

    return id;
  }

  it("allows the signed contributor to dispute even though contributor is not in MAINTAINER_PUBLIC_KEY", async () => {
    const maintainerKeypair = Keypair.random();
    const contributorKeypair = Keypair.random();
    process.env.STELLAR_AUTH_ENFORCED = "true";
    process.env.MAINTAINER_PUBLIC_KEY = maintainerKeypair.publicKey();

    const app = await getApp();
    const id = await setupSignedSubmittedBounty(app, maintainerKeypair, contributorKeypair);

    const timestamp = Math.floor(Date.now() / 1000);
    const body = {
      action: "dispute",
      bountyId: id,
      timestamp,
      contributor: contributorKeypair.publicKey(),
      repo: validCreateBody.repo,
      reason: "a".repeat(500),
    };
    const signature = signPayload(contributorKeypair, body);

    const res = await request(app)
      .post(`/api/bounties/${id}/dispute`)
      .set("x-stellar-public-key", contributorKeypair.publicKey())
      .set("x-stellar-signature", signature)
      .send(body)
      .expect(200);

    expect(res.body.data.status).toBe("disputed");
    expect(res.body.data.disputeReason).toHaveLength(500);
  });

  it("rejects unsigned requests with 401 and leaves bounty unchanged", async () => {
    const maintainerKeypair = Keypair.random();
    const contributorKeypair = Keypair.random();
    process.env.STELLAR_AUTH_ENFORCED = "true";
    process.env.MAINTAINER_PUBLIC_KEY = maintainerKeypair.publicKey();

    const app = await getApp();
    const id = await setupSignedSubmittedBounty(app, maintainerKeypair, contributorKeypair);

    await request(app)
      .post(`/api/bounties/${id}/dispute`)
      .send({
        action: "dispute",
        bountyId: id,
        timestamp: Math.floor(Date.now() / 1000),
        contributor: contributorKeypair.publicKey(),
        reason: "Unsigned attempt.",
      })
      .expect(401);

    const checkRes = await request(app).get(`/api/bounties/${id}`).expect(200);
    expect(checkRes.body.data.status).toBe("submitted");
  });

  it("rejects maintainer-signed and third-party-signed dispute requests", async () => {
    const maintainerKeypair = Keypair.random();
    const contributorKeypair = Keypair.random();
    const thirdPartyKeypair = Keypair.random();
    process.env.STELLAR_AUTH_ENFORCED = "true";
    process.env.MAINTAINER_PUBLIC_KEY = maintainerKeypair.publicKey();

    const app = await getApp();
    const id = await setupSignedSubmittedBounty(app, maintainerKeypair, contributorKeypair);
    const timestamp = Math.floor(Date.now() / 1000);

    // Maintainer trying to dispute on behalf of contributor -> 401 (body.contributor !== signer)
    const maintainerSpoofBody = {
      action: "dispute",
      bountyId: id,
      timestamp,
      contributor: contributorKeypair.publicKey(),
      reason: "Maintainer spoofing contributor.",
    };
    await request(app)
      .post(`/api/bounties/${id}/dispute`)
      .set("x-stellar-public-key", maintainerKeypair.publicKey())
      .set("x-stellar-signature", signPayload(maintainerKeypair, maintainerSpoofBody))
      .send(maintainerSpoofBody)
      .expect(401);

    // Maintainer passing own key as contributor -> 403 (role is not stored contributor)
    const maintainerSelfBody = {
      action: "dispute",
      bountyId: id,
      timestamp,
      contributor: maintainerKeypair.publicKey(),
      reason: "Maintainer acting as contributor.",
    };
    await request(app)
      .post(`/api/bounties/${id}/dispute`)
      .set("x-stellar-public-key", maintainerKeypair.publicKey())
      .set("x-stellar-signature", signPayload(maintainerKeypair, maintainerSelfBody))
      .send(maintainerSelfBody)
      .expect(403);

    // Third party passing own key -> 403
    const thirdPartyBody = {
      action: "dispute",
      bountyId: id,
      timestamp,
      contributor: thirdPartyKeypair.publicKey(),
      reason: "Third party dispute.",
    };
    await request(app)
      .post(`/api/bounties/${id}/dispute`)
      .set("x-stellar-public-key", thirdPartyKeypair.publicKey())
      .set("x-stellar-signature", signPayload(thirdPartyKeypair, thirdPartyBody))
      .send(thirdPartyBody)
      .expect(403);

    const checkRes = await request(app).get(`/api/bounties/${id}`).expect(200);
    expect(checkRes.body.data.status).toBe("submitted");
  });

  it("rejects mismatched repository identity with 403 when signed by contributor", async () => {
    const maintainerKeypair = Keypair.random();
    const contributorKeypair = Keypair.random();
    process.env.STELLAR_AUTH_ENFORCED = "true";
    process.env.MAINTAINER_PUBLIC_KEY = maintainerKeypair.publicKey();

    const app = await getApp();
    const id = await setupSignedSubmittedBounty(app, maintainerKeypair, contributorKeypair);

    const body = {
      action: "dispute",
      bountyId: id,
      timestamp: Math.floor(Date.now() / 1000),
      contributor: contributorKeypair.publicKey(),
      repo: "wrong-owner/wrong-repo",
      reason: "Wrong repo.",
    };
    await request(app)
      .post(`/api/bounties/${id}/dispute`)
      .set("x-stellar-public-key", contributorKeypair.publicKey())
      .set("x-stellar-signature", signPayload(contributorKeypair, body))
      .send(body)
      .expect(403);

    const checkRes = await request(app).get(`/api/bounties/${id}`).expect(200);
    expect(checkRes.body.data.status).toBe("submitted");
  });
});