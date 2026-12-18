# Approval Snapshot Freshness Checks (#1180, #1181, #1182)

An approval snapshot records the draft state at approval time together with
`metadata.approvedAt` and an integrity checksum. A snapshot can still match its
checksum and yet be too old to use for execution. The freshness helpers
classify a snapshot relative to a reference time so callers can refresh the
approval before submitting a payroll run.

## Statuses

| Status | Condition | Usable for execution |
| --- | --- | --- |
| `fresh` | `ageMs <= staleAfterMs` | Yes |
| `stale` | `staleAfterMs < ageMs <= maxAgeMs` | Yes, with a warning |
| `expired` | `ageMs > maxAgeMs` | No |
| `unknown` | Snapshot or `approvedAt` is missing/invalid, or `approvedAt` is further in the future than `clockSkewMs` | No |

`ageMs` is `now - approvedAt`, clamped to `0` when `approvedAt` is in the
future within the clock-skew tolerance. Both thresholds are inclusive on the
fresh side: a snapshot exactly at `staleAfterMs` is still `fresh`, and a
snapshot exactly at `maxAgeMs` is still `stale` (not `expired`).

## Defaults

| Option | Default | Meaning |
| --- | --- | --- |
| `now` | `Date.now()` | Reference time in epoch milliseconds |
| `maxAgeMs` | 24 hours | Maximum age before the snapshot is expired |
| `staleAfterMs` | 1 hour | Age after which the snapshot is stale |
| `clockSkewMs` | 60 seconds | Allowed future drift for `approvedAt` |

When `maxAgeMs` is set lower than the default stale threshold and
`staleAfterMs` is omitted, the stale threshold is capped at `maxAgeMs`.

## Evaluation

```typescript
import {
  createApprovalSnapshot,
  evaluateApprovalSnapshotFreshness,
  isApprovalSnapshotFresh,
  assertApprovalSnapshotFresh,
  formatApprovalSnapshotFreshnessSummary,
} from "@zk-payroll/core";

const snapshot = createApprovalSnapshot(draft, approver, { now: approvedAt });

const freshness = evaluateApprovalSnapshotFreshness(snapshot, {
  now: Date.now(),
  maxAgeMs: 24 * 60 * 60 * 1000,
  staleAfterMs: 60 * 60 * 1000,
});

if (freshness.status === "expired") {
  // Re-approve the draft before execution.
}

console.log(formatApprovalSnapshotFreshnessSummary(freshness));
```

`isApprovalSnapshotFresh()` returns `true` only for `fresh` snapshots.
`assertApprovalSnapshotFresh()` returns the freshness result for a fresh
snapshot and throws `ApprovalSnapshotFreshnessError` for `stale`, `expired`,
or `unknown` snapshots.

## Validation

`validateApprovalSnapshotFreshness()` validates the snapshot metadata and the
freshness options together and accumulates every issue:

```typescript
import {
  validateApprovalSnapshotFreshness,
  assertValidApprovalSnapshotFreshness,
} from "@zk-payroll/core";

const result = validateApprovalSnapshotFreshness(snapshot, {
  now: Date.now(),
  maxAgeMs: 24 * 60 * 60 * 1000,
  staleAfterMs: 60 * 60 * 1000,
});

if (!result.isValid) {
  console.error(result.errors.join("; "));
}
```

Checks:

- `metadata.approvedAt` must be present and a non-negative integer epoch-ms
  value, and must not be further in the future than `clockSkewMs`.
- `metadata.checksum` must be a non-empty string.
- `now`, `maxAgeMs`, `staleAfterMs`, and `clockSkewMs` must be valid integer
  millisecond values. `maxAgeMs` must be positive. `staleAfterMs` must not
  exceed `maxAgeMs`.
- A stale snapshot produces a warning. An expired snapshot produces an error.
  With `strict: true`, warnings become errors.

`assertValidApprovalSnapshotFreshness()` throws
`ApprovalSnapshotFreshnessError` with all issues when validation fails.

## Error codes

`ApprovalSnapshotFreshnessError` extends `ZkPayrollError` and carries a stable
`code`:

| Code | Meaning |
| --- | --- |
| `APPROVAL_SNAPSHOT_FRESH` | Snapshot is fresh |
| `APPROVAL_SNAPSHOT_STALE` | Snapshot is stale |
| `APPROVAL_SNAPSHOT_EXPIRED` | Snapshot is expired |
| `APPROVAL_SNAPSHOT_INVALID` | Snapshot is missing or malformed |
| `APPROVAL_SNAPSHOT_TIMESTAMP_INVALID` | `approvedAt` is not a usable timestamp |
| `APPROVAL_SNAPSHOT_APPROVED_AT_MISSING` | `approvedAt` is missing |
| `APPROVAL_SNAPSHOT_TIMESTAMP_IN_FUTURE` | `approvedAt` is beyond the clock skew |
| `APPROVAL_SNAPSHOT_CHECKSUM_MISSING` | Checksum is missing |
| `APPROVAL_SNAPSHOT_CHECKSUM_INVALID` | Checksum is not a non-empty string |
| `APPROVAL_SNAPSHOT_FRESHNESS_OPTIONS_INVALID` | Freshness options are invalid |
| `APPROVAL_SNAPSHOT_FRESHNESS_NOW_INVALID` | `now` is invalid |
| `APPROVAL_SNAPSHOT_FRESHNESS_MAX_AGE_INVALID` | `maxAgeMs` is invalid |
| `APPROVAL_SNAPSHOT_FRESHNESS_STALE_AFTER_INVALID` | `staleAfterMs` is invalid |
| `APPROVAL_SNAPSHOT_FRESHNESS_STALE_AFTER_EXCEEDS_MAX_AGE` | `staleAfterMs > maxAgeMs` |
| `APPROVAL_SNAPSHOT_FRESHNESS_CLOCK_SKEW_INVALID` | `clockSkewMs` is invalid |

Use `isApprovalSnapshotFreshnessError()` to detect these errors and
`getApprovalSnapshotFreshnessErrorMessage()` to get a privacy-safe message.

## Privacy

Freshness results, issues, and errors contain only timing metadata and field
names. They never include draft entries, recipient identifiers, or salary
amounts.
