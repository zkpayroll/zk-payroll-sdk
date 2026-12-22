# Batch Execution Progress Reporting

`@zk-payroll/core` provides privacy-preserving progress reporting, snapshot validation, and monotonic transition checks for multi-recipient payroll batch runs (`packages/core/src/batch/batchExecutionProgress.ts`).

## Privacy Contract

Batch execution progress is designed to be safe for UI status panels, structured logs, webhooks, and telemetry:

- Snapshots and events expose **only** aggregate counts (`totalItems`, `completedItems`, `failedItems`, `skippedItems`, `remainingItems`, `percentComplete`), chunk bounds (`currentChunk`, `totalChunks`), lifecycle `stage`, monotonic `sequence`, ISO-8601 `updatedAt`, and bounded `reasonCode` values.
- Sensitive fields (`salary`, `amount`, `recipient`, `employee`, `employeeId`, `proof`, `secret`, `blindingFactor`, `commitment`, `nullifier`, `preimage`, `payroll`) are rejected with `SENSITIVE_DATA_NOT_ALLOWED`.
- All validation error messages are drawn from a static map (`BATCH_EXECUTION_PROGRESS_MESSAGES`) and never echo caller-supplied values.

## Lifecycle Stages

| Stage | Terminal | Description |
|---|---|---|
| `queued` | No | Batch accepted and initialized before execution starts. |
| `validating` | No | Validating batch schema, recipients, and compliance holds. |
| `proving` | No | Generating zero-knowledge salary/payout proofs. |
| `submitting` | No | Submitting payroll transactions or chunks to Soroban. |
| `confirming` | No | Awaiting on-chain ledger confirmation. |
| `completed` | Yes | Every item accounted for (`remainingItems === 0` and `failedItems === 0`). |
| `partially_failed` | Yes | All items processed with both successes and failures (`completedItems > 0`, `failedItems > 0`, `remainingItems === 0`). |
| `failed` | Yes | Execution halted with failure (`reasonCode` indicates category). |
| `cancelled` | Yes | Execution cancelled before completion (`OPERATOR_CANCELLED` or compliance reason). |

## Accounting & Transition Invariants

`validateBatchExecutionProgressSnapshot` and `validateBatchProgressTransition` enforce:

1. **Exact item accounting:** `completedItems + failedItems + skippedItems + remainingItems === totalItems` (`totalItems >= 1`, all non-negative safe integers).
2. **Consistent percentage:** `percentComplete` is finite in `[0, 100]`, equals `0` when nothing is processed, and equals `100` when `remainingItems === 0`.
3. **Chunk bounds:** When `currentChunk` or `totalChunks` is set, `totalChunks >= 1` and `0 <= currentChunk <= totalChunks`.
4. **Stage consistency:** `completed` requires `remainingItems === 0 && failedItems === 0`; `partially_failed` requires `remainingItems === 0 && completedItems > 0 && failedItems > 0`.
5. **Monotonic transitions:** `batchId` and `totalItems` are immutable, `sequence` strictly increases, `completedItems`/`failedItems`/`skippedItems` never decrease, `updatedAt` never moves backwards, and no updates are permitted once a batch reaches a terminal stage.

## Usage

### Reporting Progress

```ts
import { BatchExecutionProgressReporter } from "@zk-payroll/core";

const reporter = new BatchExecutionProgressReporter({
  batchId: "batch-2026-12-01",
  totalItems: 3,
  totalChunks: 2,
  onProgress: (event) => {
    console.info(event.stage, `${event.percentComplete}%`, `seq=${event.sequence}`);
  },
});

reporter.setStage("validating");
reporter.setStage("proving");
reporter.setChunk(1);
reporter.recordItemCompleted(2);
reporter.setStage("submitting");
reporter.setChunk(2);
reporter.recordItemCompleted(1);
reporter.setStage("confirming");
const finalEvent = reporter.finalize();
// finalEvent.stage === "completed", finalEvent.percentComplete === 100
```

### Validating Snapshots & Transitions

```ts
import {
  validateBatchExecutionProgressSnapshot,
  assertValidBatchExecutionProgressSnapshot,
  validateBatchProgressTransition,
} from "@zk-payroll/core";

const check = validateBatchExecutionProgressSnapshot(rawSnapshot);
if (!check.isValid) {
  console.warn(check.issues.map((i) => `${i.field}: ${i.code}`));
}

const safeSnapshot = assertValidBatchExecutionProgressSnapshot(rawSnapshot);
const transitionCheck = validateBatchProgressTransition(prevSnapshot, safeSnapshot);
```

## Error Codes

| Code | Meaning |
|---|---|
| `PROGRESS_SNAPSHOT_INVALID` | Input is not a non-null plain object. |
| `BATCH_ID_REQUIRED` | `batchId` is missing or empty. |
| `STAGE_INVALID` | `stage` is outside `BATCH_EXECUTION_PROGRESS_STAGES`. |
| `TOTAL_ITEMS_INVALID` | `totalItems` is not a positive safe integer. |
| `ITEM_COUNT_INVALID` | Item counter is negative or not a safe integer. |
| `ITEM_ACCOUNTING_MISMATCH` | Item counters do not sum to `totalItems`. |
| `PERCENT_COMPLETE_INVALID` | `percentComplete` is out of `[0, 100]` or inconsistent with counts. |
| `CHUNK_BOUNDS_INVALID` | Chunk index/total is invalid or `currentChunk > totalChunks`. |
| `SEQUENCE_INVALID` | `sequence` is not a non-negative safe integer. |
| `TIMESTAMP_INVALID` | `updatedAt` is not a valid ISO-8601 timestamp with timezone. |
| `STAGE_CONSISTENCY_INVALID` | Stage conflicts with item counts. |
| `REASON_CODE_INVALID` | `reasonCode` is not in `BATCH_PROGRESS_REASON_CODES`. |
| `SENSITIVE_DATA_NOT_ALLOWED` | Snapshot contains a forbidden salary/employee/proof/payroll key. |
| `TRANSITION_BATCH_MISMATCH` | `batchId` changed between snapshots. |
| `TRANSITION_TOTAL_ITEMS_CHANGED` | `totalItems` changed between snapshots. |
| `TRANSITION_FROM_TERMINAL_STAGE` | Update attempted after a terminal stage. |
| `TRANSITION_SEQUENCE_NON_MONOTONIC` | `sequence` did not strictly increase. |
| `TRANSITION_COUNT_REGRESSION` | Processed item counter decreased. |
| `TRANSITION_TIMESTAMP_REGRESSION` | `updatedAt` moved earlier than previous snapshot. |
