# Compliance Hold Status Handling

`@zk-payroll/core` provides fail-closed parsing, strict status validation, lifecycle transition guards, and scope-prioritized blocking checks for compliance holds (`packages/core/src/compliance/`).

## Hold Scopes & Priority

Holds apply at four scopes, evaluated from broadest to narrowest by `findBlockingHold` and `isPayrollActionBlocked`:

1. `employer`
2. `period`
3. `batch`
4. `employee`

An employer-wide hold takes precedence over period, batch, or employee holds.

## Fail-Closed Semantics

Compliance holds use three states:

- `active`: blocks payroll actions within its scope.
- `released`: explicitly cleared (`releasedBy` and `releasedAt >= placedAt` required); does not block.
- `unknown`: indeterminate or malformed status (produced by `parseHoldStatus` when fields are missing or unrecognized). Treated as **blocking** so payroll never executes silently under an unresolved hold.

`evaluateComplianceHoldStatusFailClosed(target, rawHolds)` parses and strictly validates every hold status before checking `isPayrollActionBlocked`. If the input is not an array, or any record is malformed, contains `state: "unknown"`, or fails validation, it returns `{ blocked: true, failedClosed: true, validationIssues, explanation }` with a privacy-safe explanation.

## Privacy Contract

- Error codes and messages come strictly from `HOLD_STATUS_VALIDATION_MESSAGES` — caller-supplied `holdId`, `target.id`, `placedBy`, `releasedBy`, `note`, and `releaseReason` are never echoed in error messages or error context.
- Forbidden sensitive fields (`salary`, `amount`, `proof`, `secret`, `blindingFactor`, `commitment`, `nullifier`, `preimage`, `payroll`) are rejected with `SENSITIVE_DATA_NOT_ALLOWED`.

## Lifecycle Validation Rules

- `validateComplianceHoldStatus(raw, { allowUnknown?: boolean })`: validates structure, scope, state, `reasonCode`, `placedBy`, `placedAt`, release metadata (`released` requires `releasedBy` + `releasedAt >= placedAt`; `active` forbids release fields), and privacy rules.
- `assertValidComplianceHoldStatus(raw, options)`: throws `ComplianceHoldStatusValidationError` (extending `ZkPayrollError`) on failure and returns a deeply frozen `ComplianceHold` on success.
- `validateComplianceHoldStatusList(rawList, options)`: validates every item and rejects duplicate `holdId` values (`DUPLICATE_HOLD_ID`).
- `validateHoldStatusTransition(previous, next)`: requires matching `holdId` and `target`, and treats `released` as terminal (`HOLD_TRANSITION_FROM_RELEASED` if transitioned back to `active` or `unknown`).

## Usage

```ts
import {
  evaluateComplianceHoldStatusFailClosed,
  validateComplianceHoldStatus,
  validateHoldStatusTransition,
} from "@zk-payroll/core/compliance";

const check = evaluateComplianceHoldStatusFailClosed(
  { employer: "emp-1", period: "2026-12", batch: "batch-1", employee: "worker-42" },
  rawHoldsFromApi
);

if (check.blocked) {
  console.warn(check.explanation, check.failedClosed ? "(fail-closed)" : "");
}
```
