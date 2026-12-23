# Contributor reservation recovery, accessibility, and narrow-width layout

Issues: #1796 (recovery), #1797 (accessibility), #1798 (narrow width), #1799 (edge-state tests).
Batch: SBB-2026-327 .. SBB-2026-330.

## What changed

The Reserve action no longer asks for the contributor address through
`window.prompt`. It opens an accessible `<dialog>` (`ReserveBountyDialog`) that:

- Shows the bounty **owner** (repository owner), **current version**, and
  **reservation status** (plus the reserved contributor, when reserved) before
  reserving.
- Sends the version the contributor reviewed as `expectedVersion` on
  `POST /api/bounties/:id/reserve`.
- Keeps the entered Stellar address when a request fails or conflicts.
- Sends at most one reserve request per explicit click (in-flight guard and
  disabled controls), and `reserveBounty` does not retry POSTs automatically,
  so a transient error cannot replay a reservation. The backend already
  guarantees one committed transition per version.

## Version conflict recovery (#1796)

The backend still answers a stale `expectedVersion` with `409`:

```json
{
  "error": "Only open bounties can be reserved. Bounty is at version 2, not the expected version 1. Refresh the bounty and retry.",
  "code": "BOUNTY_VERSION_CONFLICT",
  "currentVersion": 2,
  "currentStatus": "reserved",
  "requestId": "..."
}
```

`frontend/src/api.ts` now throws `ApiError` with `status`, `code`,
`currentVersion`, and `currentStatus` so the dialog can show the exact state.

When a conflict arrives:

1. The dialog shows a `role="alert"` **Version conflict** banner with the latest
   version and status, and updates its owner/version/status summary.
2. The entered address stays in the field (correction path).
3. If the bounty is still `open`, **Refresh and retry** re-reads the bounty with
   `GET /api/bounties/:id` and sends the reservation again with the refreshed
   version, keeping the address. It does not resend against the stale version.
4. If the bounty is now `reserved` (two contributors raced) or otherwise not
   open, **Refresh status** reloads the bounty and shows who holds it; no
   second reserve request is sent. If the refreshed holder is the same
   address, the dialog reports "already reserved" and still sends nothing.
5. **Close** / Escape / backdrop click abandons the flow without a request;
   focus returns to the Reserve button that opened the dialog.

## Keyboard and screen reader (#1797)

- Dialog is labelled by its heading and description, with `aria-modal="true"`.
- Initial focus goes to the contributor address field; Tab/Shift+Tab stays
  inside the dialog, and Escape closes it.
- On a conflict, focus moves to the recovery button (or the status notice), so
  the next action is one Enter away.
- A polite live region (`role="status"`) announces conflicts, failures,
  "already reserved", and successful reservations. The conflict banner and
  field errors use `role="alert"`.
- Every control has a clear accessible name: `Contributor Stellar address`,
  `Reserve bounty`, `Refresh and retry`, `Refresh status`, `Close`, and
  `Close reservation dialog`.

## Narrow widths and 200% text zoom (#1798)

`index.css` styles `.reserve-modal` with:

- `max-height: calc(100dvh - 32px)` and vertical scroll so the dialog never
  clips actions off-screen.
- Values that wrap with `overflow-wrap: anywhere`; no fixed-width controls.
- A single-column summary and vertically stacked, full-width action buttons at
  `≤480px`, with 44px minimum tap targets.
- Smaller padding and heading size at `≤320px`, in `rem` units so 200% text
  zoom reflows rather than clipping.

## Tests

- `frontend/src/ReserveBountyDialog.test.tsx` — owner/version/status display,
  two-contributor race (stale version conflict, refresh shows the holder, no
  duplicate request), refresh-and-retry preserving the address and using the
  refreshed version exactly once, repeated-click guard, address validation,
  keyboard focus trap, Escape/Close abandon, and axe checks.
- `frontend/src/ReserveBountyDialog.small-viewport.test.tsx` — 320px layout
  hooks for summary facts, actions, and wrapping-safe metadata.
- `frontend/src/App.keyboard-a11y.test.tsx` — dialog focus entry and focus
  return to Reserve on Escape.
- `frontend/src/toast.test.tsx` — reserve success/failure toasts through the
  dialog.
- `frontend/src/api.test.ts` — `reserveBounty` sends `expectedVersion` and no
  automatic POST retry.

No live funds, wallets, or network calls are used in these tests; API and
wallet boundaries are doubles.
