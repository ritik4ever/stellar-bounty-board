import { OpenApiGeneratorV31, OpenAPIRegistry } from "@asteasolutions/zod-to-openapi";
import { z } from "zod";
import {
  bountyAuditLogListResponseSchema,
  bountyAuditLogPaginationSchema,
  bountyAuditLogSchema,
  bountyRecordSchema,
  createBountySchema,
  errorResponseSchema,
  healthResponseSchema,
  deepHealthResponseSchema,
  maintainerActionSchema,
  refundBountyBodySchema,
  openIssueSchema,
  bountyIdSchema,
  reserveBountySchema,
  releaseBountyBodySchema,
  resolveDisputeBountySchema,
  submitBountySchema,
  updateNotesSchema,
} from '../validation/schemas';
import {
  notificationOptInBodySchema,
  notificationPreferencesBodySchema,
} from '../validation/notification';

const registry = new OpenAPIRegistry();

// ---------------------------------------------------------------------------
// Register all named schemas so they appear in #/components/schemas
// ---------------------------------------------------------------------------
registry.register("BountyRecord", bountyRecordSchema);
registry.register("BountyAuditLogRecord", bountyAuditLogSchema);
registry.register("BountyAuditLogPagination", bountyAuditLogPaginationSchema);
registry.register("BountyAuditLogListResponse", bountyAuditLogListResponseSchema);
registry.register("CreateBountyRequest", createBountySchema);
registry.register("ReserveBountyRequest", reserveBountySchema);
registry.register("ReleaseBountyRequest", releaseBountyBodySchema);
registry.register("SubmitBountyRequest", submitBountySchema);
registry.register("MaintainerActionRequest", maintainerActionSchema);
registry.register("RefundBountyRequest", refundBountyBodySchema);
registry.register("UpdateNotesRequest", updateNotesSchema);
registry.register("ErrorResponse", errorResponseSchema);
registry.register("OpenIssue", openIssueSchema);
registry.register("HealthResponse", healthResponseSchema);
registry.register("DeepHealthResponse", deepHealthResponseSchema);
registry.register("NotificationOptInRequest", notificationOptInBodySchema);
registry.register("NotificationPreferencesRequest", notificationPreferencesBodySchema);

// ---------------------------------------------------------------------------
// Reusable inline helpers
// ---------------------------------------------------------------------------
const bountyIdParam = {
  name: "id",
  in: "path" as const,
  required: true,
  description: 'Bounty ID (e.g. "BNT-0001")',
  schema: { type: "string" as const, example: "BNT-0001" },
};

const jsonBody = <T extends z.ZodTypeAny>(schema: T) => ({
  required: true,
  content: { "application/json": { schema } },
});

const jsonResponse = <T extends z.ZodTypeAny>(description: string, schema: T) => ({
  description,
  content: { "application/json": { schema } },
});

const errorResponse = (description: string) => ({
  description,
  content: { "application/json": { schema: errorResponseSchema } },
});

const bountyDataResponse = (description: string) =>
  jsonResponse(description, z.object({ data: bountyRecordSchema }));

const paginatedBountiesSchema = z.object({
  data: z.array(bountyRecordSchema),
  total: z.number().int(),
  page: z.number().int(),
  pageSize: z.number().int(),
  hasMore: z.boolean(),
});

const bountyTemplateSchema = z.object({
  id: z.string(),
  name: z.string(),
  amount: z.number(),
  labels: z.array(z.string()),
  deadlineDays: z.number().int(),
  tokenSymbol: z.string(),
});

const recurringScheduleSchema = z.object({
  id: z.string().uuid(),
  cadence: z.enum(["daily", "weekly", "monthly"]),
  templateId: z.string(),
  targetRepo: z.string(),
  bounty: z.record(z.unknown()),
  active: z.boolean(),
  createdAt: z.number().int(),
  nextRunAt: z.number().int(),
  lastRunAt: z.number().int().optional(),
  createdBountyIds: z.array(z.string()),
});

// ---------------------------------------------------------------------------
// Route definitions
// ---------------------------------------------------------------------------

registry.registerPath({
  method: "get",
  path: "/api/health",
  tags: ["System"],
  summary: "Health check",
  description:
    "Returns the service name and current server timestamp. Use this to verify the API is reachable. " +
    "An optional `Idempotency-Key` header replays the original response for retries made with the same key.",
  request: {
    headers: z.object({
      "x-stellar-public-key": z.string().openapi({
        description: "Allowlisted Stellar maintainer public key; must match body.maintainer.",
      }),
      "x-stellar-signature": z.string().openapi({
        description: "Signature of the canonical repository, issue, amount, token, and deadline payload.",
      }),
      "Idempotency-Key": z.string().optional().openapi({
        description: "Optional key used to replay an identical request from the same maintainer.",
      }),
    }),
  },
  responses: {
    200: jsonResponse("Service is healthy.", healthResponseSchema),
  },
});

registry.registerPath({
  method: "get",
  path: "/api/health/deep",
  tags: ["System"],
  summary: "Deep health check",
  description:
    "Extended health check that verifies all external dependencies. " +
    "Checks JSON store read/write, Soroban RPC reachability, contract ID configuration, " +
    "and auth configuration (MAINTAINER_PUBLIC_KEY and ARBITER_ADDRESS). " +
    "Each component check has a configurable timeout via DEEP_HEALTH_CHECK_TIMEOUT_MS " +
    "(default 5000 ms); a timed-out component is reported as down. " +
    "Limited to 10 requests per minute per IP by default (configurable with " +
    "RATE_LIMIT_DEEP_HEALTH_MAX and RATE_LIMIT_DEEP_HEALTH_WINDOW_MS). " +
    "Returns HTTP 503 when any critical component is down.",
  responses: {
    200: jsonResponse("All critical components are healthy.", deepHealthResponseSchema),
    400: jsonResponse(
      "Invalid input: the route accepts no path parameters, query string, or request body.",
      errorResponseSchema
    ),
    429: {
      description: "Rate limit exceeded. Retry after the number of seconds in Retry-After.",
      headers: {
        "Retry-After": {
          description: "Seconds to wait before retrying.",
          schema: { type: "string" },
        },
      },
      content: {
        "application/json": {
          schema: z.object({
            error: z.string(),
            retryAfter: z.number(),
            requestId: z.string().optional(),
          }),
        },
      },
    },
    503: jsonResponse("One or more critical components are down.", deepHealthResponseSchema),
  },
});

registry.registerPath({
  method: "get",
  path: "/api/bounties",
  tags: ["Bounties"],
  summary: "List all bounties",
  description:
    "Returns bounty records sorted by `createdAt` descending by default, with optional maintainer/status/token filters and sort parameters. " +
    "Bounties whose deadline has passed are automatically transitioned to `expired` before the list is returned. " +
    "An optional `Idempotency-Key` header replays the original response for retries made with the same key.",
  request: {
    headers: z.object({
      "Idempotency-Key": z.string().optional().openapi({
        description: "Optional key used to replay the original response for repeated requests.",
      }),
    }),
    query: z.object({
      q: z.string().optional().openapi({
        description: "Case-insensitive substring filter applied to bounty title, summary, repository, status, and labels.",
      }),
      repo: z.string().optional().openapi({ description: "Exact repository filter (owner/repo)." }),
      minReward: z.coerce.number().min(0).optional().openapi({ description: "Minimum bounty amount." }),
      maxReward: z.coerce.number().min(0).optional().openapi({ description: "Maximum bounty amount." }),
      contributor: z.string().optional().openapi({
        description: "Exact Stellar public key filter applied to the bounty contributor.",
      }),
      maintainer: z.string().optional().openapi({
        description: "Exact Stellar public key filter applied to the bounty maintainer.",
      }),
      status: z.string().optional().openapi({
        description: "Exact bounty status filter. Combines with maintainer and tokenSymbol using AND logic.",
      }),
      tokenSymbol: z.string().optional().openapi({
        description: "Exact token symbol filter. Combines with maintainer and status using AND logic.",
      }),
      sort: z.enum(["amount", "deadline", "createdAt", "status"]).optional().openapi({
        description: "Field to sort by (default: createdAt).",
      }),
      order: z.enum(["asc", "desc"]).optional().openapi({
        description: "Sort direction (default: desc).",
      }),
      deadlineBefore: z.string().optional().openapi({
        description: "Filter bounties with deadline before this ISO 8601 date string.",
        example: "2026-12-31T23:59:59.000Z",
      }),
      deadlineAfter: z.string().optional().openapi({
        description: "Filter bounties with deadline after this ISO 8601 date string.",
        example: "2026-01-01T00:00:00.000Z",
      }),
      page: z.number().int().min(1).optional().openapi({
        description: "Page number (starts at 1, default 1).",
      }),
      pageSize: z.number().int().min(1).max(100).optional().openapi({
        description: "Legacy alias for limit (max 100, default 20).",
      }),
      limit: z.number().int().min(1).max(100).optional().openapi({
        description: "Number of items per page (max 100, default 20).",
      }),
    }),
  },
  responses: {
    200: jsonResponse("Paginated bounty records and total filtered count.", paginatedBountiesSchema),
    400: errorResponse("Invalid query parameters (e.g., invalid date string, maintainer address, sort field, or order)."),
  },
});

registry.registerPath({
  method: "get",
  path: "/api/bounties/search",
  tags: ["Bounties"],
  summary: "Search bounties",
  description: "Free-text search across title, repository, and description, ranked in that order.",
  request: { query: z.object({
    q: z.string(),
    page: z.coerce.number().int().min(1).optional(),
    pageSize: z.coerce.number().int().min(1).max(100).optional(),
  }) },
  responses: {
    200: jsonResponse("Ranked, paginated search results.", paginatedBountiesSchema),
    400: errorResponse("Invalid pagination parameters."),
  },
});

registry.registerPath({
  method: "get",
  path: "/api/bounty-templates",
  tags: ["Bounties"],
  summary: "List bounty templates",
  responses: { 200: jsonResponse("Available bounty presets.", z.object({ data: z.array(bountyTemplateSchema) })) },
});

registry.registerPath({
  method: "post",
  path: "/api/bounties/import",
  tags: ["Admin"],
  summary: "Import bounties from CSV",
  description: "Admin-only CSV import. Validation failures are reported per data row.",
  request: { body: { required: true, content: { "text/csv": { schema: z.string() } } } },
  responses: {
    201: jsonResponse("Import summary.", z.object({
      data: z.array(z.object({ row: z.number().int(), id: z.string().optional(), errors: z.array(z.string()).optional() })),
      created: z.number().int(), failed: z.number().int(), total: z.number().int(),
    })),
    401: errorResponse("Admin authentication required."),
    415: errorResponse("A CSV content type is required."),
  },
});

registry.registerPath({
  method: "get",
  path: "/api/recurring-bounty-schedules",
  tags: ["Admin"],
  summary: "List recurring bounty schedules",
  responses: {
    200: jsonResponse("Recurring schedules.", z.object({ data: z.array(recurringScheduleSchema) })),
    401: errorResponse("Admin authentication required."),
  },
});

registry.registerPath({
  method: "post",
  path: "/api/recurring-bounty-schedules",
  tags: ["Admin"],
  summary: "Create a recurring bounty schedule",
  request: { body: jsonBody(z.object({
    cadence: z.enum(["daily", "weekly", "monthly"]), templateId: z.string(), targetRepo: z.string(),
    bounty: z.record(z.unknown()), startAt: z.number().int().positive().optional(),
  })) },
  responses: {
    201: jsonResponse("Schedule created.", z.object({ data: recurringScheduleSchema })),
    400: errorResponse("Invalid schedule."),
    401: errorResponse("Admin authentication required."),
  },
});

registry.registerPath({
  method: "delete",
  path: "/api/recurring-bounty-schedules/{id}",
  tags: ["Admin"],
  summary: "Cancel a recurring bounty schedule",
  request: { params: z.object({ id: z.string().uuid() }) },
  responses: {
    200: jsonResponse("Schedule cancelled.", z.object({ data: recurringScheduleSchema })),
    401: errorResponse("Admin authentication required."),
    404: errorResponse("Schedule not found."),
  },
});

registry.registerPath({
  method: "get",

  path: "/api/bounties/{id}/audit-log",
  tags: ["Bounties"],
  summary: "List audit logs for one bounty",
  description:
    "Returns ordered status transition history for a bounty. " +
    "Use `page` (default 1) and `pageSize` (1-100, default 20) for pagination.",
  request: {
    params: z.object({ id: z.string().openapi(bountyIdParam.schema) }),
    query: z.object({
      page: z.number().int().min(1).optional().openapi({
        example: 1,
        description: "One-based page number.",
      }),
      pageSize: z.number().int().min(1).max(100).optional().openapi({
        example: 20,
        description: "Number of audit entries per page (1-100).",
      }),
    }),
  },
  responses: {
    200: jsonResponse("Audit log page for the requested bounty.", bountyAuditLogListResponseSchema),
    400: errorResponse("Bounty id invalid or pagination query invalid."),
    404: errorResponse("Bounty not found."),
  },
});

registry.registerPath({
  method: "post",
  path: "/api/bounties",
  tags: ["Bounties"],
  summary: "Create a bounty",
  description:
    "Creates a new open bounty and persists it. " +
    "Requires an allowlisted Stellar maintainer key, matching `x-stellar-public-key`, `body.maintainer`, and a signature over the repository, issue number, amount, token symbol, and deadline. " +
    "Rate-limited to **5 requests per IP per minute**. " +
    "The `deadlineAt` timestamp is computed as `now + deadlineDays * 86400`. " +
    "An optional `Idempotency-Key` header replays the original response for an identical request from the same maintainer; reusing the key with a different request returns 422.",
  request: {
    headers: z.object({
      "Idempotency-Key": z.string().optional().openapi({
        description: "Optional key used to replay the original response for repeated requests.",
      }),
    }),
    body: jsonBody(createBountySchema),
  },
  responses: {
    201: bountyDataResponse("Bounty created successfully."),
    400: errorResponse("Validation failed — see `error` field for details."),
    401: errorResponse("Maintainer signature is missing, invalid, or not authorized."),
    500: errorResponse("Server maintainer public key configuration is missing."),
    422: errorResponse("Idempotency-Key was already used with a different request."),
  },
});

registry.registerPath({
  method: "post",
  path: "/api/bounties/{id}/reserve",
  tags: ["Bounties"],
  summary: "Reserve a bounty",
  description:
    "Assigns a contributor to an `open` bounty, transitioning its status to `reserved`. " +
    "Only one contributor can hold a reservation at a time. " +
    "Reuse the same `Idempotency-Key` for retries; successful reservations and unknown outcomes are replayed instead of re-executing the transition. " +
    "Retries are bounded at three execution attempts. " +
    "Rate-limited to **10 requests per IP per minute**.",
  request: {
    params: z.object({ id: bountyIdSchema }),
    headers: z.object({
      "Idempotency-Key": z.string().optional().openapi({
        description: "Optional key used to replay the reservation outcome for retries.",
      }),
    }),
    body: jsonBody(reserveBountySchema),
  },
  responses: {
    200: bountyDataResponse("Bounty successfully reserved."),
    503: errorResponse("The reserve outcome remains unknown after the bounded retry attempts."),
    400: errorResponse(
      "Bounty not found, not open, or request input is invalid (`BOUNTY_RESERVE_INVALID_INPUT`)."
    ),
  },
});

registry.registerPath({
  method: "post",
  path: "/api/bounties/{id}/submit",
  tags: ["Bounties"],
  summary: "Submit work for a bounty",
  description:
    "Transitions a `reserved` bounty to `submitted` by attaching a submission URL. " +
    "The `contributor` field must exactly match the address that reserved the bounty. " +
    "The submission URL must be an exact GitHub PR URL and belong to the bounty repository; " +
    "malformed or mismatched URLs do not change bounty state. Reusing an `Idempotency-Key` " +
    "replays the original successful submit response, while reusing it with a different body returns 422. " +
    "Rate-limited to **5 requests per IP per minute**.",
  request: {
    params: z.object({ id: z.string().openapi(bountyIdParam.schema) }),
    body: jsonBody(submitBountySchema),
  },
  responses: {
    200: bountyDataResponse("Work submitted successfully."),
    400: errorResponse("Bounty not found, not reserved, contributor mismatch, or validation failed."),
  },
});

registry.registerPath({
  method: "post",
  path: "/api/bounties/{id}/release",
  tags: ["Bounties"],
  summary: "Release payment for a bounty",
  description:
    "Transitions a `submitted` bounty to `released`. This endpoint is status-gated, not deadline-gated: " +
    "a submitted bounty may be released at or after its deadline. The response preserves the bounty's " +
    "stored contributor as the payout recipient; the request cannot override that address. " +
    "Only the maintainer address recorded on the bounty may call this endpoint. " +
    "The body must contain only `maintainer` and optional `transactionHash`; unknown fields are rejected. " +
    "A repeated request with the same idempotency key replays the original response; reusing that key " +
    "with a different request returns 422. " +
    "Rate-limited to **10 requests per IP per minute by default**; the ceiling is configurable.",
  request: {
    params: z.object({ id: z.string().openapi(bountyIdParam.schema) }),
    body: jsonBody(releaseBountyBodySchema),
  },
  responses: {
    200: bountyDataResponse(
      "Release recorded. The returned bounty remains assigned to its stored contributor."
    ),
    400: errorResponse(
      "Invalid request, bounty not found, bounty not submitted, or maintainer does not match."
    ),
    401: errorResponse("Maintainer signature is missing, invalid, or unauthorized."),
    422: errorResponse("Idempotency-Key was already used with a different request."),
    429: errorResponse("Release rate limit exceeded."),
  },
});

registry.registerPath({
  method: "post",
  path: "/api/bounties/{id}/resolve-dispute",
  tags: ["Bounties"],
  summary: "Resolve a bounty dispute",
  request: {
    params: z.object({ id: z.string().openapi(bountyIdParam.schema) }),
    body: jsonBody(resolveDisputeBountySchema),
  },
  responses: {
    200: bountyDataResponse("Dispute resolved."),
    400: errorResponse("Bounty is not disputed or the resolution is invalid."),
  },
});

registry.registerPath({
  method: "post",
  path: "/api/bounties/:id/refund",
  tags: ["Bounties"],
  summary: "Refund a bounty",
  description:
    "Transitions an `open` or `reserved` bounty to `refunded`. " +
    "Cannot be called on `submitted`, `released`, or already `refunded` bounties. " +
    "Only the maintainer address recorded on the bounty may call this endpoint. " +
    "Send the version you read in `expectedVersion` to make a race with a " +
    "reservation arrive as a defined `409` instead of a silent overwrite. " +
    "Rate-limited to **5 requests per IP per minute**.",
  request: {
    params: z.object({ id: z.string().openapi(bountyIdParam.schema) }),
    body: jsonBody(refundBountyBodySchema),
  },
  responses: {
    200: bountyDataResponse("Bounty refunded."),
    400: errorResponse("Bounty not found, already finalised, maintainer mismatch, or validation failed."),
    409: errorResponse(
      "`expectedVersion` no longer matches the stored bounty; the response carries the current version and status."
    ),
  },
});

registry.registerPath({
  method: "post",
  path: "/api/bounties/:id/cancel",
  tags: ["Bounties"],
  summary: "Cancel an open bounty",
  description:
    "Cancels an `open` bounty before any contributor has reserved it. " +
    "Transitions the bounty to `refunded`, records a `canceledAt` timestamp, and returns the full escrow (no fee). " +
    "Cannot be called on `reserved`, `submitted`, `released`, or already `refunded` bounties. " +
    "Only the maintainer address recorded on the bounty may call this endpoint. " +
    "Rate-limited to **5 requests per IP per minute**.",
  request: {
    params: z.object({ id: z.string().openapi(bountyIdParam.schema) }),
    body: jsonBody(maintainerActionSchema),
  },
  responses: {
    200: bountyDataResponse("Bounty canceled."),
    400: errorResponse("Bounty not found, not open, maintainer mismatch, or validation failed."),
  },
});

registry.registerPath({
  method: "patch",
  path: "/api/bounties/:id/notes",
  tags: ["Bounties"],
  summary: "Update bounty notes",
  description:
    "Updates the maintainer notes for a bounty. " +
    "Only the maintainer address recorded on the bounty may call this endpoint. " +
    "Notes are limited to 2000 characters. " +
    "Rate-limited to **5 requests per IP per minute**.",
  request: {
    params: z.object({ id: z.string().openapi(bountyIdParam.schema) }),
    body: jsonBody(updateNotesSchema),
  },
  responses: {
    200: bountyDataResponse("Notes updated successfully."),
    400: errorResponse("Bounty not found, maintainer mismatch, or validation failed."),
  },
});

registry.registerPath({
  method: "get",
  path: "/api/open-issues",
  tags: ["Open Issues"],
  summary: "List open feature requests",
  description:
    "Returns a curated static list of open feature requests and contribution opportunities for the Stellar Bounty Board project itself.",
  responses: {
    200: jsonResponse("Array of open issues.", z.object({ data: z.array(openIssueSchema) })),
  },
});

const globalMetricsSchema = z
  .object({
    totalBounties: z.number().int().openapi({ example: 42, description: "Total number of bounties created." }),
    openCount: z.number().int().openapi({ example: 10, description: "Number of bounties with status 'open'." }),
    reservedCount: z.number().int().openapi({ example: 5, description: "Number of bounties with status 'reserved'." }),
    submittedCount: z.number().int().openapi({ example: 3, description: "Number of bounties with status 'submitted'." }),
    releasedCount: z.number().int().openapi({ example: 20, description: "Number of bounties with status 'released'." }),
    refundedCount: z.number().int().openapi({ example: 2, description: "Number of bounties with status 'refunded'." }),
    expiredCount: z.number().int().openapi({ example: 2, description: "Number of bounties with status 'expired'." }),
    totalFunded: z.number().openapi({ example: 1250.5, description: "Sum of all bounty amounts in XLM." }),
    totalReleased: z.number().openapi({ example: 850.0, description: "Sum of released bounty amounts in XLM." }),
    uniqueMaintainers: z.number().int().openapi({ example: 8, description: "Count of unique maintainer addresses." }),
    uniqueContributors: z.number().int().openapi({ example: 15, description: "Count of unique contributor addresses." }),
  })
  .openapi("GlobalMetrics");

registry.register("GlobalMetrics", globalMetricsSchema);

registry.registerPath({
  method: "get",
  path: "/api/stats",
  tags: ["Stats"],
  summary: "Global platform metrics",
  description:
    "Returns aggregate statistics for the entire platform including bounty status counts, " +
    "total funded and released amounts, and unique participant counts. " +
    "Response is cached with a **30-second TTL** to reduce computation overhead.",
  responses: {
    200: jsonResponse(
      "Global platform metrics.",
      z.object({ data: globalMetricsSchema }),
    ),
    500: errorResponse("Failed to compute global stats."),
  },
});

const leaderboardEntrySchema = z
  .object({
    address: z.string().openapi({ example: "GBBB...BBB", description: "Contributor Stellar address." }),
    totalXlm: z.number().openapi({ example: 350.5, description: "Total XLM received from released bounties." }),
    bountiesCompleted: z.number().int().openapi({ example: 3, description: "Number of released bounties completed." }),
  })
  .openapi("LeaderboardEntry");

registry.register("LeaderboardEntry", leaderboardEntrySchema);

registry.registerPath({
  method: "get",
  path: "/api/leaderboard",
  tags: ["Leaderboard"],
  summary: "Contributor leaderboard",
  description:
    "Returns the top 10 contributors ranked by total XLM received from released bounties. " +
    "Ties are broken by the number of bounties completed. " +
    "Returns an empty array when no bounties have been released yet.",
  responses: {
    200: jsonResponse(
      "Top 10 contributors by XLM earned.",
      z.object({ data: z.array(leaderboardEntrySchema) }),
    ),
  },
});

const publicConfigSchema = z
  .object({
    feeBps: z.number().int().min(0).max(10_000).openapi({
      example: 250,
      description: "Protocol fee in basis points (250 = 2.5%). 0 means no protocol fee.",
    }),
    disputeWindowSeconds: z.number().int().min(0).openapi({
      example: 86400,
      description: "Seconds that must elapse after a dispute is raised before an arbiter can resolve it.",
    }),
    minBountyAmount: z.number().positive().openapi({
      example: 1,
      description: "Minimum allowed bounty amount in the payment token.",
    }),
    maxBountyAmount: z.number().positive().openapi({
      example: 10000,
      description: "Maximum allowed bounty amount in the payment token.",
    }),
    supportedTokens: z.record(z.string()).openapi({
      example: { XLM: "CAS3J7YBBURBV347V3UAEAOAT2IZU7QHWG7YWCOOOFLBEBGKND655DHA" },
      description: "Allowed token symbols mapped to their Soroban contract addresses.",
    }),
    defaultReservationTtlSeconds: z.number().int().positive().openapi({
      example: 604800,
      description: "Default reservation TTL in seconds (7 days = 604800). After this window a reservation returns to open.",
    }),
    network: z.string().openapi({
      example: "testnet",
      description: "Stellar network the backend is connected to (mainnet, testnet, or futurenet).",
    }),
  })
  .openapi("PublicConfig");

registry.register("PublicConfig", publicConfigSchema);

registry.registerPath({
  method: "get",
  path: "/api/config",
  tags: ["System"],
  summary: "Public runtime configuration",
  description:
    "Returns non-sensitive runtime values that the frontend and contract-interaction layer " +
    "need to stay in sync with the backend without hardcoding anything.\n\n" +
    "**Included:** fee bps, dispute window, min/max bounty amounts, supported token addresses, " +
    "default reservation TTL, and network label.\n\n" +
    "**Never included:** API keys, database connection strings, webhook secrets, " +
    "maintainer public keys, or any other internal-only setting.\n\n" +
    "Response is cached with `Cache-Control: public, max-age=300` (5 min) since these values rarely change.",
  responses: {
    200: jsonResponse("Public runtime configuration.", z.object({ data: publicConfigSchema })),
    500: errorResponse("Failed to build configuration."),
  },
});

registry.registerPath({
  method: "get",
  path: "/api/audit-log",
  tags: ["Admin"],
  summary: "List all audit logs (admin-only)",
  description:
    "Admin-only endpoint that returns a paginated view of all audit log records. Requires a valid x-admin-api-key header.",
  request: {
    query: z.object({
      limit: z.number().int().min(1).max(200).optional().openapi({
        example: 50,
        description: "Maximum number of log records to return (1-200, default 50)",
      }),
      offset: z.number().int().min(0).optional().openapi({
        example: 0,
        description: "Zero-based offset into the audit log list",
      }),
      actor: z.string().optional().openapi({
        description: "Filter logs by actor (Stellar address)",
        example: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
      }),
      transition: z.string().optional().openapi({
        description: "Filter logs by transition type",
        example: "release",
      }),
      bountyId: z.string().optional().openapi({
        description: "Filter logs by bounty ID",
        example: "BNT-0001",
      }),
      fromStatus: z.string().optional().openapi({
        description: "Filter logs by fromStatus",
        example: "submitted",
      }),
      toStatus: z.string().optional().openapi({
        description: "Filter logs by toStatus",
        example: "released",
      }),
    }),
  },
  responses: {
    200: jsonResponse("Paginated list of audit logs", bountyAuditLogListResponseSchema),
    401: errorResponse("Invalid or missing x-admin-api-key header"),
  },
});

// ---------------------------------------------------------------------------
// Notification preference API
// ---------------------------------------------------------------------------

const notificationChannelChoiceSchema = z.object({
  email: z.boolean(),
  webhook: z.boolean(),
  push: z.boolean(),
});

const notificationPreferenceSchema = z.object({
  address: z.string(),
  optIn: z.boolean(),
  email: z.string().optional(),
  webhookUrl: z.string().optional(),
  channels: notificationChannelChoiceSchema.optional(),
  events: z.record(z.boolean()).optional(),
  updatedAt: z.number().optional(),
});

const notificationPreferenceResponseSchema = z.object({
  address: z.string(),
  optedIn: z.boolean(),
  channels: notificationChannelChoiceSchema,
  events: z.record(z.boolean()),
  preference: notificationPreferenceSchema.nullable(),
  supportedTransitions: z.array(z.string()),
});

registry.register("NotificationChannelChoice", notificationChannelChoiceSchema);
registry.register("NotificationPreference", notificationPreferenceSchema);
registry.register("NotificationPreferenceResponse", notificationPreferenceResponseSchema);

const notificationAuthHeaders = z.object({
  "x-stellar-public-key": z.string().openapi({
    description:
      "Address whose notification preference is being changed. Must match the path or body address.",
  }),
  "x-stellar-signature": z.string().openapi({
    description:
      "Signature over the raw JSON request body from the address whose preference is being changed.",
  }),
});

const notificationPreferenceDataResponse = (description: string) =>
  jsonResponse(description, z.object({ data: notificationPreferenceResponseSchema }));

const addressParam = {
  name: "address",
  in: "path" as const,
  required: true,
  description: "Notification address (trimmed, non-empty, max 254 characters).",
  schema: { type: "string" as const, example: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF" },
};

registry.registerPath({
  method: "post",
  path: "/api/notifications/opt-in",
  tags: ["Notifications"],
  summary: "Set notification opt-in preference",
  description:
    "Creates or replaces the notification preference for an address. Repeating the same address is an idempotent upsert " +
    "(HTTP 200) and omitting stored contact fields preserves them. `optIn` must be a boolean; `email` must be a valid " +
    "email address; `webhookUrl` must be an https URL. Unknown fields are rejected with HTTP 400.",
  request: {
    headers: notificationAuthHeaders,
    body: jsonBody(notificationOptInBodySchema),
  },
  responses: {
    200: jsonResponse("Stored preference.", z.object({ data: notificationPreferenceSchema })),
    400: errorResponse("Invalid address, optIn, or contact field."),
    401: errorResponse("Missing or invalid Stellar signature."),
    403: errorResponse("Signer public key does not match the preference address."),
  },
});

registry.registerPath({
  method: "get",
  path: "/api/notifications/opt-in/{address}",
  tags: ["Notifications"],
  summary: "Get notification opt-in preference",
  description:
    "Returns the stored opt-in state and preference for an address. Addresses are trimmed before lookup; an invalid " +
    "address returns HTTP 400.",
  request: { params: z.object({ address: z.string().openapi(addressParam.schema) }) },
  responses: {
    200: jsonResponse(
      "Stored opt-in preference.",
      z.object({
        data: z.object({
          address: z.string(),
          optedIn: z.boolean(),
          preference: notificationPreferenceSchema.nullable(),
          supportedTransitions: z.array(z.string()),
        }),
      })
    ),
    400: errorResponse("Invalid address."),
  },
});

registry.registerPath({
  method: "get",
  path: "/api/notification-preferences/{address}",
  tags: ["Notifications"],
  summary: "Get stored notification preferences",
  description:
    "Returns the stored address, opt-in state, channel choice, event choices, and supported transitions. The response " +
    "preserves the stored channel choice and address after repeated toggles.",
  request: { params: z.object({ address: z.string().openapi(addressParam.schema) }) },
  responses: {
    200: notificationPreferenceDataResponse("Stored notification preferences."),
    400: errorResponse("Invalid address."),
  },
});

registry.registerPath({
  method: "put",
  path: "/api/notification-preferences/{address}",
  tags: ["Notifications"],
  summary: "Update notification preferences",
  description:
    "Updates the preference for the path address. If `address` is also present in the body it must match the path " +
    "(HTTP 400 otherwise). `optIn` defaults to true when omitted; a body address cannot target another address. " +
    "Omitted contact fields and channel choices stay stored. Requires a signed caller whose public key matches the address.",
  request: {
    headers: notificationAuthHeaders,
    params: z.object({ address: z.string().openapi(addressParam.schema) }),
    body: jsonBody(notificationPreferencesBodySchema),
  },
  responses: {
    200: notificationPreferenceDataResponse("Updated notification preferences."),
    400: errorResponse("Invalid address, optIn, contact field, channel choice, or event map."),
    401: errorResponse("Missing or invalid Stellar signature."),
    403: errorResponse("Signer public key does not match the preference address."),
  },
});

registry.registerPath({
  method: "put",
  path: "/api/notification-preferences",
  tags: ["Notifications"],
  summary: "Update notification preferences by body address",
  description:
    "Same validation, authorization, and response as PUT /api/notification-preferences/{address}, with `address` supplied " +
    "in the request body.",
  request: {
    headers: notificationAuthHeaders,
    body: jsonBody(notificationPreferencesBodySchema),
  },
  responses: {
    200: notificationPreferenceDataResponse("Updated notification preferences."),
    400: errorResponse("Invalid or missing address, optIn, contact field, channel choice, or event map."),
    401: errorResponse("Missing or invalid Stellar signature."),
    403: errorResponse("Signer public key does not match the preference address."),
  },
});

const pushSubscriptionSchema = z.object({
  endpoint: z.string().openapi({ example: "https://push.example.test/subscription" }),
  keys: z.object({ p256dh: z.string(), auth: z.string() }),
  createdAt: z.number(),
});

registry.registerPath({
  method: "post",
  path: "/api/notification-preferences/push",
  tags: ["Notifications"],
  summary: "Register browser push subscription",
  description: "Registers or refreshes an https browser push endpoint. Re-subscribing with the same endpoint is idempotent.",
  request: {
    body: jsonBody(
      z.object({
        endpoint: z.string(),
        keys: z.object({ p256dh: z.string(), auth: z.string() }),
      })
    ),
  },
  responses: {
    201: jsonResponse("Stored push subscription.", z.object({ data: pushSubscriptionSchema })),
    400: errorResponse("Invalid endpoint or keys."),
  },
});

registry.registerPath({
  method: "delete",
  path: "/api/notification-preferences/push",
  tags: ["Notifications"],
  summary: "Remove browser push subscription",
  description: "Removes a browser push subscription by https endpoint.",
  request: {
    body: jsonBody(z.object({ endpoint: z.string() })),
  },
  responses: {
    200: jsonResponse("Removal result.", z.object({ data: z.object({ removed: z.boolean() }) })),
    400: errorResponse("Invalid endpoint."),
  },
});

// ---------------------------------------------------------------------------
// Generator
// ---------------------------------------------------------------------------
export function generateOpenApiDocument() {
  const generator = new OpenApiGeneratorV31(registry.definitions);
  return generator.generateDocument({
    openapi: "3.1.0",
    info: {
      title: "Stellar Bounty Board API",
      version: "1.0.0",
      description:
        "REST API for the Stellar Bounty Board — a platform for posting, reserving, submitting, " +
        "and releasing on-chain bounties backed by Stellar tokens.\n\n" +
        "**Bounty lifecycle:** `open` → `reserved` → `submitted` → `released`\n\n" +
        "Maintainers may `cancel` an `open` bounty before reservation, or `refund` an `open` or `reserved` bounty after the deadline. " +
        "Bounties whose deadline passes are automatically transitioned to `expired`.",
    },
    servers: [{ url: "http://localhost:3001", description: "Local development server" }],
  });
}
