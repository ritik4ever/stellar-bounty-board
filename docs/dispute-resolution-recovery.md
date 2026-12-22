# Dispute Resolution Panel: Boundary and Timeout Recovery

Issue: [#1814](https://github.com/ritik4ever/stellar-bounty-board/issues/1814).

## UI behavior

The dispute panel (`frontend/src/DisputePanel.tsx`) supports two flows:

1. **Raise a dispute** (`submitted` status): the contributor can raise a dispute while
   `now <= deadlineAt`. The exact deadline boundary is allowed; one second past the
   deadline the button is disabled and the window is shown as expired.
2. **Arbiter resolution** (`disputed` status): an authorized arbiter chooses
   **Release to Contributor** (escrow destination: contributor) or
   **Refund to Maintainer** (escrow destination: maintainer).

## Authorized arbiter check

When `configuredArbiterAddress` is provided, the panel rejects any other address before
calling the API. The backend also enforces `ARBITER_ADDRESS` when configured and returns
`400` for an unauthorized arbiter without changing the bounty or escrow state.

## Timeout recovery and no duplicate submission

- Resolution buttons ignore clicks while a request is in flight.
- Each distinct `(bounty, arbiter, decision, tx hash)` resolution gets one
  `Idempotency-Key`. Retrying the same decision after a timeout reuses that key.
- The backend `POST /api/bounties/:id/resolve-dispute` route scopes the key to the
  bounty and decision fingerprint. A replay returns the original `200` response with
  `Idempotent-Replayed: true`. Reusing the key for a different decision returns `422`.
- On an ambiguous timeout, the panel preserves the arbiter address and transaction hash
  and shows a clear retry note. The settlement is not submitted twice.

## Tests

- `frontend/src/DisputePanel.test.tsx` — boundary, authorized arbiter, release/refund
  destinations, timeout recovery with the same idempotency key, and double-click guard.
- `backend/test/submissionRecoveryAndDisputeIdempotency.test.ts` — unauthorized arbiter
  rejection, replay without a duplicate payout event, and conflicting decision rejection.
