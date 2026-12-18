# Payroll Run Cancellation Flow (#1176, #1177, #1178, #1179)

A payroll run may be cancelled only while it is still `draft` or `scheduled`.
Once a run is `executed`, `cancelled`, or `failed`, it is terminal and cannot
move to `cancelled`. The cancellation helpers evaluate a request against that
rule, validate request fields, and produce a privacy-safe plan before any
caller submits an on-chain cancellation.

## When a run can be cancelled

| Current status | Cancelling to `cancelled` |
| --- | --- |
| `draft` | Allowed |
| `scheduled` | Allowed |
| `executed` | Blocked (terminal) |
| `cancelled` | Blocked (already cancelled) |
| `failed` | Blocked (terminal) |

This matches the transition table in
[payroll-run-status-transitions](./payroll-run-status-transitions.md).

## Request shape

```typescript
interface PayrollRunCancellationRequest {
  runId: string;
  reason: string; // CancellationReasonCode
  currentStatus: string;
  requestedAt?: number; // epoch ms
  note?: string; // free-text; never echoed into errors or logs
}
```

`reason` must be one of the SDK's supported
[`CANCELLATION_REASONS`](../src/payroll/cancellation.ts) codes:
`insufficient_funds`, `duplicate_run`, `employee_dispute`, `compliance_hold`,
`schedule_error`, or `other`.

## Evaluation

```typescript
import {
  evaluatePayrollRunCancellation,
  assertPayrollRunCancellable,
  isPayrollRunCancellable,
  formatPayrollRunCancellationSummary,
} from "@zk-payroll/core";

const request = {
  runId: "run-123",
  reason: "schedule_error",
  currentStatus: "scheduled",
};

const evaluation = evaluatePayrollRunCancellation(request);
// evaluation.ok === true
// evaluation.fromStatus === "scheduled"
// evaluation.toStatus === "cancelled"

if (isPayrollRunCancellable(request)) {
  const plan = assertPayrollRunCancellable(request);
  // plan.reasonLabel === "Schedule error"
}

console.log(formatPayrollRunCancellationSummary(evaluation));
```

- `evaluatePayrollRunCancellation(request, now?)` returns a structured result
  and never throws. On success, `toStatus` is always `cancelled`.
- `isPayrollRunCancellable(request, now?)` returns a boolean and never throws.
- `assertPayrollRunCancellable(request, now?)` throws
  `PayrollRunCancellationError` when the run cannot be cancelled, and returns
  a `PayrollRunCancellationPlan` on success.
- `isCancellablePayrollRunStatus(status)` reports whether a status allows
  cancellation.

### Error codes

| Code | Meaning |
| --- | --- |
| `PAYROLL_RUN_CANCELLATION_MISSING_RUN_ID` | `runId` is missing or empty |
| `PAYROLL_RUN_CANCELLATION_INVALID_RUN_ID` | `runId` is not a non-empty string |
| `PAYROLL_RUN_CANCELLATION_MISSING_REASON` | `reason` is missing |
| `PAYROLL_RUN_CANCELLATION_UNKNOWN_REASON` | `reason` is not a supported code |
| `PAYROLL_RUN_CANCELLATION_MISSING_STATUS` | `currentStatus` is missing |
| `PAYROLL_RUN_CANCELLATION_UNKNOWN_STATUS` | `currentStatus` is not a known run status |
| `PAYROLL_RUN_CANCELLATION_ALREADY_CANCELLED` | Run is already `cancelled` |
| `PAYROLL_RUN_CANCELLATION_NOT_CANCELLABLE` | Status is terminal (`executed` / `failed`) |
| `PAYROLL_RUN_CANCELLATION_REQUESTED_AT_INVALID` | `requestedAt` is not a non-negative integer epoch-ms value |

## Validation

`validatePayrollRunCancellation()` checks every request field together and
accumulates issues for forms and preflight checks:

```typescript
import {
  validatePayrollRunCancellation,
  assertValidPayrollRunCancellation,
} from "@zk-payroll/core";

const result = validatePayrollRunCancellation(request, {
  now: Date.now(),
  strict: false,
});

if (!result.isValid) {
  console.error(result.errors.join("; "));
}
```

Checks:

- `runId` must be a non-empty string.
- `reason` must be a supported cancellation reason code.
- `currentStatus` must be a known payroll run status that may move to
  `cancelled` (`draft` or `scheduled`).
- `requestedAt`, when provided, must be a non-negative integer epoch-ms value.
- An `other` reason without a non-empty `note` is a warning. With
  `strict: true`, warnings become errors.

`assertValidPayrollRunCancellation()` throws `PayrollRunCancellationError`
with the first error code when validation fails.

## Privacy

Results, errors, and summaries carry only run-status names, stable reason
codes, and timing metadata. The free-text `note` field is never copied into
messages, error context, or log summaries. Salary amounts, employee
identifiers, and proof data are never read by these helpers.

## Flow summary

1. Collect `runId`, `reason`, and the run's `currentStatus`.
2. Call `validatePayrollRunCancellation` (or `assertValidPayrollRunCancellation`)
   to surface every field/state problem at once.
3. Call `assertPayrollRunCancellable` (or `evaluatePayrollRunCancellation`)
   to obtain a cancellation plan.
4. Submit the cancellation on-chain and confirm via the `payroll_cancelled`
   event decoder.
