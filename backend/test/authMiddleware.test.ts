import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { Keypair } from "@stellar/stellar-sdk";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let storeFile: string;
let rateLimitStoreFile: string;
let originalCreateRateLimit: string | undefined;
const signingKeypair = Keypair.random();
const validMaintainerPublicKey = signingKeypair.publicKey();

const mismatchedKeypair = Keypair.random();

beforeEach(() => {
  originalCreateRateLimit = process.env.RATE_LIMIT_CREATE_MAX;
  storeFile = path.join(os.tmpdir(), `bounty-auth-${randomUUID()}.json`);
  fs.writeFileSync(storeFile, "[]", "utf8");
  // NODE_ENV=production activates maintainerLimiter, which otherwise shares
  // one rate-limit file across the whole tmpdir and accumulates across runs.
  rateLimitStoreFile = path.join(os.tmpdir(), `maintainer-rate-limit-${randomUUID()}.json`);
  process.env.MAINTAINER_RATE_LIMIT_STORE_PATH = rateLimitStoreFile;
  process.env.BOUNTY_STORE_PATH = storeFile;
  process.env.NODE_ENV = "production";
  process.env.MAINTAINER_PUBLIC_KEY = validMaintainerPublicKey;
  process.env.RATE_LIMIT_CREATE_MAX = "100";
  vi.resetModules();
});

afterEach(() => {
  delete process.env.BOUNTY_STORE_PATH;
  delete process.env.MAINTAINER_RATE_LIMIT_STORE_PATH;
  delete process.env.NODE_ENV;
  delete process.env.MAINTAINER_PUBLIC_KEY;
  if (originalCreateRateLimit === undefined) {
    delete process.env.RATE_LIMIT_CREATE_MAX;
  } else {
    process.env.RATE_LIMIT_CREATE_MAX = originalCreateRateLimit;
  }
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
  try {
    fs.unlinkSync(rateLimitStoreFile);
  } catch {
    /* best-effort */
  }
});

async function getApp() {
  const { app } = await import("../src/app");
  return app;
}

function signPayload(keypair: Keypair, payload: unknown): string {
  const message = Buffer.from(JSON.stringify(payload), "utf8");
  return keypair.sign(message).toString("base64");
}

function bountyCreationCanonical(body: {
  repo: string;
  issueNumber: number;
  amount: number;
  tokenSymbol: string;
  deadlineDays: number;
}) {
  return {
    repo: body.repo,
    issueNumber: body.issueNumber,
    amount: body.amount,
    tokenSymbol: body.tokenSymbol,
    deadline: body.deadlineDays,
  };
}

const baseCreateBody = {
  repo: "owner/repo",
  issueNumber: 123,
  title: "Test bounty",
  summary: "Add test coverage to ensure auth middleware rejects unsigned requests.",
  maintainer: validMaintainerPublicKey,
  tokenSymbol: "XLM",
  amount: 10,
  deadlineDays: 14,
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function createSignedBounty(app: any) {
  const canonical = bountyCreationCanonical(baseCreateBody);
  const signature = signPayload(signingKeypair, canonical);
  const { body } = await request(app)
    .post("/api/bounties")
    .set("X-Stellar-Public-Key", validMaintainerPublicKey)
    .set("X-Stellar-Signature", signature)
    .send({ ...baseCreateBody, maintainer: validMaintainerPublicKey })
    .expect(201);
  return body.data.id as string;
}

/**
 * Seeds a bounty already in `submitted` state directly into the store. The
 * reserve→submit flow validates the PR against the live GitHub API, which is
 * unavailable in tests; release only needs the stored state.
 */
function seedSubmittedBounty(): string {
  const id = "BNT-9371";
  const now = Math.floor(Date.now() / 1000);
  const record = {
    id,
    repo: "owner/repo",
    issueNumber: 371,
    title: "Signed release target bounty",
    summary: "A submitted bounty used to verify signed release authorization.",
    maintainer: validMaintainerPublicKey,
    contributor: validMaintainerPublicKey,
    tokenSymbol: "XLM",
    amount: 10,
    labels: [],
    status: "submitted",
    createdAt: now - 60,
    deadlineAt: now + 86400,
    reservedAt: now - 30,
    submittedAt: now,
    submissionUrl: "https://github.com/owner/repo/pull/371",
    version: 3,
    events: [
      { type: "created", timestamp: now - 60, actor: validMaintainerPublicKey },
      { type: "reserved", timestamp: now - 30, actor: validMaintainerPublicKey },
      { type: "submitted", timestamp: now, actor: validMaintainerPublicKey },
    ],
  };
  fs.writeFileSync(storeFile, JSON.stringify([record]), "utf8");
  return id;
}

describe("POST /api/bounties — Stellar signature requirement (#366)", () => {
  it("returns 401 when x-stellar-signature header is missing", async () => {
    const app = await getApp();
    const res = await request(app)
      .post("/api/bounties")
      .set("X-Stellar-Public-Key", validMaintainerPublicKey)
      .send(baseCreateBody)
      .expect(401);
    expect(res.body.error).toMatch(/missing.*x-stellar-signature/i);
  });

  it("returns 401 when x-stellar-public-key header is missing", async () => {
    const app = await getApp();
    const signature = signPayload(signingKeypair, bountyCreationCanonical(baseCreateBody));

    const res = await request(app)
      .post("/api/bounties")
      .set("X-Stellar-Signature", signature)
      .send(baseCreateBody)
      .expect(401);

    expect(res.body.error).toMatch(/missing.*x-stellar-public-key/i);
  });

  it("fails closed when no maintainer allowlist is configured", async () => {
    delete process.env.MAINTAINER_PUBLIC_KEY;
    const app = await getApp();
    const signature = signPayload(signingKeypair, bountyCreationCanonical(baseCreateBody));

    const res = await request(app)
      .post("/api/bounties")
      .set("X-Stellar-Public-Key", validMaintainerPublicKey)
      .set("X-Stellar-Signature", signature)
      .send(baseCreateBody)
      .expect(500);

    expect(res.body.error).toMatch(/configuration is missing/i);
    const list = await request(app).get("/api/bounties").expect(200);
    expect(list.body.total).toBe(0);
  });

  it("returns 401 when signature is signed by a key that does not match maintainer", async () => {
    const app = await getApp();
    const canonical = bountyCreationCanonical(baseCreateBody);
    // Signed by mismatchedKeypair, but maintainer in body is validMaintainerPublicKey
    const signature = signPayload(mismatchedKeypair, canonical);
    const res = await request(app)
      .post("/api/bounties")
      .set("X-Stellar-Public-Key", validMaintainerPublicKey)
      .set("X-Stellar-Signature", signature)
      .send(baseCreateBody)
      .expect(401);
    expect(res.body.error).toMatch(/invalid.*signature|signer.*maintainer/i);
  });

  it("rejects a request whose body maintainer differs from the signed caller", async () => {
    const app = await getApp();
    const body = { ...baseCreateBody, maintainer: mismatchedKeypair.publicKey() };
    const signature = signPayload(signingKeypair, bountyCreationCanonical(body));

    const res = await request(app)
      .post("/api/bounties")
      .set("X-Stellar-Public-Key", validMaintainerPublicKey)
      .set("X-Stellar-Signature", signature)
      .send(body)
      .expect(401);

    expect(res.body.error).toMatch(/maintainer.*match.*signer/i);
  });

  it("creates bounty when signer public key matches maintainer address", async () => {
    const app = await getApp();
    const canonical = bountyCreationCanonical(baseCreateBody);
    const signature = signPayload(signingKeypair, canonical);
    const res = await request(app)
      .post("/api/bounties")
      .set("X-Stellar-Public-Key", validMaintainerPublicKey)
      .set("X-Stellar-Signature", signature)
      .send(baseCreateBody)
      .expect(201);
    expect(res.body.data.status).toBe("open");
    expect(res.body.data.maintainer).toBe(validMaintainerPublicKey);
  });

  it("rejects a valid signature from a wallet outside the configured maintainer allowlist", async () => {
    const app = await getApp();
    const body = { ...baseCreateBody, maintainer: mismatchedKeypair.publicKey() };
    const signature = signPayload(mismatchedKeypair, bountyCreationCanonical(body));

    await request(app)
      .post("/api/bounties")
      .set("X-Stellar-Public-Key", mismatchedKeypair.publicKey())
      .set("X-Stellar-Signature", signature)
      .send(body)
      .expect(401);

    const list = await request(app).get("/api/bounties").expect(200);
    expect(list.body.total).toBe(0);
  });

  it.each([
    ["repository", { repo: "other/repo" }],
    ["issue number", { issueNumber: 124 }],
    ["token", { tokenSymbol: "USDC" }],
  ])("rejects a signed request whose %s differs from the authorized payload", async (_field, change) => {
    const app = await getApp();
    const signature = signPayload(signingKeypair, bountyCreationCanonical(baseCreateBody));

    await request(app)
      .post("/api/bounties")
      .set("X-Stellar-Public-Key", validMaintainerPublicKey)
      .set("X-Stellar-Signature", signature)
      .send({ ...baseCreateBody, ...change })
      .expect(401);

    const list = await request(app).get("/api/bounties").expect(200);
    expect(list.body.total).toBe(0);
  });

  it("authenticates before replaying a successful create idempotency key", async () => {
    const app = await getApp();
    const key = `authorized-create-${randomUUID()}`;
    const signature = signPayload(signingKeypair, bountyCreationCanonical(baseCreateBody));

    const first = await request(app)
      .post("/api/bounties")
      .set("Idempotency-Key", key)
      .set("X-Stellar-Public-Key", validMaintainerPublicKey)
      .set("X-Stellar-Signature", signature)
      .send(baseCreateBody)
      .expect(201);

    await request(app)
      .post("/api/bounties")
      .set("Idempotency-Key", key)
      .send(baseCreateBody)
      .expect(401);

    const list = await request(app).get("/api/bounties").expect(200);
    expect(list.body.total).toBe(1);
    expect(list.body.data[0].id).toBe(first.body.data.id);
  });
});

describe("Stellar auth middleware — release/refund routes", () => {
  it("returns 401 when Stellar signature headers are missing on release", async () => {
    const app = await getApp();
    const id = await createSignedBounty(app);

    const res = await request(app)
      .post(`/api/bounties/${id}/release`)
      .send({ maintainer: validMaintainerPublicKey, transactionHash: "a".repeat(64) })
      .expect(401);

    expect(res.body.error).toMatch(/missing.*signature|unauthorized/i);
  });

  it("allows release when Stellar payload is signed by the configured maintainer key", async () => {
    const app = await getApp();
    const id = seedSubmittedBounty();

    const payload = {
      maintainer: validMaintainerPublicKey,
      transactionHash: "a".repeat(64),
      action: "release",
      bountyId: id,
      timestamp: Math.floor(Date.now() / 1000),
    };
    const signature = signPayload(signingKeypair, payload);

    const res = await request(app)
      .post(`/api/bounties/${id}/release`)
      .set("X-Stellar-Public-Key", validMaintainerPublicKey)
      .set("X-Stellar-Signature", signature)
      .send(payload)
      .expect(200);

    expect(res.body.data.status).toBe("released");
  });

  it("rejects release when timestamp is too old (stale)", async () => {
    const app = await getApp();
    const id = seedSubmittedBounty();

    const payload = {
      maintainer: validMaintainerPublicKey,
      transactionHash: "a".repeat(64),
      action: "release",
      bountyId: id,
      timestamp: Math.floor(Date.now() / 1000) - 70, // 70 seconds old (stale)
    };
    const signature = signPayload(signingKeypair, payload);

    const res = await request(app)
      .post(`/api/bounties/${id}/release`)
      .set("X-Stellar-Public-Key", validMaintainerPublicKey)
      .set("X-Stellar-Signature", signature)
      .send(payload)
      .expect(401);

    expect(res.body.error).toMatch(/timestamp.*expired/i);
  });

  it("rejects release when request is replayed (nonce deduplication)", async () => {
    const app = await getApp();
    const id = seedSubmittedBounty();

    const payload = {
      maintainer: validMaintainerPublicKey,
      transactionHash: "a".repeat(64),
      action: "release",
      bountyId: id,
      timestamp: Math.floor(Date.now() / 1000),
    };
    const signature = signPayload(signingKeypair, payload);

    // First attempt succeeds
    await request(app)
      .post(`/api/bounties/${id}/release`)
      .set("X-Stellar-Public-Key", validMaintainerPublicKey)
      .set("X-Stellar-Signature", signature)
      .send(payload)
      .expect(200);

    // Second attempt (replay) fails
    const res = await request(app)
      .post(`/api/bounties/${id}/release`)
      .set("X-Stellar-Public-Key", validMaintainerPublicKey)
      .set("X-Stellar-Signature", signature)
      .send(payload)
      .expect(401);

    expect(res.body.error).toMatch(/replay.*detected/i);
  });
});
