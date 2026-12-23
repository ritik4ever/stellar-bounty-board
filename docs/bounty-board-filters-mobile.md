# Bounty Board Filters on Narrow Viewports (SBB-2026-324 / #1793)

## Summary

The bounty board filter bar now wraps and stacks its controls instead of relying
on fixed widths or single-line flex rows. This keeps the controls usable on
320px-wide screens and at 200% text zoom.

## What changed

- Added a visible bounty count (`Showing N of M bounties`) and a labelled
  **Sort by** select to the filter header. The select uses the existing
  `sortOptions` and syncs `sortOption`/`sortDirection` through the existing URL
  and API query-param flow.
- Styled the search box, status chips, reward range inputs, active range badge
  and clear button with wrap-safe flex/grid layouts. The reward inputs no
  longer use inline fixed widths.
- Pagination controls wrap into a three-column grid below 480px so the page
  count and bounty total stay readable and the arrow buttons remain reachable.
- Added `aria-label="Search bounties"` to the search input and gave the status
  chips explicit `type="button"`.
- Added focused coverage in
  `frontend/src/App.board-filters.small-viewport.test.tsx` for:
  - filter controls rendered in a 320px container;
  - empty search results with a readable zero count;
  - the final page of a filtered list with the next button disabled;
  - sort and query changes reaching the API.

## Responsive rules

In `frontend/src/index.css`:

- `.board-filters` is included in the `<480px` max-width/overflow-wrap group.
- Below 480px, the filter header and sort control stack, the reward range
  inputs share a two-column grid, and the pagination controls use a three-column
  grid.
- Below 320px, filter padding and chip gaps tighten further.
- `.filter-chip` and range badges allow text wrapping and `overflow-wrap:anywhere`.

## Verification

Run from `frontend/`:

```bash
npx vitest run src/App.board-filters.small-viewport.test.tsx
npm run typecheck
npm run lint
```

jsdom does not evaluate CSS layout or media queries; the component tests assert
the structural hooks and behavior, while the CSS rules provide the actual
320px / 200% text-zoom layout.
