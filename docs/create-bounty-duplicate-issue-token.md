# Create bounty: duplicate repo+issue with a distinct token

`POST /api/bounties` boundary behaviour (issue #1820).

## Rule

A GitHub issue (`repo` + `issueNumber`, repo compared case-insensitively) may
have active bounties (`open`, `reserved`, `submitted`, `disputed`) in only one
funding token at a time.

- Same token: allowed, existing behaviour is unchanged.
- Distinct token while an active bounty exists: rejected, nothing is created.
- Distinct token after the linked bounty is terminal (`released`, `refunded`,
  `expired`) or archived: allowed.
- Validation failures (bad repo shape, unsupported token, amount limits, …)
  still return `400` before this check.

## Response

`409 Conflict`:

```json
{
  "error": "An active bounty (BNT-0001) already exists for owner/repo#99 funded in XLM; creating another in USDC would split its funding state.",
  "code": "BOUNTY_ISSUE_TOKEN_CONFLICT",
  "existingBounty": {
    "id": "BNT-0001",
    "repo": "owner/repo",
    "issueNumber": 99,
    "status": "open",
    "tokenSymbol": "XLM",
    "amount": 42.5
  },
  "requestedTokenSymbol": "USDC",
  "requestId": "…"
}
```

`existingBounty` identifies the one linked bounty and its traceable funding
state (token, amount, status), so clients can top up or follow that bounty
instead of creating a competing one in another token. No live funds are
involved; the check runs inside the store lock, so concurrent creates cannot
both pass it.
