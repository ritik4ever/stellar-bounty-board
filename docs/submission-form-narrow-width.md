# Keep the PR Submission Form Usable at Narrow Widths

**Batch ID**: SBB-2026-334  
**Area**: `frontend`  
**Components**: `frontend/src/SubmissionChecklistModal.tsx`, `frontend/src/BountyDetailPage.tsx`, `frontend/src/prUrlValidation.ts`  
**Related Issue**: #1803

This document describes why the PR submission flow failed on narrow screens,
what changed in the form and bounty detail view, and how the behavior was
verified at 320px and 200% text zoom. Tests use local mocks and never touch
live funds.

---

## 1. Problem Overview

A contributor submitting work for a bounty must enter:

- their Stellar public key,
- the GitHub pull request URL, and
- all required pre-flight checklist acknowledgements.

Two problems broke that flow on small viewports and with enlarged text:

1. **Wrong-repository PR URLs passed client validation.** The modal only checked
   that the value parsed as an `http(s)` URL. The backend rejects anything that
   is not an exact `https://github.com/<owner>/<repo>/pull/<number>` URL for
   the bounty's repository. A contributor could fill every field, submit, wait
   for the API round-trip, and then receive a generic server error after all of
   their checklist and notes input had already been entered.
2. **The modal and detail view did not tolerate narrow widths or text zoom.**
   The modal used fixed 28px padding and an absolutely positioned close button
   that overlapped the heading at 320px. Long URLs and addresses had no
   wrapping or shrink constraints, checklist controls and action buttons could
   be clipped, and 11px helper text stayed tiny. On the bounty detail page the
   submitted PR was rendered only as "Review submission" with no visible URL,
   and the contributor address was truncated behind its copy button.

---

## 2. Root Cause

- **Mismatched validation contract.** `backend/src/validation/prUrl.ts` already
  required an exact canonical GitHub PR URL in the bounty repository
  (`Submission URL repository must match bounty repo <owner>/<repo>.`).
  `SubmissionChecklistModal` duplicated only the protocol check, so the form
  enabled submission for URLs the backend was guaranteed to reject.
- **Layout built for desktop modal dimensions.** `.submission-modal__inner`
  had fixed padding and the shared `.modal-close-btn` was `position: absolute`
  at `top/right: 28px` with no space reserved in the header. The modal had no
  `min-width: 0`, `overflow-wrap`, or responsive max-height, so long content
  could push controls outside a 320px viewport or behind the close button.
- **Missing detail-page disclosure.** The submission link relied on its short
  label, so the actual PR URL was invisible. The contributor `<strong>` used an
  inline-flex `.copy-row` without wrapping or a `title`, so a 56-character key
  could not be read in full on a narrow screen.

---

## 3. The Fix and Why

### 3.1 Repository-aware client validation

`frontend/src/prUrlValidation.ts` mirrors the backend contract:

- requires an exact `https://github.com/<owner>/<repo>/pull/<number>` URL,
- rejects non-GitHub hosts, missing `/pull/` segments, query strings,
  fragments, trailing slashes, and extra path segments,
- compares the parsed `<owner>/<repo>` with `bounty.repo`, and
- returns an error naming both the bounty repository and the repository the
  entered URL points to.

`SubmissionChecklistModal` uses this validator before enabling **Submit work**.
The field now:

- is labeled **Pull request URL \*** with a hint naming the expected repository,
- shows an inline error on blur instead of waiting for the server,
- exposes `aria-invalid`, `aria-describedby`, and `aria-errormessage` pointing
  at the error, and
- keeps every input value, checklist selection, and note intact while the user
  fixes the URL.

The modal also displays a small read-only summary of the **Linked bounty**
(linked issue), **Contributor**, and **Submitted PR** values. This keeps the
three pieces of context named in the issue visible and readable while editing,
at narrow widths, and when a server error is shown.

### 3.2 Narrow-width and 200% text-zoom layout

CSS changes in `frontend/src/index.css`:

- The modal uses `width: min(540px, calc(100% - 16px))`, a `100dvh`-based max
  height with internal scrolling, `min-width: 0`, and wrapping for long URLs.
- Inner padding and grid gaps use `clamp(...)` so they shrink at 320px while
  preserving spacing for enlarged text.
- The close button now lives at the end of `.submission-modal__header` and uses
  `position: static`, so it stays in flow beside the heading. The shared
  `.modal-close-btn` remains available for other dialogs; the disconnect modal
  header reserves space for its absolute button.
- Inputs and textareas keep `font-size: max(16px, 1rem)` and `max-width: 100%`;
  hints and errors use a readable minimum size and wrap.
- Summary rows wrap, checklist toggles retain 44px × 44px touch targets, and
  checklist labels/action buttons wrap instead of clipping.
- At `max-width: 320px`, bounty detail action rows stack vertically and stretch
  full width.

### 3.3 Bounty detail submission disclosure

`BountyDetailPage` now renders a `.submission-callout` containing the
"Submitted PR" label, the existing "Review submission" link with an external
link icon, and a visible monospace `.submission-link__url` block that wraps.
The contributor value uses `.copy-row--wrap` with a `title` containing the full
address, remains copyable via the existing copy button, and exposes the full
value on focus/hover. At `max-width: 480px` the contributor address wraps
rather than truncating behind the copy control.

No backend validation, escrow, reservation, or payout behavior was changed.

---

## 4. Behavior Matrix

| Scenario | 320px viewport | 200% text zoom | Result |
|---|---|---|---|
| Wrong-repository PR URL entered | Summary, field, inline error, and controls wrap inside the modal | Modal scrolls vertically; error text wraps; close button stays in flow | Submit stays disabled, no POST is sent; contributor, PR URL, checklist, and notes are preserved for correction |
| Matching PR URL entered | Same layout with no horizontal overflow | Same | Inline error clears and Submit becomes enabled once the checklist is complete |
| Server rejects a submission after the request | Error banner wraps and summary/inputs remain visible | Modal scrolls; banner and summary remain readable | Form retains values and checklist state |
| Submitted bounty detail | Linked issue, contributor address, submitted PR URL, and actions are readable without clipping; actions stack at 320px | Address and URL wrap; action labels wrap | Link opens the PR; copy button remains accessible |
| Read-only / non-submission UI | Existing table, filters, and modal behavior unchanged | Existing font scaling applies | No unrelated behavior change |

---

## 5. Acceptance Criteria Verification

- [x] A PR URL from the wrong repository is blocked before submission and
      explains the expected vs entered repository.
- [x] Actions and linked bounty, contributor, and submitted PR remain readable
      without clipped controls at 320px and 200% text zoom.
- [x] Server errors preserve the contributor, PR URL, notes, and checklist
      state.
- [x] Focused unit, small-viewport, CSS-contract, and accessibility tests were
      added or updated.
- [x] Tests use mocks only and never use live funds.

---

## 6. Tests

Run in `frontend/`:

```bash
npm run typecheck
npm run lint
npx vitest run src/prUrlValidation.test.ts \
  src/SubmissionChecklistModal.test.tsx \
  src/SubmissionChecklistModal.small-viewport.test.tsx \
  src/BountyDetailPage.small-viewport.test.tsx \
  src/BountyDetailPage.a11y.test.tsx
npm test
npm run build
```

Run from the repository root:

```bash
node --test scripts/submission-form-small-viewport.test.mjs \
  scripts/bounty-detail-small-viewport.test.mjs \
  scripts/css-responsive-layout.test.mjs
```

Test coverage:

- `frontend/src/prUrlValidation.test.ts` — canonical parsing, protocol/host/
  path/query/fragment rejection, matching and mismatched repositories.
- `frontend/src/SubmissionChecklistModal.test.tsx` — accessible inline
  validation, wrong-repository blocking, preserved input/checklist state, and
  server-error recovery.
- `frontend/src/SubmissionChecklistModal.small-viewport.test.tsx` — wrong-repo
  PR URL and server error at a 320px wrapper with 200% text size, linked-bounty
  context, in-flow close button, and axe checks.
- `frontend/src/BountyDetailPage.small-viewport.test.tsx` — submitted bounty
  with long contributor address and PR URL at 320px / 200% text size.
- `scripts/submission-form-small-viewport.test.mjs` — CSS contract checks for
  modal scrolling/wrapping, header close-button flow, summary/error wrapping,
  44px targets, detail-page URL disclosure, and 320px action stacking.
