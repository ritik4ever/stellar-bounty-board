# Notification Preference API

This document defines the boundary behavior, authority, recovery safety, and
observability contract for the notification preference endpoints.

Issue references:

- [#1865](https://github.com/ritik4ever/stellar-bounty-board/issues/1865) — SBB-2026-396 [API] Define Notification preference API boundary behavior
- [#1866](https://github.com/ritik4ever/stellar-bounty-board/issues/1866) — SBB-2026-397 [RELIABILITY] Recover safely in Notification preference API
- [#1867](https://github.com/ritik4ever/stellar-bounty-board/issues/1867) — SBB-2026-398 [SECURITY] Verify authority for Notification preference API
- [#1868](https://github.com/ritik4ever/stellar-bounty-board/issues/1868) — SBB-2026-399 [OBS] Record actionable Notification preference API outcomes

## Endpoints

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/api/notifications/opt-in` | Set opt-in state and optional contact channels for an address. |
| `GET` | `/api/notifications/opt-in/:address` | Read opt-in state and stored preference for an address. |
| `GET` | `/api/notification-preferences/:address` | Read stored preference, channel choice, event choices, and supported transitions. |
| `PUT` | `/api/notification-preferences/:address` | Update the preference for the path address. |
| `PUT` | `/api/notification-preferences` | Update the preference for the body address. |

## Request validation and status codes (#1865)

- `address` is required, trimmed, non-empty, at most 254 characters, and free of
  control characters.
- `optIn` is a boolean. The preference `PUT` routes default `optIn` to `true`
  when omitted and accept `optedIn` as an alias; if both are sent they must match.
- `email` must be a valid email address (an empty string clears the stored
  email).
- `webhookUrl` must be a well-formed `https://` URL.
- `channels` accepts booleans for `email`, `webhook`, and `push`.
- `events` is a map of lowercase `snake_case` event names to booleans.
- Unknown fields are rejected. A signed request cannot smuggle bounty, payout,
  or other unrelated fields through the preference endpoint.

| Status | Meaning |
| --- | --- |
| `200` | Preference stored and returned under `data`. Repeating the same address is an idempotent upsert. |
| `400` | Invalid address, `optIn`, contact field, channel choice, event map, conflicting aliases, or a body address that does not match the path. |
| `401` | Missing or invalid Stellar signature. |
| `403` | Signed caller public key does not match the preference address. |
| `429` | Rate limit exceeded. |
| `500` | Unexpected server or dependency failure. |

### Repeated toggle behavior

Preferences are keyed by the trimmed address. When the same address toggles
opt-in twice:

- The first write stores the address, opt-in state, contact details, channel
  choice, and event choices.
- A later write that omits contact details, channels, or events keeps the
  stored values instead of clearing them.
- The response always returns the stored address, `optedIn`, `channels`,
  `events`, and `preference` so clients can verify what was persisted.

Example response:

```json
{
  "data": {
    "address": "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
    "optedIn": false,
    "channels": { "email": true, "webhook": false, "push": true },
    "events": { "bounty_created": false },
    "preference": {
      "address": "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
      "optIn": false,
      "email": "contributor@example.test",
      "channels": { "email": true, "webhook": false, "push": true },
      "events": { "bounty_created": false },
      "updatedAt": 1900000000000
    },
    "supportedTransitions": [
      "bounty_created",
      "bounty_reserved",
      "bounty_submitted",
      "bounty_released",
      "bounty_refunded",
      "bounty_disputed"
    ]
  }
}
```

## Authority (#1867)

Notification preferences are keyed only by address, so the signed caller must
equal the address whose preference is being changed. Repository identity and
role do not apply to a per-address preference. Every mutation route requires:

- `x-stellar-public-key`: the target address.
- `x-stellar-signature`: a Stellar/Ed25519 signature over the raw JSON request
  body, using the same encoding rules as other wallet-authenticated actions.

A path address and a supplied body address must match (`400` otherwise). A
signer for another address receives `403`. A tampered or invalid signature
receives `401`. Preference endpoints only change notification state; they
never change a bounty or move funds.

As with other wallet-authenticated routes, signature enforcement is skipped
when `NODE_ENV === "test"` unless `STELLAR_AUTH_ENFORCED === "true"`.

## Recovery and retry safety (#1866)

- Opt-in is re-checked at the send boundary, so a delivery queued before an
  opt-out is recorded as `skipped` with reason `opted_out`.
- A completed or failed delivery replay returns the stored outcomes without
  calling the provider again.
- Pending deliveries are retried up to `NOTIFICATION_MAX_DELIVERY_ATTEMPTS`
  (default `5`, integer `1`–`100`). When the bound is reached, the entry is
  marked `status: "failed"` with `outcomeUnknown: true` and is no longer
  returned as pending. Invalid env values fall back to the default.
- Notification retries do not duplicate funded, refunded, released, or on-chain
  effects: delivery dispatch has no blockchain or balance side effects, and a
  replayed delivery reference never re-sends to already-sent recipients.

## Observability (#1868)

Structured logs use `logStructured`. The request identifier is logged as a
redacted `requestRef` (`sha256:` plus 16 hex characters). Log events:

| Event | Level | When |
| --- | --- | --- |
| `notification_preference_updated` | info | A preference write succeeds. Includes `address`, `optedIn`, `channels`, boolean contact-configured flags, and queued delivery count. |
| `notification_preference_rejected` | warn | A validation, authority, or route check rejects a request. Includes `statusCode`, `reason`, and the address when available. |
| `notification_preference_changed_with_queued_delivery` | info | A preference write changes while unfinished deliveries still target the address. Includes redacted `queuedDeliveryRefs`. |
| `notification_delivery_skipped_preference_changed` | info | A queued delivery is skipped at the send boundary because the recipient opted out. Includes redacted `deliveryRef`, address, event, and channel. |
| `notification_delivery_outcome_unknown` | error | Retries reached the configured bound. Includes redacted `deliveryRef`, event, `attempts`, and `maxAttempts`. |

Operators can trace the stored address and channel choice from these fields.
Signatures, public-key secrets, email addresses, webhook URLs, webhook tokens,
and raw delivery references are never written to these log events.

## Tests

- `backend/test/notificationPreferences.api.test.ts` — boundary behavior, status codes, repeated toggles, isolation.
- `backend/test/notificationPreferences.security.test.ts` — signed caller authority and rejection of unrelated fields.
- `backend/test/notificationPreferences.reliability.test.ts` — queued preference changes and bounded retries.
- `backend/test/notificationPreferences.observability.test.ts` — structured success, rejection, queued-change, and redaction logs.
