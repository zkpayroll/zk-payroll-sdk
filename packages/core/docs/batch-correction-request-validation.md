# Batch correction request validation

After a batch runs, some items need to be corrected rather than simply retried:
a destination was wrong, an amount needs adjusting, or an item should be
skipped or cancelled outright. `packages/core/src/batch/batchCorrectionRequest.ts`
defines the **batch correction request** — a typed, idempotent request that
describes those corrections and validates them against a batch's current item
state before anything is applied.

This guide documents the module's validation rules (#1140, #1141) and its
terminal-state and idempotency guarantees. There is a separate, pre-existing
test suite in `packages/core/tests/batch/batchCorrectionRequest.test.ts` that
exercises every rule described here.

## Public API

```typescript
import {
  applyBatchCorrections,
  computeCorrectionIdempotencyKey,
  createBatchCorrectionRequest,
  isCorrectionRetrySafe,
  maskCorrectionItemId,
  validateBatchCorrectionRequest,
} from "@zk-payroll/core";
```

## Correction actions

A `BatchCorrectionRequest` carries one or more `BatchCorrectionItem` entries,
each naming an `itemId` and one `BatchCorrectionAction`:

| Action | Purpose | Required field |
| --- | --- | --- |
| `retry` | Resubmit the item unchanged | — |
| `replace_destination` | Resubmit with a corrected payout destination | `newDestination` |
| `adjust_amount` | Resubmit with a corrected amount | `newAmount` |
| `skip` | Leave the item as-is, excluded from this correction pass | — |
| `cancel` | Mark the item as no longer to be paid | — |

## Validation rules

`validateBatchCorrectionRequest(request, items)` checks every correction
against the batch's current items and returns `{ valid, issues,
retryableItemIds, correctionCount }`. Issues are either informational
(`critical: false`) or blocking (`critical: true`); the result is `valid` only
when no issue is critical.

1. **Terminal State Invariant.** A correction targeting an item whose current
   outcome is `succeeded` is rejected with `CANNOT_CORRECT_SETTLED_ITEM`
   (critical). Settled payouts can never be corrected or retried — that would
   risk double payment.
2. **Replacement destination required.** `replace_destination` without a
   non-empty `newDestination` is rejected with `MISSING_DESTINATION`
   (critical).
3. **Replacement destination must be a valid Stellar address.** When a
   `newDestination` is present, it is validated with
   [`validatePayoutDestination`](../src/employees/payoutDestination.ts) — the
   same canonical Ed25519/muxed-account check used elsewhere in the SDK. A
   destination that doesn't parse as a real StrKey account is rejected with
   `INVALID_DESTINATION` (critical), so a typo or placeholder string can't
   silently become the new payout target.
4. **Replacement amount required.** `adjust_amount` without a `newAmount` is
   rejected with `MISSING_AMOUNT` (critical).
5. **Replacement amount must be a positive whole-unit integer.** When a
   `newAmount` is present (as a `bigint` or a numeric string), it must be a
   positive integer — no zero, negative, fractional, or non-numeric values.
   A value that fails this check is rejected with `INVALID_AMOUNT`
   (critical). This check is intentionally lighter than
   [`parsePayrollAmount`](../src/assets/amountParsing.ts): a correction's
   `newAmount` carries no `AssetMetadata` or decimals context, so it can only
   be checked as a raw base-unit integer, not validated against an asset's
   precision.
6. **Privacy-safe messages.** Every issue message is built from the item id
   (masked via `maskCorrectionItemId`) and the field name only — never from
   amounts, destinations, or other payroll data.

`retryableItemIds` collects the ids of every `retry`, `replace_destination`,
or `adjust_amount` correction that passed validation — the set of items an
operator should expect to see resubmitted.

## Idempotency

`createBatchCorrectionRequest(input)` builds a `BatchCorrectionRequest` and
computes a deterministic `correctionId` via
`computeCorrectionIdempotencyKey()`: a SHA-256 hash over the batch id and the
corrections, canonicalized (keys sorted, values stringified) and sorted by
`itemId` before hashing. Submitting the same batch id with the same
corrections — in any order — always produces the same `correctionId`, so a
retried request (network timeout, duplicate webhook, operator double-click)
can be recognized and deduplicated by the caller rather than applied twice.

`isCorrectionRetrySafe(previous, next)` compares two requests' idempotency
keys and confirms a resubmission is safe to apply again (same key) versus a
genuinely different correction set (different key) that needs its own
validation pass.

## Applying corrections

`applyBatchCorrections(items, request)` first runs
`validateBatchCorrectionRequest` and, if valid, applies each correction to a
copy of the matching item:

- `replace_destination` sets the item's `destination` to the new, now-validated
  value.
- `adjust_amount` sets the item's `amount` to the new value.
- `retry`, `skip`, and `cancel` do not mutate `destination`/`amount`.
- Every applied item's `outcome` is set to `pending` so it can be picked up by
  the next resubmission pass.
- Items not named in any correction, and items whose outcome is already
  `succeeded`, are returned unchanged.

The result reports `success`, `appliedCount`, `skippedCount`, and the full
`updatedItems` list. If validation fails, `success` is `false` and no item is
mutated — a batch correction request is all-or-nothing.

## Related behavior

- [`payoutDestination.ts`](../src/employees/payoutDestination.ts) — the
  canonical Stellar address/muxed-account validator reused here.
- [`amountParsing.ts`](../src/assets/amountParsing.ts) — the asset-aware
  amount parser used elsewhere in the SDK where decimals context is
  available; not reused here for the reason explained in rule 5 above.
- [Payout batch retries](payout-batch-retries.md) — the separate batch-level
  retry ledger that tracks attempt counts and settled items across retries;
  a correction request's `retryableItemIds` are typically fed back into that
  ledger's next update.
