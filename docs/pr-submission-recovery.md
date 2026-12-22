# PR Submission Recovery

Issue: [#1801](https://github.com/ritik4ever/stellar-bounty-board/issues/1801).

## Reservation expiry during submission

When a contributor submits a PR after their reservation has expired, the backend
`POST /api/bounties/:id/submit` endpoint returns HTTP `409` with:

```json
{
  "error": "Your reservation expired before this submission was saved. Reserve the bounty again, then retry with your saved details.",
  "code": "RESERVATION_EXPIRED",
  "currentVersion": 3,
  "currentStatus": "open"
}
```

The submission form stays open and keeps the contributor address, PR URL, checklist
state, and notes. The recovery panel shows:

- **Re-reserve and retry** — reserves the bounty again for the same contributor and
  submits the preserved details with the same `Idempotency-Key`.
- **Edit details** — hides the recovery panel so the contributor can correct the form
  and submit again.

## Duplicate protection

- The frontend creates one `Idempotency-Key` for each distinct submission payload and
  reuses it on retries. Changing any field creates a new key.
- The backend scopes the key to the bounty and payload fingerprint. A repeated request
  replays the stored `200` response with `Idempotent-Replayed: true`.
- If the submission was persisted before a response-path failure, the route reads the
  stored submitted bounty and replays it instead of applying a second transition.
- The reservation retry uses its own idempotency key, so a retried reserve does not
  produce a duplicate reservation transition.

## Tests

- `backend/test/submissionRecoveryAndDisputeIdempotency.test.ts`
- `frontend/src/App.submission-recovery.test.tsx`
- `frontend/src/SubmissionChecklistModal.test.tsx`
