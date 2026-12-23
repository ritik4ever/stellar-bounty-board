# Bounty board filter boundary states and recovery

Covers SBB-2026-321 (#1790) and SBB-2026-322 (#1791) in `frontend/src/App.tsx`.

## Boundary states (#1790)

The public board now exposes the sort control (previously only URL state) and a
live filter summary directly above the results:

- **Status** - active status label (`All statuses` by default).
- **Sort** - active sort label, e.g. `Newest first` or `Highest reward`. Changing
  the sort also sets the matching API direction.
- **Query** - the debounced search text, or `None`.
- **Visible count** - `Visible: X of Y bounties`, where `X` is the client-filtered
  visible count on the current page and `Y` is the total matching the API query.

Accepted values (all statuses and all sort options) are listed beside the
filters. On an empty search or filtered result, the same active state and
accepted-value list is rendered next to the **Clear filters** action. On the
final page of a filtered list, a final-page note appears next to the pagination
controls with the visible/matching counts and active status, sort, and query so
the disabled **Next page** button is explained.

## Stale request recovery (#1791)

Every list refresh (bootstrap, polling, action refresh, and retry) takes a
monotonic request id. A response or error only updates board state when it is
still the latest request and its abort signal is not aborted:

- If filters change while an older request is in flight, the older response is
  discarded and never overwrites the newer results.
- When an older non-polling request returns after being superseded, the board
  shows a notice explaining that the older result was ignored and offers
  **Reload current filters**.
- Reloading calls the read-only bounty list with the current filters. It does
  not reset the search box, status, sort, or the unsaved bounty-creation form,
  and it never calls create, reserve, submit, release, or refund endpoints, so a
  retry cannot duplicate escrow or payout work.
- A failed current request still shows the existing error state with **Retry**;
  retrying preserves entered form data and filter state for the same reason.

## Tests

Focused coverage lives in `frontend/src/App.board-filters.test.tsx`:

- filter state, accepted values, visible count, and final-page guidance;
- empty-search state and accepted values next to **Clear filters**;
- stale older response ignored after a filter change, followed by a retry that
  preserves the draft and active filters without mutation calls;
- retry after a failed load preserves entered form data.
