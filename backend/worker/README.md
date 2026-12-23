# Soroban Contract Event Indexer Worker

This worker polls Soroban contract events and normalizes them for backend use. It is isolated from the main API server and can be run as a separate process.

## How It Works

- Polls the Soroban RPC endpoint for contract events (create, reserve, submit, release, refund, dispute)
- Decodes Soroban XDR topics and values, then normalizes events into backend-friendly records. For `(Bounty, Submit)`, the record includes the bounty ID and contributor from the `BountySubmitted` payload without a follow-up contract read. For `(Bounty, Refund)`, the record includes the bounty ID, maintainer, token, refunded amount, and refunded timestamp from the `BountyRefunded` payload; one event represents one committed refund and does not require a follow-up contract read. For `(Bounty, Dispt)`, the record includes the bounty ID, contributor, and arbiter from the `BountyDisputed` payload without a follow-up contract read. For `(Bounty, Releas)`, the record includes the bounty ID, contributor, maintainer, and released amount from the `BountyReleased` payload without a follow-up contract read.
- Appends new events to a local file (`indexed-events.json`) and saves a cursor checkpoint (`indexed-events.cursor.json`) after each page, so an interrupted backfill resumes where it stopped instead of replaying the whole ledger
- Handles errors gracefully so failures do not affect the main API server

## Event Topics

Events are emitted by the contract with a two-element topic array of the form
`(Symbol("Bounty"), Symbol("<Transition>"))`. The worker maps the second topic to a
stable event type string:

| Topic[1]   | `event.type` | Payload struct     | Extracted fields                             |
|------------|--------------|------------------|---------------------------------------------------|
| `Create`   | `create`      | `BountyCreated`    | bounty ID, maintainer, amount 
|CrtEvent	created	BountyCreatedEvent	bounty ID, maintainer, token, amount, repo, issue number, title, deadline, protocol fee bps, dispute window override, created at
| `Reserv`   | `reserve`     | `BountyReserved`   | bounty ID, contributor                            |
| `ReservEvt` | `reserve`     | `BountyReservedEvent` | bounty ID, contributor, reservedAt, bountyStatusAfterReserve |
| `Submit`   | `submit`      | `BountySubmitted`  | bounty ID, contributor                            |
| `Releas`   | `release`      | `BountyReleased`   | bounty ID, contributor, maintainer, amount           |
| `Refund`   | `refunde`      | `BountyRefunded`   | bounty ID, maintainer, token, amount, refunded_at  |
| `Dispt`    | `disputed`     | `BountyDisputed`    | bounty ID, contributor, arbiter                      |

### Reserve event

`reserve_bounty` emits two events:

- A legacy lightweight event with the topic `(Bounty, Reserv)` and a `BountyReserved` payload containing `bounty_id` and `contributor`.
- A structured event with the topic `(Bounty, ReservEvt)` and a `BountyReservedEvent` payload containing `bounty_id`, `contributor`, `reserved_at`, and `bounty_status_after_reserve`. The worker normalizes this into a record with `type: "reserve"`, the bounty ID, the contributor, the reservedAt timestamp, and the post-reservation status -- all derived from the event payload alone. No follow-up contract read is required to react to the reserve transition.

The legacy `(Bounty, Reserv)` event is unchanged and still maps to `type: "reserve"`.

### Release event

`release_bounty` emits a structured event with the topic `(Bounty, Releas)` and a
`BountyReleased` payload containing `bounty_id`, `contributor`, `maintainer`, and `amount`.
The worker normalizes this into a record with `type: "release"`, the bounty ID, the
contributor, the maintainer, and the released amount -- all derived from the event
payload alone. No follow-up contract read is required to react to the release
transition.

### Create event

`create_bounty` emits a structured event with the topic `(Bounty, CrtEvent)` and a `BountyCreatedEvent` payload containing `bounty_id`, `maintainer`, `token`, `amount`, `repo`, `issue_number`, `title`, `deadline`, `protocol_fee_bps`, `dispute_window_override`, and `created_at`. The worker normalizes this into a record with `type: "created"` and the same fields in camelCase, all derived from the event payload alone. No follow-up contract read is required to react to the create transition.

The older `(Bounty, Create)` event is unchanged and still maps to `type: "create"`.

## Usage

1. Set environment variables:
   - `SOROBAN_CONTRACT_ID` (required): The contract ID to index
   - `SOROBAN_RPC_URL` (optional): Soroban RPC endpoint (default: `https://rpc-futurenet.stellar.org`)
   - `SOROBAN_START_LEDGER` (required on a fresh install): Ledger to start the first backfill from; ignored once a cursor checkpoint exists
   - `SOROBAN_POLL_INTERVAL` (optional): seconds between polls (default: `10`)
   - `SOROBAN_INDEXER_MAX_RETRIES` (optional): attempts per page before giving up until the next poll; whole number >= 1 (default: `5`)
   - `SOROBAN_INDEXER_INITIAL_BACKOFF_MS` (optional): delay before the first retry in milliseconds, doubling on each further attempt (default: `1000`)
   - `SOROBAN_INDEXER_CURSOR_FILE` (optional): cursor checkpoint path (default: `indexed-events.cursor.json` next to the events file)

   Invalid values (non-numeric, zero, negative) fall back to the default rather than failing. The effective values are logged once at startup (`[Indexer] Effective config: ...`).

2. Run the worker:

```bash
cd backend/worker
node indexer.js
```

## Backfill and restart safety

The worker calls the Soroban JSON-RPC `getEvents` method and fetches **one page
per poll** (limit 100), using the RPC cursor. After normalizing a page it writes
the events file atomically, then writes the cursor checkpoint atomically. On a
restart it resumes from that cursor. Older installs with no checkpoint fall back
to the last event ID in `indexed-events.json`; a completely fresh install needs
`SOROBAN_START_LEDGER`.

If the RPC request fails, or the process dies before the checkpoint is written,
the cursor stays on the last committed page. The next poll retries that page.
Replayed events are deduplicated by event ID, so a page that was already written
is not written twice. A missing page is therefore retried, and committed effects
are neither lost nor duplicated.

`backend/test/workerBackfill.test.ts` covers overlapping pages, a failure
between pages, and resumption from the stored cursor.

### Cursor input validation (#1932)

Live polling treats checkpoint and RPC paging tokens as untrusted input. Tokens
must be non-empty strings of at most 256 ASCII characters from
`[A-Za-z0-9+/=_-]`, matching the operator backfill policy. Values are neither
trimmed nor coerced. This applies to the response cursor and every event's
`cursor`, `id`, `paging_token`, and `pagingToken` when present, before the page
can write events or advance its checkpoint. A missing/non-array `events` page,
a malformed event, or a JSON-RPC error also leaves both files unchanged.

A missing checkpoint can resume from the last persisted event ID. An unreadable
or invalid checkpoint can recover the same way, but only with a valid persisted
ID; otherwise polling stops without an RPC call or falling back to a new ledger.
Repair the checkpoint from trusted history before restarting. A fresh store
requires a positive uint32 `SOROBAN_START_LEDGER` (a number or decimal digit
string). Valid empty pages may advance the RPC cursor without rewriting events.

The events-before-cursor write order and replay deduplication are unchanged:
two distinct IDs in one ledger remain distinct across checkpoint write failure
and restart. Diagnostics omit raw cursors, checkpoint contents, and error text
from the provider or filesystem, which may contain secrets.

This background worker has no public cursor-input endpoint. Its configuration
and file paths are operator-controlled; filesystem permissions and the selected
RPC provider remain trust boundaries. Operator-triggered backfill still requires
its existing token authentication before request validation or RPC access.
Cursor syntax validation does not authenticate an RPC provider or a local file.

Regression coverage: `npm --prefix backend test -- test/indexerCursorValidation.test.ts`.
All fixtures use temporary files and mocked RPC responses, with no live funds.

### Multi-event ledger cursor boundary behavior

When multiple events occur within the same ledger (sharing the same `ledger` sequence number but possessing distinct event IDs and paging tokens):
- The indexer processes all events in strict sequential order.
- Each event is normalized with its `ledger` sequence number (`ledger: Number(event.ledger)`).
- All events within the ledger are recorded without dropping any event.
- Deduplication against existing event IDs (`knownIds`) prevents duplicate entries.
- The stored cursor (`nextCursor`) checkpoints to the latest event's paging token / ID (or `result.cursor`).
- On restart or resumption from that cursor, subsequent polls begin strictly after that boundary, ensuring no events in the ledger are skipped or duplicated.
- **Restart between event write and cursor persistence (#1934, SBB-2026-462):** Because `indexed-events.json` is written atomically before `indexed-events.cursor.json`, a crash or write failure between the two writes leaves the cursor at the previous checkpoint (or missing/unreadable, falling back to the last persisted event ID). Failed atomic writes clean up their unique temporary files, `startWorker` serializes overlapping poll ticks, and on restart replayed events are deduplicated by `id` or `(ledger, event_index)` chain position, ensuring each confirmed event is applied once in order and the cursor checkpoint heals on the next successful poll.

## JSON bounty store crash boundary (#1920, SBB-2026-455)

Workers and jobs that drive the funding, reservation, submission, and payout flow
commit bounty state through the JSON store in `backend/src/services/bountyStore.ts`.
Every durable write goes through `atomicWriteJson`: the serialized payload is written
to a unique sibling temp file (`.<store>.tmp-<pid>-<timestamp>`), flushed with
`fs.fsyncSync`, renamed over the target (`bounties.json` or
`bounties.audit.json`), and the containing directory is then fsynced so the rename
survives power loss. Status transitions commit the new status, the incremented
`version`, and the appended `events[]` entry in that single atomic write, with the
audit append coupled and rolled back on failure (`persistTransitionWithAudit`).

- **Crash between the temp-file write and the rename:** nothing is committed. The
  durable store keeps the prior version and event history, and the stranded temp
  payload is inert; the next store open sweeps temp files stranded longer than five
  minutes (younger temp files are preserved so a concurrent in-flight writer in
  another process is never disturbed). A replayed transition then commits exactly
  once: one version bump, one appended event, one audit record, and a second replay
  is rejected without duplicating any of them.
- **Crash between the store rename and the audit append:** the committed record
  keeps exactly one durable version and a complete `events[]` history. A replayed
  transition is rejected as a status conflict instead of duplicating state, and the
  Postgres audit backfill (`backfillBountiesToPostgresAuditLog`) reconstructs the
  missing audit trail from the persisted event history once, staying idempotent
  across reruns.
- **Flush failure:** a failed payload fsync fails the write closed before the
  rename, leaving the prior durable version and its event history intact, with the
  failed write's temp file removed.

Regression coverage:
`npm --prefix backend test -- test/jsonBountyStoreCrashRecovery.test.ts`
(alongside `test/jsonBountyStoreBoundary.test.ts` for the audit-append failure
rollback). All fixtures use isolated temporary store and audit files; no RPC
endpoints, webhooks, or live funds are involved.

## Event backfill

`eventBackfill.js` re-reads a bounded ledger range and merges the events into
the same `indexed-events.json` file the live worker uses. It is an operator
tool, not a public endpoint.

### Security model

Backfill input is untrusted, so every run must be authenticated and validated
before any RPC call:

- `SOROBAN_BACKFILL_TOKEN` must be set; if it is missing, **every** request is
  rejected (fail closed).
- The operator token is supplied only through the environment, never through
  `--input` or the command line, so it does not land in shell history or
  process listings. It is compared in constant time and never appears in logs
  or error messages.
- The request may contain only `startLedger`, `endLedger` and `cursor`.
  Unknown fields (an `rpcUrl`, `contractId`, `events`, …) are rejected so a
  caller cannot redirect the job or inject events.
- The RPC endpoint and contract ID come from the environment
  (`SOROBAN_RPC_URL`, `SOROBAN_CONTRACT_ID`). RPC failures are reported as a
  generic message because providers may embed an API key in the endpoint URL.
- A response is validated before anything is written: `result.latestLedger`
  must be present, `result.events` must be an array (a missing page is an
  error, not an empty page), and every event must belong to the configured
  contract, have a usable id, an integer ledger and an XDR topic list. An
  undecodable event rejects the whole page.

### Usage

```bash
SOROBAN_BACKFILL_TOKEN=... SOROBAN_CONTRACT_ID=C... node eventBackfill.js \
  --input '{"startLedger": 1000, "endLedger": 1500}'
```

`--input` also accepts `@path/to/request.json`. The request schema:

| Field        | Type                     | Rules                                                  |
|--------------|--------------------------|--------------------------------------------------------|
| `startLedger`| positive integer         | Inclusive start of the range                           |
| `endLedger`  | positive integer         | Inclusive end; `startLedger <= endLedger`             |
| `cursor`     | short paging token       | Optional, max 256 chars of `[A-Za-z0-9+/=_-]`         |

The range is capped at 5,000 ledgers and 50 RPC pages per run so a single
invocation stays bounded; use several runs for larger ranges.

### Backfill boundary behavior (#1935)

The first RPC page response includes a `latestLedger` value that reflects the
network's current finalized tip. Backfill uses this to enforce a hard boundary:

- **Effective end = min(endLedger, latestLedger − 1).** The ledger at
  `latestLedger` may still be open to live polling, so it is excluded. This
  prevents backfill and the live worker from writing the same ledger
  concurrently, which would otherwise produce a race condition at the boundary.
- **Warning on clamp.** When the requested `endLedger` is reduced, a
  `[Backfill] endLedger clamped …` line is logged and the final result carries
  `effectiveEndLedger` so callers can confirm which ledgers were actually
  covered.
- **Rejection when nothing to backfill.** If `startLedger > latestLedger − 1`
  (the entire requested range is at or beyond the tip), the run is rejected with
  `invalid_request` before any event is persisted. No partial state is written.
- **Existing live-polled events are preserved.** The deduplication logic is
  unchanged: events already in `indexed-events.json` (regardless of whether
  they were written by live polling or a previous backfill run) are never
  removed or rewritten. Only unseen events are appended.

### Overlap, retries and failure isolation

- **Overlapping live polling:** events are deduplicated by chain identity
  (`id`, or ledger + event index when there is no id). Existing entries in
  `indexed-events.json`, including those written by live polling, are never
  removed or rewritten; only unseen events are appended.
- **Whole-ledger retry:** a page is merged and the sidecar cursor
  (`indexed-events.json.backfill-cursor.json`) advanced only after the merge
  succeeds. If the RPC page, decoding, or the merge fails, the cursor stays at
  the last fully merged ledger and the next run re-reads that ledger from the
  start. Deduplication makes the re-read a no-op.
- **Crash between merge and cursor write:** the events are already durable and
  uniquely identified; the retry counts them as skipped and advances the
  cursor.
- **Out-of-range events:** events newer than `effectiveEndLedger` are not
  persisted. The effective end is always at most `latestLedger − 1` (see
  boundary behavior above).
- The exit code is non-zero for any rejected or failed run, and the error
  message includes a stable code (`unauthorized`, `invalid_request`,
  `missing_rpc_page`, `malformed_rpc_response`, `malformed_event`,
  `store_error`).

### Lifecycle replay and failure verification (#1939)

- **Complete events without duplicate transitions:** Under concurrency between live polling and operator backfill, events across the full bounty lifecycle (`created`, `reserve`, `submit`, `release`) are verified. When live polling has already indexed initial transitions (e.g., `created` and `reserve` in ledger 100), and backfill subsequently processes an overlapping range (ledgers 100-101) containing `submit` and `release`, existing events are preserved and the remaining transitions are appended in strict chronological order with zero duplicate transitions.
- **Missing RPC page and failure isolation:** If an RPC page fails or omits the `events` field, backfill rejects with `missing_rpc_page` or `malformed_rpc_response`. Partial or unverified events are never written to disk, and the sidecar cursor remains anchored at the last verified ledger boundary.
- **Whole-ledger retry across restarts:** When retrying after a failure or process restart, backfill re-reads from the last committed ledger. Events already present in the store are deduplicated by chain position and event ID (`backfillEventKey`), allowing the remaining events to be merged safely without duplicating any lifecycle transition.

### Backfill outcome tracing (#1938)

`runEventBackfill` records structured `[BackfillTrace]` entries (returned in `result.traces`, emitted via `onTrace`, and logged via `logger`) so operators can distinguish pending events from committed transitions without exposing raw tokens or RPC secrets:

- **`pending` (`whole_ledger_retry` / `page_fetched`):** Emitted before any store merge or cursor commit, recording redacted SHA-256 references (`redactBackfillRef`) for the paging cursor (`cursorRef`) and normalized event keys (`eventRefs`).
- **`committed` (`page_committed` / `whole_ledger_retry_deduped`):** Emitted only after `store.merge` and `store.saveCursor` succeed, recording `eventsAdded`, `eventsSkipped`, and `committedCursor`.
- **`failed` (`missing_rpc_page` / `rpc_request_failed` / `page_validation_failed`):** Emitted when an RPC page is missing or invalid, recording `errorCode`, `cursorRef`, and `storedCursor` before rejecting, so a missing page is never mistaken for a committed transition.

## Architecture

- The worker is completely isolated from the main API server.
- It can be run as a background process or managed by a process manager (e.g., PM2, systemd).
- Events are normalized using a mapping function and stored for backend consumption.
- Extend the normalization logic as the contract evolves.

## Extending

- Replace file storage with a database for production use.
- Add more robust error handling and alerting as needed.
- Integrate with backend API or event consumers if required.

---

For questions, see the main [README.md](../READMEO.md) or open an issue.
