import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONTRIBUTOR, MAINTAINER, validCreateBody } from "./fixtures";
import type { BountyRecord } from "../src/services/bountyStore";

let storeFile: string;

beforeEach(() => {
  storeFile = path.join(os.tmpdir(), `bounty-api-refund-edge-${randomUUID()}.json`);
  fs.writeFileSync(storeFile, "[]", "utf8");
  process.env.BOUNTY_STORE_PATH = storeFile;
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
    fs.unlinkSync(storeFile.replace(/\.json$/i, ".audit.json"));
  } catch {
    /* best-effort */
  }
});

async function getApp() {
  const { app } = await import("../src/app");
  return app;
}

async function createBounty(app: Awaited<ReturnType<typeof getApp>>): Promise<string> {
  const res = await request(app).post("/api/bounties").send(validCreateBody).expect(201);
  return res.body.data.id as string;
}

function refund(app: Awaited<ReturnType<typeof getApp>>, id: string, body: unknown) {
  return request(app).post(`/api/bounties/${id}/refund`).send(body as object);
}

describe("POST /api/bounties/:id/refund — signed envelope", () => {
  it("accepts the Stellar signature envelope fields (action, bountyId, timestamp)", async () => {
    const app = await getApp();
    const id = await createBounty(app);

    const res = await refund(app, id, {
      maintainer: MAINTAINER,
      transactionHash: "b".repeat(64),
      action: "refund",
      bountyId: id,
      timestamp: Math.floor(Date.now() / 1000),
    }).expect(200);

    expect(res.body.data.status).toBe("refunded");
    expect(res.body.data.refundedTxHash).toBe("b".repeat(64));
  });

  it("accepts the envelope together with expectedVersion", async () => {
    const app = await getApp();
    const id = await createBounty(app);
    const created = await request(app).get(`/api/bounties/${id}`).expect(200);

    const res = await refund(app, id, {
      maintainer: MAINTAINER,
      action: "refund",
      bountyId: id,
      timestamp: Math.floor(Date.now() / 1000),
      expectedVersion: created.body.data.version,
    }).expect(200);

    expect(res.body.data.status).toBe("refunded");
  });

  it("rejects an envelope whose action names a different transition", async () => {
    const app = await getApp();
    const id = await createBounty(app);

    const res = await refund(app, id, {
      maintainer: MAINTAINER,
      action: "release",
      bountyId: id,
      timestamp: Math.floor(Date.now() / 1000),
    }).expect(400);

    expect(res.body.code).toBe("BOUNTY_REFUND_INVALID_INPUT");
  });

  it("rejects an envelope whose bountyId does not match the route id", async () => {
    const app = await getApp();
    const id = await createBounty(app);

    const res = await refund(app, id, {
      maintainer: MAINTAINER,
      action: "refund",
      bountyId: "BNT-9999",
      timestamp: Math.floor(Date.now() / 1000),
    }).expect(400);

    expect(res.body.code).toBe("BOUNTY_REFUND_INVALID_INPUT");
  });

  it("rejects a non-numeric timestamp", async () => {
    const app = await getApp();
    const id = await createBounty(app);

    const res = await refund(app, id, {
      maintainer: MAINTAINER,
      action: "refund",
      bountyId: id,
      timestamp: "now",
    }).expect(400);

    expect(res.body.code).toBe("BOUNTY_REFUND_INVALID_INPUT");
  });
});

describe("POST /api/bounties/:id/refund — expectedVersion", () => {
  it("returns 409 BOUNTY_VERSION_CONFLICT when the version moved on", async () => {
    const app = await getApp();
    const id = await createBounty(app);
    const created = await request(app).get(`/api/bounties/${id}`).expect(200);
    const staleVersion = created.body.data.version as number;

    // An intervening transition bumps the version before the refund lands.
    await request(app)
      .post(`/api/bounties/${id}/extend-deadline`)
      .send({ maintainer: MAINTAINER, newDeadline: Math.floor(Date.now() / 1000) + 60 * 86400 })
      .expect(200);

    const res = await refund(app, id, {
      maintainer: MAINTAINER,
      expectedVersion: staleVersion,
    }).expect(409);

    expect(res.body.code).toBe("BOUNTY_VERSION_CONFLICT");
    expect(res.body.currentVersion).toBe(staleVersion + 1);
    expect(res.body.currentStatus).toBe("open");
  });

  it.each([0, -1, 1.5, "2", null])(
    "rejects invalid expectedVersion %p with 400",
    async (expectedVersion) => {
      const app = await getApp();
      const id = await createBounty(app);

      const res = await refund(app, id, { maintainer: MAINTAINER, expectedVersion }).expect(400);
      expect(res.body.code).toBe("BOUNTY_REFUND_INVALID_INPUT");
    }
  );
});

describe("POST /api/bounties/:id/refund — input validation", () => {
  it.each(["xyz", "a".repeat(63), "a".repeat(65), "g".repeat(64), 42, null])(
    "rejects invalid transactionHash %p with 400",
    async (transactionHash) => {
      const app = await getApp();
      const id = await createBounty(app);

      const res = await refund(app, id, { maintainer: MAINTAINER, transactionHash }).expect(400);
      expect(res.body.code).toBe("BOUNTY_REFUND_INVALID_INPUT");
    }
  );

  it("accepts an upper-case hex transactionHash", async () => {
    const app = await getApp();
    const id = await createBounty(app);

    const res = await refund(app, id, {
      maintainer: MAINTAINER,
      transactionHash: "A".repeat(64),
    }).expect(200);

    expect(res.body.data.refundedTxHash).toBe("A".repeat(64));
  });

  it("rejects a missing maintainer", async () => {
    const app = await getApp();
    const id = await createBounty(app);

    await refund(app, id, {}).expect(400);
  });

  it("rejects a malformed maintainer address", async () => {
    const app = await getApp();
    const id = await createBounty(app);

    const res = await refund(app, id, { maintainer: "not-a-stellar-key" }).expect(400);
    expect(res.body.code).toBe("BOUNTY_REFUND_INVALID_INPUT");
  });

  it("rejects unknown query parameters", async () => {
    const app = await getApp();
    const id = await createBounty(app);

    await request(app)
      .post(`/api/bounties/${id}/refund?foo=bar`)
      .send({ maintainer: MAINTAINER })
      .expect(400);
  });

  it("still rejects unknown body keys", async () => {
    const app = await getApp();
    const id = await createBounty(app);

    const res = await refund(app, id, {
      maintainer: MAINTAINER,
      unexpected: true,
    }).expect(400);

    expect(res.body.code).toBe("BOUNTY_REFUND_INVALID_INPUT");
  });
});

describe("POST /api/bounties/:id/refund — lifecycle edge states", () => {
  function seedRecord(record: Partial<BountyRecord> & { id: string }): void {
    const base: BountyRecord = {
      repo: "owner/repo-name",
      issueNumber: 99,
      title: "Seeded bounty title long enough",
      summary: "Summary text with at least twenty characters.",
      maintainer: MAINTAINER,
      tokenSymbol: "XLM",
      amount: 10,
      labels: [],
      status: "open",
      createdAt: 100,
      deadlineAt: Math.floor(Date.now() / 1000) + 86400,
      version: 1,
      events: [{ type: "created", timestamp: 100 }],
      ...record,
    } as BountyRecord;
    fs.writeFileSync(storeFile, JSON.stringify([base]), "utf8");
  }

  it("refunds a bounty whose deadline has passed (normalized to expired)", async () => {
    seedRecord({ id: "BNT-0001", deadlineAt: 1 });
    const app = await getApp();

    // Reading the bounty normalizes open+past-deadline to expired.
    const detail = await request(app).get("/api/bounties/BNT-0001").expect(200);
    expect(detail.body.data.status).toBe("expired");

    const res = await refund(app, "BNT-0001", { maintainer: MAINTAINER }).expect(200);
    expect(res.body.data.status).toBe("refunded");
  });

  it("refunds a reserved bounty (reservation does not block refund)", async () => {
    const app = await getApp();
    const id = await createBounty(app);

    await request(app)
      .post(`/api/bounties/${id}/reserve`)
      .send({ contributor: CONTRIBUTOR })
      .expect(200);

    const res = await refund(app, id, { maintainer: MAINTAINER }).expect(200);
    expect(res.body.data.status).toBe("refunded");
  });

  it("rejects refunding a released bounty as already finalized", async () => {
    const app = await getApp();
    const id = await createBounty(app);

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
    await request(app)
      .post(`/api/bounties/${id}/release`)
      .send({ maintainer: MAINTAINER })
      .expect(200);

    const res = await refund(app, id, { maintainer: MAINTAINER }).expect(400);
    expect(res.body.error).toMatch(/already finalized/i);
  });
});
