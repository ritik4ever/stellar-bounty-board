/**
 * Public interface for representing a GitHub issue available as an open bounty.
 */
export interface OpenIssue {
  /** Unique GitHub issue identifier in "GH-{number}" format. */
  id: string;
  /** GitHub repository in "owner/repo" format. */
  repo: string;
  /** Numeric GitHub issue number. */
  issueNumber: number;
  /** GitHub issue title. */
  title: string;
  /** Array of GitHub label strings assigned to the issue. */
  labels: string[];
  /** First paragraph of the issue description (extracted from body). */
  summary: string;
  /** Difficulty/complexity level of the issue ("starter", "core", or "advanced"). */
  impact: "starter" | "core" | "advanced";
}

export type OpenIssuesCacheStatus = "hit" | "miss" | "stale" | "rate-limited";

export interface OpenIssuesMeta {
  /** GitHub repository in "owner/repo" format. */
  repo: string;
  /** Requested 1-indexed page number. */
  page: number;
  /** Requested page size (1-100). */
  perPage: number;
  /** Whether GitHub's Link header indicates another page is available. */
  hasMore: boolean;
  /** Cache outcome for this response. */
  cacheStatus: OpenIssuesCacheStatus;
  /** Configured cache TTL in seconds (600s = 10 minutes). */
  cacheTtlSeconds: number;
}

export interface OpenIssuesResult {
  data: OpenIssue[];
  meta: OpenIssuesMeta;
}

export interface ListOpenIssuesOptions {
  page?: number;
  perPage?: number;
}

import { getServicesConfig } from "./config";
import { ServiceDependencyError, wrapServiceError } from "./errors";

type FeedStatus = "up" | "rate-limited" | "stale";

interface CachedPage {
  items: OpenIssue[];
  hasMore: boolean;
}

const servicesConfig = getServicesConfig();
const DEFAULT_REPO = servicesConfig.openIssuesDefaultRepo;
const CACHE_TTL_MS = servicesConfig.openIssuesCacheTtlMs;
const CACHE_TTL_SECONDS = Math.max(1, Math.round(CACHE_TTL_MS / 1000));
const DEFAULT_PAGE = 1;
const DEFAULT_PER_PAGE = 30;
const MAX_RETRY_DELAY_MS = 5_000;

class LRUCache<K, V> {
  private max: number;
  private map = new Map<K, { value: V; expiresAt: number }>();

  constructor(max = 25) {
    this.max = max;
  }

  getFresh(key: K): V | null {
    const entry = this.map.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      return null;
    }
    // mark as recently used
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.value;
  }

  getStale(key: K): V | null {
    const entry = this.map.get(key);
    if (!entry) return null;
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

const cache = new LRUCache<string, CachedPage>(25);
let lastStatus: FeedStatus = "up";

function getMaxRetries(): number {
  const parsed = Number(process.env.OPEN_ISSUES_MAX_RETRIES);
  if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 5) {
    return parsed;
  }
  return 2;
}

function getBaseRetryDelayMs(): number {
  const parsed = Number(process.env.OPEN_ISSUES_RETRY_DELAY_MS);
  if (Number.isFinite(parsed) && parsed >= 0) {
    return Math.min(parsed, MAX_RETRY_DELAY_MS);
  }
  return process.env.NODE_ENV === "test" ? 0 : 250;
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseHasNextPage(linkHeader: string | null | undefined): boolean {
  if (!linkHeader || typeof linkHeader !== "string") return false;
  return /<[^>]+>;\s*rel="next"/i.test(linkHeader);
}

function parseRetryAfterSeconds(headerValue: string | null | undefined): number | undefined {
  if (!headerValue) return undefined;
  const numeric = Number(headerValue);
  if (Number.isFinite(numeric) && numeric >= 0) {
    return Math.ceil(numeric);
  }
  return undefined;
}

function mapIssueToOpenIssue(i: any, repo: string): OpenIssue {
  const issueNumber = Number(i.number);
  return {
    id: `GH-${issueNumber}`,
    repo,
    issueNumber,
    title: i.title ?? "",
    labels: Array.isArray(i.labels)
      ? i.labels.map((l: any) => (typeof l === "string" ? l : l.name)).filter(Boolean)
      : [],
    summary: typeof i.body === "string" ? i.body.split("\n\n")[0] : "",
    impact: "starter",
  };
}

/**
 * Error surfaced when GitHub returns a 403 rate limit (including secondary rate
 * limits) and bounded retries are exhausted with no stale cache available.
 */
export class GitHubRateLimitError extends ServiceDependencyError {
  readonly retryAfterSeconds?: number;

  constructor(cause: unknown, retryAfterSeconds?: number) {
    super({
      operation: "open_issues.fetch_github",
      dependency: "github-api",
      statusCode: 503,
      publicMessage:
        "GitHub API rate limit exceeded; unable to verify open issues. Retry later.",
      cause,
    });
    this.name = "GitHubRateLimitError";
    this.retryAfterSeconds = retryAfterSeconds;
  }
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
 * Fetch a page of open GitHub issues along with repo, pagination, and cache metadata.
 *
 * - Serves fresh 10-minute cached responses with `cacheStatus: "hit"`.
 * - On GitHub 403 rate limits (including secondary rate limits), performs bounded
 *   retries before falling back to stale cache (`cacheStatus: "stale"`) or surfacing
 *   a `GitHubRateLimitError` (HTTP 503) when no cached copy exists.
 */
export async function listOpenIssuesPage(
  options: ListOpenIssuesOptions = {}
): Promise<OpenIssuesResult> {
  const repo = (process.env.OPEN_ISSUES_REPO ?? DEFAULT_REPO).trim() || DEFAULT_REPO;
  const page = options.page ?? DEFAULT_PAGE;
  const perPage = options.perPage ?? DEFAULT_PER_PAGE;
  const cacheKey = `${repo}:p${page}:n${perPage}`;

  const fresh = cache.getFresh(cacheKey);
  if (fresh) {
    return {
      data: fresh.items,
      meta: {
        repo,
        page,
        perPage,
        hasMore: fresh.hasMore,
        cacheStatus: "hit",
        cacheTtlSeconds: CACHE_TTL_SECONDS,
      },
    };
  }

  const token = process.env.GITHUB_TOKEN;
  const headers: Record<string, string> = { Accept: "application/vnd.github.v3+json" };
  if (token) headers.Authorization = `token ${token}`;

  const url = `https://api.github.com/repos/${repo}/issues?state=open&page=${page}&per_page=${perPage}`;
  const maxRetries = getMaxRetries();
  const baseDelayMs = getBaseRetryDelayMs();

  let lastRetryAfter: number | undefined;
  let lastRateLimitError: Error | null = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const res = await (globalThis as any).fetch(url, { headers });
      const remaining = res.headers?.get?.("x-ratelimit-remaining");
      const retryAfterHeader = res.headers?.get?.("retry-after");
      const retryAfterSeconds = parseRetryAfterSeconds(retryAfterHeader);

      const isRateLimited =
        res.status === 403 || (remaining !== null && remaining !== undefined && Number(remaining) === 0);

      if (isRateLimited) {
        lastStatus = "rate-limited";
        lastRetryAfter = retryAfterSeconds;
        lastRateLimitError = new Error(
          `GitHub API returned HTTP ${res.status} (rate limit / secondary rate limit)`
        );

        if (attempt < maxRetries) {
          const delayMs =
            retryAfterSeconds !== undefined
              ? Math.min(retryAfterSeconds * 1000, baseDelayMs === 0 ? 0 : MAX_RETRY_DELAY_MS)
              : baseDelayMs * (attempt + 1);
          await sleep(delayMs);
          continue;
        }

        const stale = cache.getStale(cacheKey);
        if (stale) {
          lastStatus = "stale";
          return {
            data: stale.items,
            meta: {
              repo,
              page,
              perPage,
              hasMore: stale.hasMore,
              cacheStatus: "stale",
              cacheTtlSeconds: CACHE_TTL_SECONDS,
            },
          };
        }

        throw new GitHubRateLimitError(lastRateLimitError, lastRetryAfter);
      }

      if (!res.ok) {
        const stale = cache.getStale(cacheKey);
        if (stale) {
          lastStatus = "stale";
          return {
            data: stale.items,
            meta: {
              repo,
              page,
              perPage,
              hasMore: stale.hasMore,
              cacheStatus: "stale",
              cacheTtlSeconds: CACHE_TTL_SECONDS,
            },
          };
        }
        throw wrapServiceError(
          "open_issues.fetch_github",
          "github-api",
          new Error(`GitHub API returned HTTP ${res.status}`),
          "Failed to fetch open issues from GitHub API.",
          res.status >= 500 ? 502 : 500
        );
      }

      const json = await res.json();
      const items = Array.isArray(json)
        ? json.filter((it) => !it.pull_request).map((it) => mapIssueToOpenIssue(it, repo))
        : [];
      const hasMore = parseHasNextPage(res.headers?.get?.("link"));

      cache.set(cacheKey, { items, hasMore }, CACHE_TTL_MS);
      lastStatus = "up";

      return {
        data: items,
        meta: {
          repo,
          page,
          perPage,
          hasMore,
          cacheStatus: "miss",
          cacheTtlSeconds: CACHE_TTL_SECONDS,
        },
      };
    } catch (err) {
      if (err instanceof GitHubRateLimitError) {
        throw err;
      }
      const stale = cache.getStale(cacheKey);
      if (stale) {
        lastStatus = "stale";
        return {
          data: stale.items,
          meta: {
            repo,
            page,
            perPage,
            hasMore: stale.hasMore,
            cacheStatus: "stale",
            cacheTtlSeconds: CACHE_TTL_SECONDS,
          },
        };
      }
      throw wrapServiceError(
        "open_issues.fetch_github",
        "github-api",
        err,
        "Failed to fetch open issues from GitHub API.",
        502
      );
    }
  }

  throw new GitHubRateLimitError(
    lastRateLimitError ?? new Error("GitHub API rate limit exceeded"),
    lastRetryAfter
  );
}

/**
 * Fetch and return a list of open GitHub issues from the configured repository.
 *
 * @returns {Promise<OpenIssue[]>} Array of open issues
 */
export async function listOpenIssues(options: ListOpenIssuesOptions = {}): Promise<OpenIssue[]> {
  const result = await listOpenIssuesPage(options);
  return result.data;
}

/**
 * Get the current health status of the open issues feed (alias for {@link getOpenIssuesStatus}).
 *
 * @returns {"up" | "rate-limited" | "stale"} The current feed status
 * @deprecated Prefer {@link getOpenIssuesStatus} instead
 */
export function getOpenIssuesFeedStatus(): "up" | "rate-limited" | "stale" {
  return lastStatus;
}
