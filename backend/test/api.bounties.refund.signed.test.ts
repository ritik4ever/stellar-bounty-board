import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { Keypair } from "@stellar/stellar-sdk";
import type { Application } from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BountyRecord } from "../src/services/bountyStore";

const signingKeypair = Keypair.random();
const maintainerKey = signingKeypair.publicKey();
const outsiderKeypair = Keypair.random();

let storeFile: string;
let originalNodeEnv: string | undefined;

const BOUNTY_ID = "BNT-0001";

function seedBounty(): void {
  const record: BountyRecord = {
    id: BOUNTY_ID,
    repo: "owner/repo-name",
    issueNumber: 99,
    title: "Signed refund target bounty title",
    summary: "Summary text with at least twenty characters.",
    maintainer: maintainerKey,
    tokenSymbol: "XLM",
    amount: 10,
    labels: [],
    status: "open",
    createdAt: 100,
    deadlineAt: Math.floor(Date.now() / 1000) + 86400,
    version: 1,
    events: [{ type: "created", timestamp: 100 }],
  };
  fs.writeFileSync(storeFile, JSON.stringify([record]), "utf8");
}

function refundPayload(overrides: Record<string, unknown> = {}) {
  return {
    maintainer: maintainerKey,
    transactionHash: "b".repeat(64),
    action: "refund",
    bountyId: BOUNTY_ID,
    timestamp: Math.floor(Date.now() / 1000),
    ...overrides,
  };
}

function signPayload(keypair: Keypair, payload: unknown): string {
  return keypair.sign(Buffer.from(JSON.stringify(payload), "utf8")).toString("base64");
}

function signedRefund(
  app: Application,
  payload: Record<string, unknown>,
  keypair: Keypair = signingKeypair
) {
  return request(app)
    .post(`/api/bounties/${BOUNTY_ID}/refund`)
    .set("X-Stellar-Public-Key", keypair.publicKey())
    .set("X-Stellar-Signature", signPayload(keypair, payload))
    .send(payload);
}

beforeEach(() => {
  originalNodeEnv = process.env.NODE_ENV;
  storeFile = path.join(os.tmpdir(), `bounty-api-refund-signed-${randomUUID()}.json`);
  fs.writeFileSync(storeFile, "[]", "utf8");
  seedBounty();
  process.env.BOUNTY_STORE_PATH = storeFile;
  process.env.NODE_ENV = "production";
  process.env.MAINTAINER_PUBLIC_KEY = maintainerKey;
  vi.resetModules();
});

afterEach(() => {
  delete process.env.BOUNTY_STORE_PATH;
  delete process.env.MAINTAINER_PUBLIC_KEY;
  delete process.env.MAINTAINER_PUBLIC_KEYS;
  if (originalNodeEnv === undefined) {
    delete process.env.NODE_ENV;
  } else {
    process.env.NODE_ENV = originalNodeEnv;
  }
  try {
    fs.unlinkSync(storeFile);
  } catch {
    /* best-effort */
  }
  try {
    fs.unlinkSync(storeFile.replace(/\.json$/i, ".audit.json"));
  } catch {
    /* best-effort */
  }
});

async function getApp() {
  const { app } = await import("../src/app");
  return app;
}

describe("POST /api/bounties/:id/refund — Stellar authority (auth enforced)", () => {
  it("refunds when the maintainer-signed envelope verifies", async () => {
    const app = await getApp();
    const payload = refundPayload();

    const res = await signedRefund(app, payload).expect(200);

    expect(res.body.data.status).toBe("refunded");
    expect(res.body.data.refundedTxHash).toBe("b".repeat(64));
  });

  it("returns 401 when signature headers are missing", async () => {
    const app = await getApp();

    const res = await request(app)
      .post(`/api/bounties/${BOUNTY_ID}/refund`)
      .send(refundPayload())
      .expect(401);

    expect(res.body.error).toMatch(/missing.*x-stellar-signature/i);
  });

  it("returns 401 when the envelope fields are absent", async () => {
    const app = await getApp();
    const payload = { maintainer: maintainerKey };

    const res = await request(app)
      .post(`/api/bounties/${BOUNTY_ID}/refund`)
      .set("X-Stellar-Public-Key", maintainerKey)
      .set("X-Stellar-Signature", signPayload(signingKeypair, payload))
      .send(payload)
      .expect(401);

    expect(res.body.error).toMatch(/action/i);
  });

  it("returns 401 for a signature from a key outside the maintainer allowlist", async () => {
    const app = await getApp();
    const payload = refundPayload({ maintainer: outsiderKeypair.publicKey() });

    await signedRefund(app, payload, outsiderKeypair).expect(401);
  });

  it("returns 401 when body.maintainer differs from the signer", async () => {
    const app = await getApp();
    const payload = refundPayload({ maintainer: outsiderKeypair.publicKey() });

    const res = await request(app)
      .post(`/api/bounties/${BOUNTY_ID}/refund`)
      .set("X-Stellar-Public-Key", maintainerKey)
      .set("X-Stellar-Signature", signPayload(signingKeypair, payload))
      .send(payload)
      .expect(401);

    expect(res.body.error).toMatch(/maintainer.*match.*signer/i);
  });

  it("returns 403 when an allowlisted signer is not the bounty's stored maintainer", async () => {
    const app = await getApp();
    const otherMaintainer = Keypair.random();
    process.env.MAINTAINER_PUBLIC_KEYS = `${maintainerKey},${otherMaintainer.publicKey()}`;

    const payload = refundPayload({ maintainer: otherMaintainer.publicKey() });
    const res = await request(app)
      .post(`/api/bounties/${BOUNTY_ID}/refund`)
      .set("X-Stellar-Public-Key", otherMaintainer.publicKey())
      .set("X-Stellar-Signature", signPayload(otherMaintainer, payload))
      .send(payload)
      .expect(403);

    expect(res.body.error).toMatch(/does not match stored bounty maintainer/i);
  });

  it("returns 401 on replay of an already-processed signature", async () => {
    const app = await getApp();
    const payload = refundPayload();

    await signedRefund(app, payload).expect(200);

    // Re-seed so the second attempt reaches auth rather than failing on state.
    seedBounty();
    const res = await signedRefund(app, payload).expect(401);
    expect(res.body.error).toMatch(/replay/i);
  });

  it("returns 401 for a stale timestamp", async () => {
    const app = await getApp();
    const payload = refundPayload({ timestamp: Math.floor(Date.now() / 1000) - 120 });

    const res = await signedRefund(app, payload).expect(401);
    expect(res.body.error).toMatch(/timestamp/i);
  });

  it("rejects a correctly-signed payload whose action names another transition", async () => {
    const app = await getApp();
    const payload = refundPayload({ action: "release" });

    // The signature is valid, so auth passes; schema validation must still
    // refuse to treat a release authorization as a refund.
    const res = await signedRefund(app, payload).expect(400);
    expect(res.body.code).toBe("BOUNTY_REFUND_INVALID_INPUT");
  });
});
