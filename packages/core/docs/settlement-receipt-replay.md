# Settlement receipt replay protection

A settlement receipt proves that a payroll payout already happened. Feeding
the same receipt (or the same on-chain transaction with a new receipt ID) back
into an ingestion or verification pipeline can cause duplicate payouts or
duplicate audit records.

`ReceiptReplayGuard` provides a bounded, in-memory replay window that is
dependency-free and synchronous. It can be used on its own or passed into
`verifyPayrollReceipt()` via the `replayGuard` option.

```typescript
import {
  ReceiptReplayGuard,
  RECEIPT_REPLAY_CODES,
  verifyPayrollReceipt,
} from "@zk-payroll/core";

const replayGuard = new ReceiptReplayGuard({ maxEntries: 5_000 });
const result = verifyPayrollReceipt(receipt, { replayGuard });

if (!result.isValid && result.issues.some((i) => i.code === "RECEIPT_REPLAY")) {
  // Do not reprocess this payout.
}
```

## Decisions

Every call returns a `ReceiptReplayDecision`: `{ accepted, code, message }`.
Branch on `code` (exported as `RECEIPT_REPLAY_CODES`), never on `message`.

| Code | Meaning | What the caller should do |
| --- | --- | --- |
| `RECEIPT_REPLAY_ACCEPTED` | First sighting; safe to process once. | Process the payout and audit entry. |
| `RECEIPT_REPLAY_DUPLICATE_ID` | Same receipt ID and same settlement details seen before. | Treat as an idempotent retry: skip it and report success upstream. |
| `RECEIPT_REPLAY_CONFLICT` | Receipt ID reused with different details. | Stop and investigate the collision; do not overwrite the earlier record. |
| `RECEIPT_REPLAY_DUPLICATE_TX` | On-chain transaction already recorded under another receipt ID. | Do not settle again; flag the second receipt for review. |
| `RECEIPT_REPLAY_INVALID_RECEIPT` | Required receipt fields are missing; no state was changed. | Fix or reject the input; it can be retried once it is well formed. |

The required fields are `receiptId`, `payrollId`, `settlementStatus`,
`metadataDigest` and a transaction hash, given either as a string
`transactionReference` or as `transactionReference.txHash`. Empty or
whitespace-only values count as missing.

When the guard runs inside `verifyPayrollReceipt()`, all four rejection codes
surface as a single `RECEIPT_REPLAY` verification issue whose `message` is the
guard's message. Call `inspect()` on the guard directly if you need the exact
code.

Normalization rules:

- receipt IDs and string fields are outer-whitespace-trimmed;
- transaction hashes are trimmed and lowercased, so hex casing cannot bypass
  duplicate detection;
- the fingerprint compared for a repeated receipt ID is
  `(payrollId, settlementStatus, metadataDigest, txHash)`.

`inspect()` is read-only. `record()` commits only when the receipt is
accepted; rejected receipts never consume window capacity. `reset()` clears
the window and `size` reports the number of stored receipts.

### `inspect()` versus `record()`

Use `inspect()` for a dry run, such as a pre-flight UI check. Use `record()`
at the point where the payout is committed. `inspect()` followed later by
`record()` is not atomic: another caller can record the same receipt in
between. The `record()` result is therefore the one to act on, and
`inspect()` alone never protects against a replay.

## Verification integration

When `replayGuard` is supplied to `verifyPayrollReceipt()` (or the async /
batch variants), each receipt that passes the other checks is recorded exactly
once. Replays produce a critical `RECEIPT_REPLAY` issue and an `isValid: false`
result. Malformed or otherwise invalid receipts fail before the guard runs, so
they do not occupy a slot in the replay window.
Guard messages never contain receipt IDs, payroll IDs, hashes or amounts, so
they are safe for UI, logs and telemetry.

## Errors and privacy

Guard decisions and the `RECEIPT_REPLAY` verification issue never contain
receipt values. `ReceiptReplayError` (code `RECEIPT_REPLAY`, from
`receipts/errors`) is different: its `message` and context include the
receipt ID. When you throw it after a rejected decision, log its `code`
rather than its `message` in shared logs or telemetry.

## Restarts and durable storage

The guard holds state only in memory. To keep replay protection across a
restart, call `record()` with the most recent receipts from durable storage,
oldest first, before accepting new traffic. Load at most `maxEntries`
receipts: the window is FIFO, so recording them out of order would evict the
wrong ones first. Receipts older than the window still need a durable
uniqueness check, for example a unique index on the receipt ID and on the
transaction hash.

## Boundaries and limitations

- `maxEntries` must be a positive integer `<= 100_000` (default: `1_000`);
  invalid values throw a `RangeError` at construction time.
- The window is FIFO: once full, the oldest receipt is evicted to make room.
  A replay of an evicted receipt can no longer be detected from memory alone.
- State is per guard instance. Use one guard per process/pipeline (and durable
  storage for definitive replay protection across restarts).
- Boundary tests covering all of the above live in
  `packages/core/tests/receipt-replay-boundaries.test.ts`.
- `packages/core/tests/settlement-receipt-replay-docs.test.ts` fails if the
  decision codes in this page drift from `RECEIPT_REPLAY_CODES`.
