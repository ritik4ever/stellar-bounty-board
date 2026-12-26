# Add Freighter Wallet Signing For Maintainer Actions

Labels: `enhancement`, `wallet`, `help wanted`

## Summary

Replace prompt-based maintainer confirmation in the frontend with Freighter wallet signing for release and refund flows.

## Why It Matters

- Makes the demo feel closer to a real Stellar production flow
- Creates clearer authorization boundaries for payout actions
- Unblocks later Soroban transaction integration

## Acceptance Criteria

- Maintainer connects Freighter before release or refund
- Frontend signs the action with the connected address
- Backend verifies the signed payload before changing bounty state
- Error states are shown clearly in the UI

## Edge & Failure-State Safeguards

- `useFreighter().signPayload()` re-verifies live Freighter connection, network passphrase, and active signer immediately before calling `signMessage`, rejecting stale state if the account or network changed prior to signature.
- User rejections (`USER_REJECTED`) and pre-sign validation errors (`WRONG_NETWORK`, `ACCOUNT_CHANGED`) surface clear error messages in UI toasts without invoking the signed release/refund API.
- `App.tsx` tracks in-flight signed maintainer actions per bounty ID and disables the action buttons until the attempt settles, preventing duplicate submissions while preserving retry recovery after failures.

