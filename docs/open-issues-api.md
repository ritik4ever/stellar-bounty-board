# Open GitHub Issues API (`GET /api/open-issues`)

Issue: [#1863](https://github.com/ritik4ever/stellar-bounty-board/issues/1863) (observability) and
[#1862](https://github.com/ritik4ever/stellar-bounty-board/issues/1862) (authority and repository identity).

## Behavior

- `GET /api/open-issues` is a read-only, public endpoint. It never changes a bounty or releases funds.
- Mutating methods (`POST`, `PUT`, `PATCH`, `DELETE`) return `405` with `Allow: GET`.
- Query parameters and request bodies are rejected with `400`. A caller cannot override the repository
  with a query parameter.
- The repository comes from `OPEN_ISSUES_REPO` (default `ritik4ever/stellar-bounty-board`). The value must
  match the `owner/repo` pattern. Invalid values fail closed with HTTP `500` before any GitHub request is made.
- Responses are cached for 10 minutes (`OPEN_ISSUES_CACHE_TTL_MS`, default `600000`). The route also sends
  `Cache-Control: max-age=600` and `X-Open-Issues-Cache: hit|miss|stale`.
- When GitHub returns multiple pages, the service follows `Link: ...; rel="next"` up to 10 pages and validates
  that each next URL stays on `https://api.github.com/repos/<repo>/issues`.
- An empty issue list is a successful response and is cached.
- A GitHub `403` secondary rate limit is detected from the response body and `retry-after` headers. Stale cached
  data is served when available.

## Structured log events

The service writes structured logs for operators. Each event includes `repo`, `issueNumbers`, `issueCount`,
`cacheStatus` (`hit`, `miss`, or `stale`), `cacheTtlMs`, and `cacheTtlMinutes`. Request IDs are hashed with
`redactReference` (`sha256:<16 hex chars>`). Auth headers, tokens, and signatures are never logged.

| Event | Level | Meaning |
| --- | --- | --- |
| `open_issues_fetch_success` | info | GitHub returned issues and the cache was updated. |
| `open_issues_cache_hit` | info | A fresh cached response was used. |
| `open_issues_github_rate_limited` | warn | GitHub returned `403`/`429`; shows `rateLimitType` (`primary` or `secondary`). |
| `open_issues_fetch_rejected` | warn | GitHub rejected the request with another non-OK status. |
| `open_issues_fetch_failed` | warn | The GitHub request failed with an exception. |
| `open_issues_repository_rejected` | warn | The configured repository identity was invalid. |

`getOpenIssuesCacheInfo()` returns `{ repo, status, cacheStatus, cacheTtlMs, issueNumbers, cachedAt, expiresAt }`
for internal diagnostics without secrets.
