# Frontend - Stellar Bounty Board

The frontend for Stellar Bounty Board is built with React 18, TypeScript, and Vite.

## Internationalization (i18n) & Localization

The application includes an internationalization scaffold located under `src/i18n`. It supports locale switching, localized catalogs, and fallback to default English translations without breaking rendering.

### Adding a New Locale

To add a new language/locale to the application, follow these steps:

1. **Create the message catalog**:
   Create a new JSON catalog file at `src/i18n/locales/<locale-code>.json` (for example, `src/i18n/locales/fr.json` for French).
   Copy the key structure from `src/i18n/locales/en.json` and provide the translated strings:

   ```json
   {
     "app.title": "Tableau des primes Stellar",
     "app.hero.title": "Financez les issues GitHub avec séquestre sur la blockchain",
     "app.hero.subtitle": "Une plateforme de primes décentralisée propulsée par Stellar.",
     "common.back": "Retour",
     "common.share": "Partager",
     "common.copied": "Copié !",
     "common.print": "Imprimer / Exporter PDF",
     "common.retry": "Réessayer",
     "common.loading": "Chargement...",
     "bounty.kicker": "Prime",
     "bounty.defaultTitle": "Prime",
     "bounty.loading": "Chargement de la prime...",
     "bounty.notFound": "Prime non trouvée.",
     "bounty.details": "Détails de la prime",
     "language.select": "Langue",
     "language.en": "English",
     "language.es": "Español"
   }
   ```

2. **Register the locale in `src/i18n/I18nContext.tsx`**:
   - Update the `SupportedLocale` type:
     ```ts
     export type SupportedLocale = 'en' | 'es' | 'fr';
     ```
   - Import the new JSON catalog and add it to `CATALOGS`:
     ```ts
     import frCatalog from './locales/fr.json';

     export const CATALOGS: Record<SupportedLocale, MessageCatalog> = {
       en: enCatalog as MessageCatalog,
       es: esCatalog as MessageCatalog,
       fr: frCatalog as MessageCatalog,
     };
     ```
   - Add the new option to `SUPPORTED_LOCALES`:
     ```ts
     export const SUPPORTED_LOCALES: SupportedLocaleOption[] = [
       { code: 'en', label: 'English' },
       { code: 'es', label: 'Español' },
       { code: 'fr', label: 'Français' },
     ];
     ```

3. **Verify fallback behavior**:
   Any missing keys in the new catalog will automatically fall back to the default English strings (`en.json`), preventing render crashes.

### Usage in Components

Use the `useI18n` hook to access localized strings or control active locale:

```tsx
import { useI18n } from './i18n/I18nContext';

function MyComponent() {
  const { t, locale, setLocale } = useI18n();
  return <p>{t('common.share', 'Share')}</p>;
}
```

## Accessibility (A11Y)

### PR submission form (`SubmissionChecklistModal`)

The submission modal (`src/SubmissionChecklistModal.tsx`) is designed to be fully usable with a keyboard and screen reader. Key behaviours:

#### Bounty identity context

When the modal opens, screen-reader users are oriented immediately by:

- A visible `<dl>` summary that names the bounty title, links to the GitHub issue, and shows the contributor address and reservation countdown.
- A visually-hidden `<p id="submission-modal-description">` referenced by `aria-describedby` on the `<dialog>`. It repeats the bounty title, issue number, repo, contributor address, and submitted PR URL so AT users always know what they are acting on even when navigating out of order.

#### Wrong-repository PR URL

If the submitted PR URL points to a GitHub repository that does not match `bounty.repo`, the form:

1. Sets `aria-invalid="true"` on the PR URL input.
2. Renders a visible `role="alert"` warning under the input (`.field-warn`) naming both the entered repo and the expected repo.
3. Updates the polite `aria-live="polite"` region with the same message so screen-reader users are informed without a focus change.

This is an **advisory warning, not a hard error**: the Submit button stays enabled so a contributor who intentionally links a fork or demo can proceed.

#### Reservation-expiry announcements

The modal tracks `bounty.deadlineAt` with a 1-second tick:

| State | Visual | Keyboard/AT behaviour |
|---|---|---|
| > 5 minutes left | No notice | No announcement |
| ≤ 5 minutes left | Amber `.warn-banner` | Polite live region: "Warning: your reservation expires in Xm Ys." |
| Expired | Red `.error-banner` with `role="alert"` | Assertive live region: "Your reservation has expired." Focus moves to the banner. All form inputs disabled. Submit blocked. |

#### Focus order

Tab order through the form (all visible and enabled):

1. Contributor Stellar address input
2. PR / demo URL input
3. First checklist toggle (the rest follow in DOM order)
4. Notes textarea
5. Cancel button
6. Submit work button
7. Close (×) button → wraps back to 1

Shift-Tab reverses this order. Focus is trapped inside the `<dialog>` for the duration of the modal session.

#### Tests

All observable a11y behaviours are covered in `src/SubmissionChecklistModal.test.tsx`:

- `SubmissionChecklistModal keyboard accessibility` — focus trap, Escape, axe
- `SubmissionChecklistModal screen-reader identity` — visible and hidden identity context
- `SubmissionChecklistModal wrong-repo PR URL` — warning, live region, aria-invalid, non-blocking
- `SubmissionChecklistModal reservation expiry` — banners, live regions, focus, input lock

Run with:

```bash
npm test -- SubmissionChecklistModal
```
