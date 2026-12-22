import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ISSUE_A = {
  number: 42,
  title: "Fix the login redirect",
  labels: [{ name: "bug" }],
  body: "First paragraph.\n\nDetails.",
};

function makeResponse(
  body: unknown,
  options: { status?: number; headers?: Record<string, string> } = {}
) {
  const status = options.status ?? 200;
  const headers = options.headers ?? {};
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (key: string) => headers[key.toLowerCase()] ?? null,
    },
    json: async () => body,
  };
}

let storeFile: string;
let originalFetch: typeof globalThis.fetch;

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-22T00:00:00.000Z"));
  originalFetch = globalThis.fetch;
  storeFile = path.join(os.tmpdir(), `open-issues-obs-${randomUUID()}.json`);
  fs.writeFileSync(storeFile, "[]", "utf8");
  process.env.BOUNTY_STORE_PATH = storeFile;
  process.env.NODE_ENV = "test";
  delete process.env.OPEN_ISSUES_REPO;
  delete process.env.OPEN_ISSUES_CACHE_TTL_MS;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete process.env.BOUNTY_STORE_PATH;
  delete process.env.GITHUB_TOKEN;
  delete process.env.OPEN_ISSUES_REPO;
  delete process.env.OPEN_ISSUES_CACHE_TTL_MS;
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

async function captureLogger() {
  const { logger } = await import("../src/logger");
  const info = vi.spyOn(logger, "info").mockImplementation((() => logger) as never);
  const warn = vi.spyOn(logger, "warn").mockImplementation((() => logger) as never);
  const error = vi.spyOn(logger, "error").mockImplementation((() => logger) as never);
  return { info, warn, error };
}

function findLog(
  spy: ReturnType<typeof vi.spyOn>,
  event: string
): Record<string, unknown> | undefined {
  for (const call of spy.mock.calls) {
    const fields = call[0] as Record<string, unknown>;
    if (fields && fields.event === event) return fields;
  }
  return undefined;
}

describe("open issues observability (#1863)", () => {
  it("logs success with repo, issue numbers, 10-minute cache metadata, and redacted request id", async () => {
    process.env.GITHUB_TOKEN = "ghp_supersecrettoken";
    const logs = await captureLogger();
    const fetchMock = vi.fn().mockResolvedValue(makeResponse([ISSUE_A]));
    (globalThis as any).fetch = fetchMock;

    const { listOpenIssues } = await import("../src/services/openIssues");
    const result = await listOpenIssues({ requestId: "raw-request-id-secret" });

    expect(result).toHaveLength(1);
    const success = findLog(logs.info, "open_issues_fetch_success");
    expect(success).toBeDefined();
    expect(success?.repo).toBe("ritik4ever/stellar-bounty-board");
    expect(success?.issueNumbers).toEqual([42]);
    expect(success?.issueCount).toBe(1);
    expect(success?.cacheStatus).toBe("miss");
    expect(success?.cacheTtlMs).toBe(600_000);
    expect(success?.cacheTtlMinutes).toBe(10);
    expect(String(success?.requestId)).toMatch(/^sha256:[0-9a-f]{16}$/);
    expect(String(success?.requestId)).not.toContain("raw-request-id-secret");

    const serializedLogs = JSON.stringify([...logs.info.mock.calls, ...logs.warn.mock.calls]);
    expect(serializedLogs).not.toContain("ghp_supersecrettoken");
    expect(serializedLogs).not.toContain("raw-request-id-secret");
  });

  it("logs a cache hit with cache status and does not refetch", async () => {
    const logs = await captureLogger();
    const fetchMock = vi.fn().mockResolvedValue(makeResponse([ISSUE_A]));
    (globalThis as any).fetch = fetchMock;

    const { listOpenIssues } = await import("../src/services/openIssues");
    await listOpenIssues();
    await listOpenIssues();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const hit = findLog(logs.info, "open_issues_cache_hit");
    expect(hit).toBeDefined();
    expect(hit?.repo).toBe("ritik4ever/stellar-bounty-board");
    expect(hit?.issueNumbers).toEqual([42]);
    expect(hit?.cacheStatus).toBe("hit");
    expect(hit?.cacheTtlMs).toBe(600_000);
  });

  it("caches and logs an empty issue list successfully", async () => {
    const logs = await captureLogger();
    const fetchMock = vi.fn().mockResolvedValue(makeResponse([]));
    (globalThis as any).fetch = fetchMock;

    const { listOpenIssues } = await import("../src/services/openIssues");
    const first = await listOpenIssues();
    const second = await listOpenIssues();

    expect(first).toEqual([]);
    expect(second).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const success = findLog(logs.info, "open_issues_fetch_success");
    expect(success?.issueCount).toBe(0);
    expect(success?.issueNumbers).toEqual([]);
    const hit = findLog(logs.info, "open_issues_cache_hit");
    expect(hit?.issueNumbers).toEqual([]);
    expect(hit?.cacheStatus).toBe("hit");
  });

  it("logs a GitHub 403 secondary rate limit with a redacted request id and serves stale data", async () => {
    const logs = await captureLogger();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(makeResponse([ISSUE_A]))
      .mockResolvedValueOnce(
        makeResponse(
          { message: "You have exceeded a secondary rate limit. Please wait a few minutes." },
          {
            status: 403,
            headers: {
              "retry-after": "60",
              "x-ratelimit-remaining": "4999",
              "x-github-request-id": "gh-raw-request-id-123",
            },
          }
        )
      );
    (globalThis as any).fetch = fetchMock;

    const { listOpenIssues, getOpenIssuesStatus } = await import("../src/services/openIssues");
    const first = await listOpenIssues({ requestId: "req-1" });
    expect(first).toHaveLength(1);

    // Expire the 10-minute cache so the next call hits GitHub again.
    vi.setSystemTime(Date.now() + 10 * 60 * 1000 + 1);

    const second = await listOpenIssues({ requestId: "req-2" });
    expect(second).toHaveLength(1);
    expect(second[0].id).toBe("GH-42");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(getOpenIssuesStatus()).toBe("stale");

    const rateLimitLog = findLog(logs.warn, "open_issues_github_rate_limited");
    expect(rateLimitLog).toBeDefined();
    expect(rateLimitLog?.repo).toBe("ritik4ever/stellar-bounty-board");
    expect(rateLimitLog?.issueNumbers).toEqual([42]);
    expect(rateLimitLog?.cacheStatus).toBe("stale");
    expect(rateLimitLog?.statusCode).toBe(403);
    expect(rateLimitLog?.rateLimitType).toBe("secondary");
    expect(rateLimitLog?.retryAfterSeconds).toBe(60);
    expect(String(rateLimitLog?.githubRequestId)).toMatch(/^sha256:[0-9a-f]{16}$/);
    expect(String(rateLimitLog?.githubRequestId)).not.toContain("gh-raw-request-id-123");
    expect(String(rateLimitLog?.requestId)).not.toContain("req-2");
  });

  it("follows linked pages and stops at the page safety cap", async () => {
    const logs = await captureLogger();
    const linkHeader = (page: number) =>
      `<https://api.github.com/repos/ritik4ever/stellar-bounty-board/issues?state=open&per_page=30&page=${page}>; rel="next"`;

    const pageOne = makeResponse([ISSUE_A], { headers: { link: linkHeader(2) } });
    const pageTwo = makeResponse([{ ...ISSUE_A, number: 43, title: "Second issue" }]);
    const fetchMock = vi.fn().mockResolvedValueOnce(pageOne).mockResolvedValueOnce(pageTwo);
    (globalThis as any).fetch = fetchMock;

    const { listOpenIssues } = await import("../src/services/openIssues");
    const issues = await listOpenIssues();

    expect(issues.map((issue) => issue.id)).toEqual(["GH-42", "GH-43"]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const success = findLog(logs.info, "open_issues_fetch_success");
    expect(success?.pagesFetched).toBe(2);

    vi.resetModules();
    const cappedFetch = vi.fn().mockImplementation((url: string) => {
      const page = Number(new URL(url).searchParams.get("page") ?? "1");
      return Promise.resolve(
        makeResponse([{ ...ISSUE_A, number: page }], {
          headers: page < 12 ? { link: linkHeader(page + 1) } : {},
        })
      );
    });
    (globalThis as any).fetch = cappedFetch;
    const capped = await import("../src/services/openIssues");
    const cappedIssues = await capped.listOpenIssues();
    expect(cappedFetch).toHaveBeenCalledTimes(10);
    expect(cappedIssues).toHaveLength(10);
  });
});

describe("open issues authority and repository identity (#1862)", () => {
  it("rejects an invalid repository identity before calling GitHub", async () => {
    process.env.OPEN_ISSUES_REPO = "https://evil.example/owner/repo";
    const logs = await captureLogger();
    const fetchMock = vi.fn();
    (globalThis as any).fetch = fetchMock;

    const { listOpenIssues } = await import("../src/services/openIssues");
    await expect(listOpenIssues()).rejects.toMatchObject({
      publicMessage: expect.stringMatching(/repository configuration is invalid/i),
    });

    expect(fetchMock).not.toHaveBeenCalled();
    const rejected = findLog(logs.warn, "open_issues_repository_rejected");
    expect(rejected?.reason).toBe("invalid_repository_identity");
  });

  it("allows only GET on /api/open-issues and never mutates bounties with signed headers", async () => {
    const fetchMock = vi.fn().mockResolvedValue(makeResponse([ISSUE_A]));
    (globalThis as any).fetch = fetchMock;

    const { app } = await import("../src/app");

    const post = await request(app).post("/api/open-issues").send({ repo: "other/repo" });
    expect(post.status).toBe(405);
    expect(post.headers.allow).toBe("GET");

    const override = await request(app).get("/api/open-issues").query({ repo: "other/repo" });
    expect(override.status).toBe(400);

    const forged = await request(app)
      .get("/api/open-issues")
      .set("x-stellar-public-key", "G".repeat(56))
      .set("x-stellar-signature", "forged-signature")
      .set("x-role", "maintainer");
    expect(forged.status).toBe(200);

    expect(fs.readFileSync(storeFile, "utf8").trim()).toBe("[]");
  });
});
