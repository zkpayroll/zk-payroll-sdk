# Recipient Payment Preference Validation

`@zk-payroll/core` provides typed validation for single and split recipient payment preferences (`packages/core/src/employees/recipientPaymentPreference.ts`).

## Supported Channels & Stellar Rules

| Channel | Destination Requirement | Memo Rules |
|---|---|---|
| `stellar_direct` | Standard Stellar account (`G...`) | `none`, `text` (<= 28 UTF-8 bytes), `id` (uint64), or `hash` (64 hex chars) |
| `stellar_muxed` | Muxed Stellar account (`M...`) | Separate memo forbidden (`memoType` must be `"none"` or omitted) |
| `anchor_sep24` | Valid Stellar `G...` or `M...` | Same Stellar memo rules (`M...` forbids separate memo) |
| `anchor_sep31` | Valid Stellar `G...` or `M...` | Same Stellar memo rules (`M...` forbids separate memo) |

## Split Payout Sets

`validateRecipientPaymentPreferenceSet(preferences, options)` validates multi-destination payout preferences:

- Rejects empty or non-array preference sets.
- Rejects duplicate `(destination, assetCode)` pairs.
- When `splitBps` is provided on any entry, every entry must specify an integer `splitBps` in `[1, 10000]` and the total across the set must equal **exactly `10000`** basis points (100%).

## Privacy Contract

- Every error message is sourced from `RECIPIENT_PAYMENT_PREFERENCE_MESSAGES` — recipient references, Stellar destination addresses, memo values, and asset codes are never echoed in error messages or error context.
- Forbidden sensitive fields (`salary`, `amount`, `proof`, `secret`, `blindingFactor`, `commitment`, `nullifier`, `preimage`, `payroll`) are rejected with `SENSITIVE_DATA_NOT_ALLOWED`.

## Usage

```ts
import {
  assertValidRecipientPaymentPreference,
  validateRecipientPaymentPreferenceSet,
} from "@zk-payroll/core";

const pref = assertValidRecipientPaymentPreference(
  {
    recipientRef: "rec-001",
    assetCode: "USDC",
    destination: "G...",
    channel: "stellar_direct",
    memoType: "id",
    memoValue: "10042",
    updatedAt: "2026-12-20T00:00:00.000Z",
  },
  { allowedAssets: ["USDC", "XLM"] }
);

const setCheck = validateRecipientPaymentPreferenceSet(
  [
    { ...pref, splitBps: 7000 },
    { ...pref, destination: "G...2", splitBps: 3000 },
  ],
  { allowedAssets: ["USDC", "XLM"] }
);
```
