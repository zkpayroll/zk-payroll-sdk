# Employee Commitment Rotation (#1172 #1173 #1174 #1175)

## Overview

Employee commitment rotation re-randomizes an employee's ZK commitment without
changing underlying payroll data. Teams use it to break long-lived commitment
linkage across payroll periods and to refresh commitments after a linkage risk.

Rotation is distinct from commitment replacement (`commitmentReplacement.ts`),
which swaps the commitment when salary, wallet, or nullifier inputs change.

## API

`validateEmployeeCommitmentRotation(request, options?)` in
`packages/core/src/employees/commitmentRotation.ts` returns a structured
accept/reject result. Call it before submitting a rotation to the payroll
contract.

```ts
import {
  validateEmployeeCommitmentRotation,
  EmployeeCommitmentRotationReason,
} from "@zk-payroll/core";

const result = validateEmployeeCommitmentRotation({
  employeeId: "emp-1",
  newCommitmentHash: "abc123...",
  reason: EmployeeCommitmentRotationReason.SCHEDULED_PRIVACY,
  requestedAt: Date.now(),
});

if (!result.accepted) {
  // result.code and result.message are safe to display
}
```

## Request fields

| Field | Purpose |
| --- | --- |
| `employeeId` | Stable employee identifier. |
| `newCommitmentHash` | Hash of the fresh commitment. Required and must differ from the current hash. |
| `reason` | One of `SCHEDULED_PRIVACY`, `LINKAGE_RISK`, `POLICY_REFRESH`, `MANUAL`. |
| `requestedAt` | Epoch ms when the request was created. |
| `currentCommitmentHash` | Optional hash being rotated; used to reject no-op rotations. |
| `lastRotatedAt` | Optional epoch ms of the previous rotation; used for cooldown. |

## Validation rules

1. `newCommitmentHash` must be a non-empty string.
2. `reason` must be a supported `EmployeeCommitmentRotationReason`.
3. Rotation is rejected while a payroll run is active for the employee
   (`runIsActive`). Active runs hold a commitment snapshot.
4. The new hash must differ from `currentCommitmentHash` and must not appear in
   `existingCommitmentHashes`.
5. A cooldown (`minRotationIntervalMs`, default 24 hours) applies after
   `lastRotatedAt`. Pass `0` to disable it.

## Privacy

No function accepts or returns raw salary amounts, nullifiers, or other
private payroll fields. Result messages never include those values. Hashes are
handled as opaque strings only.

## Tests

Focused coverage lives in
`packages/core/tests/employee-commitment-rotation.test.ts`.
