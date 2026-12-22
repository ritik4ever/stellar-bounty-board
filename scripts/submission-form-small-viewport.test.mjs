import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (relativePath) => readFileSync(join(process.cwd(), relativePath), 'utf8');

// Test Issue #1803: PR submission form and bounty detail submission summary
// must remain readable and operable at 320px and 200% text zoom.

test('ISSUE-1803: submission modal is constrained to the narrow viewport and scrolls internally', () => {
  const css = read('frontend/src/index.css');
  const modalRule = css.match(/\n\.submission-modal\s*\{[^}]*\}/)?.[0] ?? '';

  assert.match(
    modalRule,
    /width:\s*min\(540px,\s*calc\(100% - 16px\)\)/,
    'modal must leave breathing room inside a 320px viewport'
  );
  assert.match(
    modalRule,
    /max-height:\s*calc\(100dvh - 16px\)/,
    'modal must fit the dynamic viewport height when text zoom grows content'
  );
  assert.match(modalRule, /overflow-y:\s*auto/, 'modal content must scroll vertically');
  assert.match(modalRule, /overflow-x:\s*hidden/, 'modal must not scroll horizontally');
  assert.match(
    modalRule,
    /overflow-wrap:\s*anywhere/,
    'long PR URLs and repository names must wrap inside the modal'
  );

  const innerRule = css.match(/\.submission-modal__inner\s*\{[^}]*\}/)?.[0] ?? '';
  assert.match(
    innerRule,
    /padding:\s*clamp\(16px,\s*4vw,\s*28px\)/,
    'modal padding must shrink on narrow viewports'
  );
  assert.match(innerRule, /min-width:\s*0/, 'modal inner grid must allow children to shrink');
  assert.match(
    innerRule,
    /gap:\s*clamp\(12px,\s*3vw,\s*18px\)/,
    'modal spacing must shrink without collapsing'
  );
});

test('ISSUE-1803: modal header keeps the close control in flow instead of overlapping the title', () => {
  const css = read('frontend/src/index.css');
  const headerRule = css.match(/\.submission-modal__header\s*\{[^}]*\}/)?.[0] ?? '';

  assert.match(headerRule, /display:\s*flex/, 'header must lay out the title and close button');
  assert.match(headerRule, /min-width:\s*0/, 'header must be allowed to shrink');
  assert.match(
    headerRule,
    /justify-content:\s*space-between/,
    'header must separate the title from the close button'
  );

  assert.match(
    css,
    /\.submission-modal__header \.modal-close-btn\s*\{[^}]*position:\s*static/,
    'close button must participate in the header layout at narrow widths'
  );
});

test('ISSUE-1803: modal form fields, summary, errors, checklist, and actions wrap at narrow widths', () => {
  const css = read('frontend/src/index.css');

  assert.match(
    css,
    /\.submission-modal input,\s*\.submission-modal textarea\s*\{[^}]*min-width:\s*0[^}]*max-width:\s*100%[^}]*font-size:\s*max\(16px,\s*1rem\)/,
    'inputs must shrink, wrap, and keep 16px text to avoid mobile zoom'
  );
  assert.match(
    css,
    /\.submission-modal \.field-hint,\s*\.submission-modal \.field-error\s*\{[^}]*font-size:\s*max\(12px,\s*0\.75rem\)[^}]*overflow-wrap:\s*anywhere/,
    'hints and validation errors must stay readable and wrap'
  );
  assert.match(
    css,
    /\.submission-modal \.error-banner\s*\{[^}]*white-space:\s*pre-wrap[^}]*overflow-wrap:\s*anywhere/,
    'server error banners must wrap long messages'
  );
  assert.match(
    css,
    /\.submission-modal__summary-row\s*\{[^}]*display:\s*flex[^}]*flex-wrap:\s*wrap/,
    'linked bounty, contributor, and PR summary rows must wrap'
  );
  assert.match(
    css,
    /\.submission-modal__summary dd\s*\{[^}]*min-width:\s*0[^}]*overflow-wrap:\s*anywhere/,
    'summary values must wrap without clipping'
  );
  assert.match(
    css,
    /\.checklist-item__toggle\s*\{[^}]*min-width:\s*44px[^}]*min-height:\s*44px/,
    'checklist controls must retain 44px touch targets'
  );
  assert.match(
    css,
    /\.checklist-item__text\s*\{[^}]*min-width:\s*0[^}]*overflow-wrap:\s*anywhere/,
    'checklist text must wrap beside its control'
  );
  assert.match(
    css,
    /\.submission-modal__actions button\s*\{[^}]*max-width:\s*100%[^}]*white-space:\s*normal/,
    'action buttons must wrap their labels rather than clip'
  );
});

test('ISSUE-1803: bounty detail keeps contributor and submitted PR readable at narrow widths', () => {
  const css = read('frontend/src/index.css');

  const calloutRule = css.match(/\.submission-callout\s*\{[^}]*\}/)?.[0] ?? '';
  assert.match(calloutRule, /display:\s*grid/, 'submission callout must stack its label and link');
  assert.match(calloutRule, /min-width:\s*0/, 'submission callout must shrink');

  const linkRule = css.match(/\n\.submission-link\s*\{[^}]*\}/)?.[0] ?? '';
  assert.match(
    linkRule,
    /flex-direction:\s*column/,
    'submitted PR URL must render below its label'
  );
  assert.match(linkRule, /white-space:\s*normal/, 'submission link text must wrap');

  const urlRule = css.match(/\.submission-link__url\s*\{[^}]*\}/)?.[0] ?? '';
  assert.match(urlRule, /display:\s*block/, 'submitted PR URL must be visible as a block of text');
  assert.match(urlRule, /overflow-wrap:\s*anywhere/, 'long submitted PR URLs must wrap');

  assert.match(
    css,
    /\.meta-grid--detail \.copy-row--wrap,[\s\S]*?white-space:\s*normal;[\s\S]*?overflow-wrap:\s*anywhere;/,
    'contributor address must wrap instead of truncating behind its copy button'
  );
});

test('ISSUE-1803: 320px media query stacks bounty detail actions full width', () => {
  const css = read('frontend/src/index.css');
  const narrowStart = css.indexOf('@media (max-width: 320px)');
  assert.ok(narrowStart >= 0, '320px media query must exist');
  const narrowCss = css.slice(narrowStart);

  assert.match(
    narrowCss,
    /\.action-row--detail\s*\{[^}]*flex-direction:\s*column[^}]*align-items:\s*stretch/,
    'detail actions must stack at 320px'
  );
  assert.match(
    narrowCss,
    /\.action-row--detail > \*,\s*\.action-row--detail button,\s*\.action-row--detail a\s*\{[^}]*width:\s*100%/,
    'stacked detail controls must take the full width without clipping'
  );
});

test('ISSUE-1803: focused tests and documentation exist for the narrow submission flow', () => {
  const files = [
    'frontend/src/prUrlValidation.test.ts',
    'frontend/src/SubmissionChecklistModal.test.tsx',
    'frontend/src/SubmissionChecklistModal.small-viewport.test.tsx',
    'frontend/src/BountyDetailPage.small-viewport.test.tsx',
    'docs/submission-form-narrow-width.md',
  ];

  for (const file of files) {
    assert.ok(existsSync(join(process.cwd(), file)), `${file} must exist`);
  }

  const modalViewportTest = read('frontend/src/SubmissionChecklistModal.small-viewport.test.tsx');
  assert.match(modalViewportTest, /320px/, 'modal test must exercise 320px width');
  assert.match(modalViewportTest, /200%/, 'modal test must exercise 200% text zoom');
  assert.match(
    modalViewportTest,
    /other-org\/other-repo/,
    'modal test must exercise a wrong-repository PR URL'
  );
});
