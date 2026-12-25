# Maintainer Review Action Recovery

Issue #1806 asks the frontend to handle a maintainer release (or refund) whose result is unknown after Freighter has already signed the request.

## What changed

Maintainer release and refund actions now share a recovery flow implemented by
`useMaintainerActionRecovery` (`frontend/src/hooks/useMaintainerActionRecovery.ts`)
and rendered by `MaintainerReviewRecovery`
(`frontend/src/components/MaintainerReviewRecovery.tsx`).

When a signed request finishes with an unknown outcome:

1. **Entered data is preserved.** The transaction hash entered in the prompt is
   stored together with the signed payload, signer public key, and a generated
   `Idempotency-Key`. The recovery panel shows the bounty ID, transaction hash
   (or "Not provided"), and idempotency key.
2. **Unknown outcomes are separated from definitive rejections.** Network
   failures, timeouts, `408`/`429`, and `5xx` responses (including
   `OUTCOME_UNKNOWN`) produce the recovery panel. Definitive `4xx` rejections
   keep the existing error toast behavior, after one status recheck in case the
   transition already landed.
3. **Retry is duplicate-safe.** Before retrying, the frontend fetches the bounty:
   - If the action's terminal status is already present (`released` for release,
     `refunded` for refund), it reconciles as success and does not send another
     request.
   - Otherwise it rebuilds the payload from the preserved fields (same
     transaction hash, maintainer, bounty, and action), uses a strictly newer
     timestamp, asks Freighter to sign again (the backend rejects replayed
     signatures), and sends with the **same `Idempotency-Key`**. The backend's
     idempotency cache and status guards prevent a second escrow/payout
     transition.
   - If Freighter is disconnected, the account changed, or signing fails, the
     recovery panel stays open with the preserved data and an explanatory error.
4. **Correction path.** **Check status** re-fetches the bounty. Released/refunded
   reconciles and closes the panel; a still-submitted bounty reports that state
   and keeps Retry available. **Dismiss** closes the panel so the maintainer can
   start a fresh attempt with a new prompt and key.
5. **No silent fetch retries.** `releaseBountySigned` and `refundBountySigned`
   send `Idempotency-Key` when supplied and disable the generic read-retry loop,
   surfacing an `ApiRequestError` with HTTP status/code/request ID so the UI can
   distinguish unknown results from rejections.

The recovery panel is rendered on the main dashboard and on detailed bounty
routes so actions triggered from either surface keep the same recovery UI.
`MaintainerDashboard` now renders `statusCopy[status].label` instead of the
whole status-copy object, so the dashboard and its release controls render
without crashing.

## Tests

- `frontend/src/hooks/useMaintainerActionRecovery.test.tsx` — unknown release
  and refund results, preserved transaction hash and idempotency key across
  retry, fresh signature/timestamp, status reconciliation without a duplicate
  send, check-status behavior, wallet disconnect preservation, and existing
  wallet validation.
- `frontend/src/components/MaintainerReviewRecovery.test.tsx` — accessible
  rendering of transaction reference, controls, busy states, and callbacks.
- `frontend/src/api.signedMaintainer.test.ts` — `Idempotency-Key` header
  forwarding, no automatic retry for signed actions, and `ApiRequestError`
  status metadata.

All tests use mocked Freighter/API doubles; no live funds or testnet
transactions are involved.
