import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONTRIBUTOR, MAINTAINER, validCreateBody } from "./fixtures";

let storeFile: string;
let infoSpy: ReturnType<typeof vi.spyOn>;
let warnSpy: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
  storeFile = path.join(os.tmpdir(), `bounty-api-resolve-${randomUUID()}.json`);
  fs.writeFileSync(storeFile, "[]", "utf8");
  process.env.BOUNTY_STORE_PATH = storeFile;
  process.env.ARBITER_ADDRESS = MAINTAINER;
  process.env.NODE_ENV = "test";
  vi.resetModules();

  const { logger } = await import("../src/logger");
  infoSpy = vi.spyOn(logger, "info");
  warnSpy = vi.spyOn(logger, "warn");
});

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.BOUNTY_STORE_PATH;
  delete process.env.ARBITER_ADDRESS;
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

async function seedDisputedBounty(app: Express.Application): Promise<string> {
  const created = await request(app).post("/api/bounties").send(validCreateBody).expect(201);
  const id = created.body.data.id as string;
  await request(app)
    .post(`/api/bounties/${id}/reserve`)
    .send({ contributor: CONTRIBUTOR })
    .expect(200);
  await request(app)
    .post(`/api/bounties/${id}/submit`)
    .send({
      contributor: CONTRIBUTOR,
      submissionUrl: "https://github.com/owner/repo/pull/1",
    })
    .expect(200);
  await request(app)
    .post(`/api/bounties/${id}/dispute`)
    .send({ contributor: CONTRIBUTOR, reason: "Resolution logging test." })
    .expect(200);
  return id;
}

function loggedFields(
  spy: ReturnType<typeof vi.spyOn>,
  eventName: string,
): Record<string, unknown> | undefined {
  const call = spy.mock.calls.find(([, message]) => message === eventName);
  return call?.[0] as Record<string, unknown> | undefined;
}

describe("POST /api/bounties/:id/resolve-dispute observability", () => {
  it("logs the final decision and payee with a redacted request reference", async () => {
    const app = await getApp();
    const id = await seedDisputedBounty(app);
    const requestId = "resolve-success-request";

    await request(app)
      .post(`/api/bounties/${id}/resolve-dispute`)
      .set("X-Request-ID", requestId)
      .set("X-Stellar-Signature", "signature-must-not-be-logged")
      .send({
        arbiter: MAINTAINER,
        release: true,
        transactionHash: "a".repeat(64),
      })
      .expect(200);

    const outcome = loggedFields(infoSpy, "dispute_resolution_succeeded");
    expect(outcome).toMatchObject({
      bountyId: id,
      decision: "release",
      finalStatus: "released",
      payee: CONTRIBUTOR,
      payeeRole: "contributor",
      requestRef: expect.stringMatching(/^sha256:[0-9a-f]{16}$/),
    });
    expect(JSON.stringify(outcome)).not.toContain(requestId);
    expect(JSON.stringify(outcome)).not.toContain("signature-must-not-be-logged");
    expect(JSON.stringify(outcome)).not.toContain("a".repeat(64));
  });

  it("logs a rejected request without logging request secrets", async () => {
    const app = await getApp();
    const id = await seedDisputedBounty(app);
    const requestId = "resolve-rejected-request";

    await request(app)
      .post(`/api/bounties/${id}/resolve-dispute`)
      .set("X-Request-ID", requestId)
      .send({ arbiter: CONTRIBUTOR, release: true })
      .expect(400);

    expect(loggedFields(warnSpy, "dispute_resolution_rejected")).toMatchObject({
      bountyId: id,
      decision: "release",
      outcome: "rejected",
      requestRef: expect.stringMatching(/^sha256:[0-9a-f]{16}$/),
    });
    expect(JSON.stringify(warnSpy.mock.calls)).not.toContain(requestId);
  });

  it("records both concurrent conflicting requests and the single final decision", async () => {
    const app = await getApp();
    const id = await seedDisputedBounty(app);
    const requests = [
      request(app)
        .post(`/api/bounties/${id}/resolve-dispute`)
        .set("X-Request-ID", "resolve-conflict-release")
        .send({ arbiter: MAINTAINER, release: true }),
      request(app)
        .post(`/api/bounties/${id}/resolve-dispute`)
        .set("X-Request-ID", "resolve-conflict-refund")
        .send({ arbiter: MAINTAINER, release: false }),
    ];

    const responses = await Promise.all(requests);

    expect(responses.map((response) => response.status).sort()).toEqual([200, 400]);
    const success = loggedFields(infoSpy, "dispute_resolution_succeeded");
    expect(success).toMatchObject({
      bountyId: id,
      finalStatus: expect.stringMatching(/^(released|refunded)$/),
      payee: expect.stringMatching(/^G[A-Z2-7]{55}$/),
      requestRef: expect.stringMatching(/^sha256:[0-9a-f]{16}$/),
    });
    expect(success?.decision).toBe(success?.finalStatus === "released" ? "release" : "refund");
    expect(success?.payee).toBe(
      success?.finalStatus === "released" ? CONTRIBUTOR : MAINTAINER,
    );
    const conflict = loggedFields(warnSpy, "dispute_resolution_conflict");
    expect(conflict).toMatchObject({
      bountyId: id,
      outcome: "conflict",
      requestRef: expect.stringMatching(/^sha256:[0-9a-f]{16}$/),
    });

    expect(success?.requestRef).not.toBe(conflict?.requestRef);
    const outcomeCalls = [success, conflict];
    expect(JSON.stringify(outcomeCalls)).not.toContain("resolve-conflict-release");
    expect(JSON.stringify(outcomeCalls)).not.toContain("resolve-conflict-refund");
  });
});
