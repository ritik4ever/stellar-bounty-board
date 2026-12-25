# PR submission form edge and recovery states (#1804)

This document records the observable submission behaviour covered by the focused UI tests in `frontend/src/App.submissionRecovery.test.tsx`, `frontend/src/SubmissionChecklistModal.test.tsx`, and `frontend/src/api.submitIdempotency.test.ts`.

## Linked bounty and wrong-repository PR URLs

- The submission modal now shows a **Linked bounty** reference (`{repo} #{issueNumber}`) alongside the prefilled reserved contributor so contributors can verify what they are submitting against.
- GitHub pull request URLs (`https://github.com/<owner>/<repo>/pull/<number>`) are validated against the linked bounty repository before submission. A PR from another repository is rejected inline with `PR must be in the linked bounty repository (<repo>)`, keeps the modal open, and preserves the contributor, PR URL, checklist, and notes.
- Non-PR links (for example demo links or branch links) are left to the existing URL validation. Server-side repository validation still applies and its error is shown in the modal alert if a request reaches the API; the form remains populated for correction.
- Correcting the PR URL re-enables **Submit work** and sends exactly one submit request. A changed payload receives a new `Idempotency-Key`; an unchanged retry reuses the same key so the backend can deduplicate it.

## Submission idempotency and recovery

`submitBounty` now accepts an optional `options.idempotencyKey` and sends it as the `Idempotency-Key` header. The app keeps one key per `(bountyId, contributor, prLink, notes)` fingerprint for the lifetime of the open modal and clears it after a confirmed submission.

When a submit request fails, the app reads the latest bounty with `GET /api/bounties/:id`:

| Latest bounty state | UI outcome |
| --- | --- |
| `submitted` with the same contributor and PR URL | Treated as a recovered success (lost response/server error after persistence): the modal closes, the board refreshes, and no second submit is sent. |
| Reservation expired or reassigned (`status` is no longer `reserved`, or another contributor holds it) | The modal stays open with a recovery message describing the current status, preserving the linked bounty, contributor, PR URL, and notes. |
| Still reserved by the same contributor | The original API error is shown and the preserved form can be retried. |

## Reservation expiry during submission

If the reservation expires while the form is open (or another contributor takes it), the backend rejects the submit because only reserved bounties can be submitted. The UI reports that the reservation is no longer active, shows the bounty's current status, keeps all entered values in place, and does not automatically resubmit or initialize another transaction. This keeps an expired reservation from producing duplicate submissions.

## Test doubles and safety

The UI tests use a Freighter wallet double (`window.freighter`) and mocked API modules. No wallet signing, live network calls, or live funds are used, and the tests assert that `signMessage` is not invoked by the submission flow.

## Files

- `frontend/src/SubmissionChecklistModal.tsx` — linked bounty context and client-side PR repository validation.
- `frontend/src/api.ts` — optional submit idempotency key header.
- `frontend/src/App.tsx` — per-payload idempotency key, lost-response reconciliation, and reservation-expiry recovery handling.
- `frontend/src/index.css` — linked bounty panel styling.
- `frontend/src/App.submissionRecovery.test.tsx`, `frontend/src/SubmissionChecklistModal.test.tsx`, `frontend/src/api.submitIdempotency.test.ts` — focused tests.
