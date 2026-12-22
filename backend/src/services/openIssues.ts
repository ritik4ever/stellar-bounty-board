/**
 * Public interface for representing a GitHub issue available as an open bounty.
 */
export interface OpenIssue {
  /** Unique GitHub issue identifier in "GH-{number}" format. */
  id: string;
  /** GitHub issue title. */
  title: string;
  /** Array of GitHub label strings assigned to the issue. */
  labels: string[];
  /** First paragraph of the issue description (extracted from body). */
  summary: string;
  /** Difficulty/complexity level of the issue ("starter", "core", or "advanced"). */
  impact: "starter" | "core" | "advanced";
}

import { logger } from "../logger";
import { redactReference } from "./stateUpdateTrace";
import { getServicesConfig } from "./config";
import { wrapServiceError } from "./errors";

type FeedStatus = "up" | "rate-limited" | "stale";

export type OpenIssuesCacheStatus = "hit" | "miss" | "stale";

export interface OpenIssuesCacheInfo {
  repo: string;
  status: FeedStatus;
  cacheStatus: OpenIssuesCacheStatus;
  cacheTtlMs: number;
  issueNumbers: number[];
  cachedAt: number | null;
  expiresAt: number | null;
}

export interface ListOpenIssuesOptions {
  /** Incoming request ID. It is hashed before it is written to logs. */
  requestId?: string;
}

const servicesConfig = getServicesConfig();
const DEFAULT_REPO = servicesConfig.openIssuesDefaultRepo;
const CACHE_TTL_MS = servicesConfig.openIssuesCacheTtlMs;
const MAX_PAGES = 10;
const PER_PAGE = 30;
const SAFE_REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const GITHUB_API_HOST = "api.github.com";

class LRUCache<K, V> {
  private max: number;
  private map = new Map<K, { value: V; expiresAt: number }>();

  constructor(max = 10) {
    this.max = max;
  }

  get(key: K): V | null {
    const entry = this.map.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      this.map.delete(key);
      return null;
    }
    // mark as recently used
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.value;
  }

  set(key: K, value: V, ttlMs: number): void {
    if (this.map.has(key)) this.map.delete(key);
    while (this.map.size >= this.max) {
      const first = this.map.keys().next().value as K;
      this.map.delete(first);
    }
    this.map.set(key, { value, expiresAt: Date.now() + ttlMs });
  }
}

const cache = new LRUCache<string, OpenIssue[]>(10);
const cachedKey = "open_issues";
let lastStatus: FeedStatus = "up";
let lastCacheStatus: OpenIssuesCacheStatus = "miss";
let lastRepo = DEFAULT_REPO;
let lastIssueNumbers: number[] = [];
let latestCacheEntry: { issues: OpenIssue[]; cachedAt: number; expiresAt: number } | null = null;

function mapIssueToOpenIssue(i: any): OpenIssue {
  return {
    id: `GH-${i.number}`,
    title: i.title ?? "",
    labels: Array.isArray(i.labels)
      ? i.labels.map((l: any) => (typeof l === "string" ? l : l.name)).filter(Boolean)
      : [],
    summary: typeof i.body === "string" ? i.body.split("\n\n")[0] : "",
    impact: "starter",
  };
}

function redactedRequestId(value: unknown): string | null {
  return redactReference(typeof value === "string" ? value : undefined);
}

function resolveRepository(): string {
  const raw = (process.env.OPEN_ISSUES_REPO ?? DEFAULT_REPO).trim();
  const segments = raw.split("/");
  const valid =
    SAFE_REPO_PATTERN.test(raw) &&
    segments.length === 2 &&
    segments.every(
      (segment) =>
        segment.length > 0 &&
        segment.length <= 100 &&
        segment !== "." &&
        segment !== ".."
    );

  if (!valid) {
    logger.warn(
      {
        event: "open_issues_repository_rejected",
        reason: "invalid_repository_identity",
        configuredRepo: redactedRequestId(raw),
        cacheTtlMs: CACHE_TTL_MS,
      },
      "open_issues_repository_rejected"
    );
    throw wrapServiceError(
      "open_issues.validate_repository",
      "github-api",
      new Error("Invalid OPEN_ISSUES_REPO configuration"),
      "Open issues repository configuration is invalid.",
      500
    );
  }

  return raw;
}

function parseNextPageUrl(linkHeader: unknown, repo: string): string | null {
  if (typeof linkHeader !== "string" || !linkHeader) {
    return null;
  }

  const allowedPathPrefix = `/repos/${repo}/issues`;
  for (const part of linkHeader.split(",")) {
    const match = part.match(/<([^>]+)>\s*;\s*rel="?next"?/i);
    if (!match) continue;

    try {
      const url = new URL(match[1]);
      if (url.protocol !== "https:" || url.hostname !== GITHUB_API_HOST) {
        return null;
      }
      if (url.pathname !== allowedPathPrefix && !url.pathname.startsWith(`${allowedPathPrefix}/`)) {
        return null;
      }
      return url.toString();
    } catch {
      return null;
    }
  }

  return null;
}

function toIssueNumbers(items: OpenIssue[]): number[] {
  return items
    .map((item) => Number(String(item.id).replace(/^GH-/, "")))
    .filter((value) => Number.isFinite(value));
}

function logOpenIssues(
  level: "info" | "warn" | "error",
  event: string,
  fields: Record<string, unknown>
): void {
  logger[level]({ event, ...fields }, event);
}

/**
 * Get the current health status of the open issues feed.
 *
 * Returns the status of the last fetch operation:
 * - "up": Feed was successfully fetched and cached
 * - "rate-limited": GitHub API rate limit was hit; stale cache (if any) is being used
 * - "stale": Feed could not be fetched; returning cached data from a previous request
 *
 * @returns {FeedStatus} The current feed status ("up", "rate-limited", or "stale")
 */
export function getOpenIssuesStatus(): FeedStatus {
  return lastStatus;
}

/**
 * Returns operator-facing metadata for the open issues cache. It contains the
 * repository slug, cache status, TTL, and issue numbers only. It never contains
 * auth tokens, signatures, or raw request IDs.
 */
export function getOpenIssuesCacheInfo(): OpenIssuesCacheInfo {
  return {
    repo: lastRepo,
    status: lastStatus,
    cacheStatus: lastCacheStatus,
    cacheTtlMs: CACHE_TTL_MS,
    issueNumbers: [...lastIssueNumbers],
    cachedAt: latestCacheEntry?.cachedAt ?? null,
    expiresAt: latestCacheEntry?.expiresAt ?? null,
  };
}

/**
 * Fetch and return a list of open GitHub issues from the configured repository.
 *
 * Issues are fetched from GitHub API and cached for 10 minutes. If the GitHub API
 * is rate-limited or unreachable, a stale cached result (if available) is returned.
 * Respects GITHUB_TOKEN and OPEN_ISSUES_REPO environment variables for authentication
 * and repository selection.
 *
 * @returns {Promise<OpenIssue[]>} Array of open issues, or empty array if fetch fails
 *   and no cache is available
 * @throws {Error} Only if fetch fails AND no stale cache is available
 * @note Call {@link getOpenIssuesStatus} after this to determine feed health
 */
export async function listOpenIssues(options: ListOpenIssuesOptions = {}): Promise<OpenIssue[]> {
  const requestId = redactedRequestId(options.requestId);

  const repo = resolveRepository();
  lastRepo = repo;

  const existing = cache.get(cachedKey);
  if (existing && latestCacheEntry) {
    const issueNumbers = toIssueNumbers(existing);
    lastStatus = "up";
    lastCacheStatus = "hit";
    lastIssueNumbers = issueNumbers;
    logOpenIssues("info", "open_issues_cache_hit", {
      repo,
      issueNumbers,
      issueCount: existing.length,
      cacheStatus: "hit",
      cacheTtlMs: CACHE_TTL_MS,
      cacheTtlMinutes: Math.round(CACHE_TTL_MS / 60_000),
      cacheAgeMs: Math.max(0, Date.now() - latestCacheEntry.cachedAt),
      cacheExpiresAt: latestCacheEntry.expiresAt,
      requestId,
    });
    return existing;
  }

  const token = process.env.GITHUB_TOKEN;
  const headers: Record<string, string> = {
    Accept: "application/vnd.github.v3+json",
    "User-Agent": "stellar-bounty-board",
  };
  if (token) headers.Authorization = `token ${token}`;

  const returnStale = (
    nextStatus: FeedStatus,
    event: string,
    fields: Record<string, unknown>
  ): OpenIssue[] => {
    lastStatus = nextStatus;
    if (latestCacheEntry) {
      const staleIssues = latestCacheEntry.issues;
      const issueNumbers = toIssueNumbers(staleIssues);
      lastStatus = "stale";
      lastCacheStatus = "stale";
      lastIssueNumbers = issueNumbers;
      logOpenIssues("warn", event, {
        repo,
        issueNumbers,
        issueCount: staleIssues.length,
        cacheStatus: "stale",
        cacheTtlMs: CACHE_TTL_MS,
        cacheTtlMinutes: Math.round(CACHE_TTL_MS / 60_000),
        cacheExpiresAt: latestCacheEntry.expiresAt,
        requestId,
        ...fields,
      });
      return staleIssues;
    }

    lastCacheStatus = "miss";
    logOpenIssues("warn", event, {
      repo,
      issueNumbers: [],
      issueCount: 0,
      cacheStatus: "miss",
      cacheTtlMs: CACHE_TTL_MS,
      cacheTtlMinutes: Math.round(CACHE_TTL_MS / 60_000),
      requestId,
      ...fields,
    });
    return [];
  };

  try {
    let nextUrl: string | null =
      `https://${GITHUB_API_HOST}/repos/${repo}/issues?state=open&per_page=${PER_PAGE}`;
    const collected: any[] = [];
    let pagesFetched = 0;

    while (nextUrl && pagesFetched < MAX_PAGES) {
      const res = await (globalThis as any).fetch(nextUrl, { headers });
      const statusCode = Number(res.status);
      const remaining = res.headers?.get?.("x-ratelimit-remaining");
      const remainingZero = remaining !== null && remaining !== undefined && Number(remaining) === 0;
      const retryAfterRaw = res.headers?.get?.("retry-after");
      const retryAfterSeconds = Number(retryAfterRaw);
      const githubRequestId = redactedRequestId(res.headers?.get?.("x-github-request-id"));

      if (!res.ok) {
        let upstreamMessage = "";
        try {
          const body = await res.json();
          upstreamMessage = typeof body?.message === "string" ? body.message : "";
        } catch {
          // Body is optional; keep the status-based handling.
        }

        const secondaryRateLimit =
          statusCode === 403 &&
          (/secondary rate limit/i.test(upstreamMessage) ||
            (!remainingZero &&
              Number.isFinite(retryAfterSeconds) &&
              retryAfterSeconds > 0));

        if (statusCode === 403 || statusCode === 429 || remainingZero) {
          const rateLimitType = secondaryRateLimit ? "secondary" : "primary";
          return returnStale("rate-limited", "open_issues_github_rate_limited", {
            statusCode,
            rateLimitType,
            retryAfterSeconds: Number.isFinite(retryAfterSeconds)
              ? retryAfterSeconds
              : null,
            githubRequestId,
          });
        }

        if (latestCacheEntry) {
          return returnStale("stale", "open_issues_fetch_rejected", {
            statusCode,
            githubRequestId,
            pagesFetched,
            reason: "upstream_rejected",
          });
        }
        lastStatus = "stale";
        lastCacheStatus = "miss";
        lastIssueNumbers = [];
        logOpenIssues("warn", "open_issues_fetch_rejected", {
          repo,
          issueNumbers: [],
          issueCount: 0,
          cacheStatus: "miss",
          cacheTtlMs: CACHE_TTL_MS,
          cacheTtlMinutes: Math.round(CACHE_TTL_MS / 60_000),
          statusCode,
          githubRequestId,
          pagesFetched,
          reason: "upstream_rejected",
          requestId,
        });
        throw wrapServiceError(
          "open_issues.fetch_github",
          "github-api",
          new Error(`GitHub API returned HTTP ${statusCode}`),
          "Failed to fetch open issues from GitHub API.",
          statusCode >= 500 ? 502 : 500
        );
      }

      const json = await res.json();
      if (Array.isArray(json)) {
        collected.push(...json);
      }
      pagesFetched += 1;
      nextUrl = parseNextPageUrl(res.headers?.get?.("link"), repo);
    }

    const seen = new Set<number>();
    const items = collected
      .filter((it) => !it.pull_request)
      .filter((it) => {
        if (seen.has(it.number)) return false;
        seen.add(it.number);
        return true;
      })
      .map(mapIssueToOpenIssue);

    const cachedAt = Date.now();
    const expiresAt = cachedAt + CACHE_TTL_MS;
    cache.set(cachedKey, items, CACHE_TTL_MS);
    latestCacheEntry = { issues: items, cachedAt, expiresAt };
    lastStatus = "up";
    lastCacheStatus = "miss";
    lastIssueNumbers = toIssueNumbers(items);

    logOpenIssues("info", "open_issues_fetch_success", {
      repo,
      issueNumbers: lastIssueNumbers,
      issueCount: items.length,
      cacheStatus: "miss",
      cacheTtlMs: CACHE_TTL_MS,
      cacheTtlMinutes: Math.round(CACHE_TTL_MS / 60_000),
      cacheExpiresAt: expiresAt,
      pagesFetched,
      requestId,
    });

    return items;
  } catch (err) {
    if (err instanceof Error && err.name === "ServiceDependencyError") {
      throw err;
    }

    if (latestCacheEntry) {
      return returnStale("stale", "open_issues_fetch_failed", {
        reason: "fetch_exception",
        errorName: err instanceof Error ? err.name : "UnknownError",
      });
    }

    lastStatus = "stale";
    lastCacheStatus = "miss";
    lastIssueNumbers = [];
    logOpenIssues("warn", "open_issues_fetch_failed", {
      repo,
      issueNumbers: [],
      issueCount: 0,
      cacheStatus: "miss",
      cacheTtlMs: CACHE_TTL_MS,
      cacheTtlMinutes: Math.round(CACHE_TTL_MS / 60_000),
      reason: "fetch_exception",
      errorName: err instanceof Error ? err.name : "UnknownError",
      requestId,
    });
    throw wrapServiceError(
      "open_issues.fetch_github",
      "github-api",
      err,
      "Failed to fetch open issues from GitHub API.",
      502
    );
  }
}

/**
 * Get the current health status of the open issues feed (alias for {@link getOpenIssuesStatus}).
 *
 * Returns the status of the last fetch operation:
 * - "up": Feed was successfully fetched and cached
 * - "rate-limited": GitHub API rate limit was hit; stale cache (if any) is being used
 * - "stale": Feed could not be fetched; returning cached data from a previous request
 *
 * @returns {"up" | "rate-limited" | "stale"} The current feed status
 * @deprecated Prefer {@link getOpenIssuesStatus} instead
 */
export function getOpenIssuesFeedStatus(): "up" | "rate-limited" | "stale" {
  return lastStatus;
}
