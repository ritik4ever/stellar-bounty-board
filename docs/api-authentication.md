# API Authentication: Wallet Signatures, Freighter & SEP-10

This guide describes the Stellar wallet authentication architecture for the
Stellar Bounty Board API, covering both the active Freighter/Ed25519 signature
verification and the planned SEP-10 challenge flow.

---

## 1. Wallet-Authenticated Maintainer Actions (Active)

Maintainer actions (`create`, `release`, `refund`, `cancel`, `notes`, `extend-deadline`)
and arbiter dispute resolutions require cryptographic proof of caller identity via
Stellar wallet signatures. This prevents unauthorized callers from manipulating
bounties or recording a payout even if the backend is exposed directly.

### Required HTTP Headers

| Header                 | Description                                            | Example                        |
| ---------------------- | ------------------------------------------------------ | ------------------------------ |
| `x-stellar-public-key` | Maintainer's Stellar public key (`G...`)               | `GBPLA3T4I2WQ...`              |
| `x-stellar-signature`  | Cryptographic Ed25519 signature of the request payload | `AAAAAFake...` (Base64 or Hex) |

### Freighter Wallet Integration

When connected to a browser extension such as Freighter, the frontend signs the request
payload using `window.freighter.signMessage(payload)`:

```typescript
import { signMessage } from '@stellar/freighter-api';

const payload = JSON.stringify({
  action: 'release',
  bountyId: 'BNT-0001',
  timestamp: Math.floor(Date.now() / 1000),
  maintainer: userPublicKey,
});

const { signature } = await signMessage(payload);

const response = await fetch(`/api/bounties/${bountyId}/release`, {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'x-stellar-public-key': userPublicKey,
    'x-stellar-signature': signature,
  },
  body: payload,
});
```

### Verification Pipeline

Existing-bounty actions pass through `createStellarSignatureAuthMiddleware()`.
They use the following verification pipeline; creation uses the same configured
maintainer allowlist but has its own payload contract below.

1. **Header Verification:** Both `x-stellar-public-key` and `x-stellar-signature` must be present (HTTP 401 if missing).
2. **Allowlist / Identity Verification:** The public key must be included in `MAINTAINER_PUBLIC_KEYS` or `MAINTAINER_PUBLIC_KEY` (HTTP 401 if unauthorized).
3. **Payload & Timestamp Freshness:** The body must include `action`, `bountyId`, and `timestamp` (Unix seconds). The timestamp must be within ±60 seconds of server time (HTTP 401 if expired).
4. **Replay Protection:** Nonce cache ensures identical signatures cannot be reused within the freshness window (HTTP 401 if replayed).
5. **Cryptographic Verification:** Signature is decoded (hex or base64, with optional `0x`, `sig=`, or `signature=` prefix) and verified using `@stellar/stellar-sdk` `Keypair.fromPublicKey().verify()`.
6. **Maintainer Matching:**
   - If `body.maintainer` is present, it must equal the signer's public key (HTTP 401).
   - If the bounty exists in the persistent store, the signer's proven public key must match the bounty's stored maintainer address (`bounty.maintainer === publicKeyHeader`). Signers attempting to modify bounties owned by other maintainers are rejected with **HTTP 403 Forbidden**.

### Bounty creation signature

`POST /api/bounties` requires the same configured maintainer allowlist. Its
signature is verified over the UTF-8 JSON serialization of
`{ repo, issueNumber, amount, tokenSymbol, deadline }` in that exact key order;
`deadline` is read from `body.deadlineDays`. The signer must match both
`x-stellar-public-key` and `body.maintainer`. Thus repository, issue number,
amount, token, and deadline cannot be changed without invalidating the
signature. Creation authentication runs before idempotency replay, and a
replay is limited to the same signer and identical validated request body.

### Test Mode Enforcement

In standard unit tests (`NODE_ENV === "test"`), maintainer signature checks can be bypassed for convenience.
To enforce maintainer signature validation during tests, set:

```bash
export STELLAR_AUTH_ENFORCED="true"
```

Dispute resolution is exempt from this bypass: the arbiter authorization below
runs in every environment, including tests, so an unsigned ruling can never
change a bounty or record a payout.

## 1b. Arbiter Dispute Resolution (Active)

`POST /api/bounties/:id/resolve-dispute` decides who receives escrowed funds:
`release: true` pays the stored contributor, `release: false` refunds the
maintainer. The rule is a single configured key, `ARBITER_ADDRESS`. The
backend now proves possession of that key before touching the bounty.

### Signed payload

The client sends the same `x-stellar-public-key` and `x-stellar-signature`
headers as maintainer actions. The `x-stellar-public-key` must equal
`ARBITER_ADDRESS`, and the signature is verified over the raw JSON body.
The body must contain:

| Field            | Rule                                                                 |
| ---------------- | -------------------------------------------------------------------- |
| `action`         | Literal `resolve_dispute`                                            |
| `bountyId`       | Equal to the `:id` path parameter                                    |
| `repo`           | Equal to the bounty's stored repository                              |
| `issueNumber`    | Equal to the bounty's stored issue number                            |
| `arbiter`        | Equal to the signer / `ARBITER_ADDRESS`                              |
| `release`        | Boolean decision; changing it invalidates the signature              |
| `timestamp`      | Unix seconds, within ±60 s of server time                            |
| `transactionHash`| Optional 64-character hex payout hash                                |

Example:

```typescript
const payload = JSON.stringify({
  action: 'resolve_dispute',
  bountyId: 'BNT-0001',
  repo: 'owner/repo',
  issueNumber: 42,
  arbiter: arbiterPublicKey,
  release: true,
  timestamp: Math.floor(Date.now() / 1000),
  transactionHash: 'a'.repeat(64),
});
const { signature } = await signMessage(payload);

await fetch(`/api/bounties/BNT-0001/resolve-dispute`, {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'x-stellar-public-key': arbiterPublicKey,
    'x-stellar-signature': signature,
  },
  body: payload,
});
```

Binding `bountyId`, `repo`, `issueNumber`, `arbiter`, and `release` into the
signed payload prevents a ruling from being replayed against another bounty,
with a different repository, or with the opposite payout decision. Signatures
are also cached for 60 s to block replays. If `ARBITER_ADDRESS` is missing the
endpoint fails closed with HTTP 500; missing, invalid, stale, or replayed
signatures return HTTP 401, and a repository mismatch returns HTTP 403. A
bounty that has already been resolved cannot be changed by a second,
conflicting ruling (HTTP 400).

---

## 2. SEP-10 Challenge / Response Flow (Planned)

For session-based authentication across multiple web requests, the SEP-10 standard provides
a standardized challenge transaction flow:

1. **Challenge Request:** Client requests a SEP-10 challenge transaction for their Stellar account.
2. **Wallet Signing:** Wallet signs the challenge transaction XDR containing a server-generated nonce and timeout.
3. **Challenge Submission:** Client sends the signed challenge to `/api/auth/token`.
4. **JWT Issuance:** API verifies the transaction signatures and issues a signed JWT Bearer token for subsequent calls.

### Status

> **Note:** The SEP-10 endpoints and JWT session middleware are tracked under issues
> [#778](https://github.com/ritik4ever/stellar-bounty-board/issues/778) and
> [#779](https://github.com/ritik4ever/stellar-bounty-board/issues/779). Direct wallet
> signature verification is active for maintainer actions.
