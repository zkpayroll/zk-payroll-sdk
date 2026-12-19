# Payroll Policy Revision Comparison

Typed, deterministic comparison of two payroll policy revisions.

## API

- `comparePayrollPolicyRevisions({ previous, next })` — returns a typed diff.
- `validatePayrollPolicyRevisionComparisonInput(input)` — returns structured issues.
- `assertPayrollPolicyRevisionComparisonInput(input)` — throws `PayrollPolicyRevisionComparisonError` on invalid input.

## What it compares

- Revision identifiers: `draftId`, `version`
- Payroll fields: `totalAmount`, `asset`, `scheduleTimestamp`
- Policy: `maxBatchAmount`, `requiredApprovalsCount`, `allowedAsset`
- Recipients: added / removed / amount or destination changed (by recipient `id`)
- Approvals: detects approval-set changes

## Safety

- Inputs are validated before comparison; invalid state throws a typed `PayrollPolicyRevisionComparisonError` (a `ZkPayrollError`, code `ERR_POLICY_REVISION_COMPARISON_INVALID`).
- Error messages and issues are generic and do **not** include recipient addresses, amounts, signatures, or other sensitive payroll data.
- The comparison result reports change kinds/counts only; it does not echo approval signatures or approver identifiers.
- Inputs are not mutated.

## Example

```ts
import { comparePayrollPolicyRevisions } from "@zk-payroll/core";

const diff = comparePayrollPolicyRevisions({ previous, next });
if (diff.hasChanges) {
  console.log(diff.changedFields, diff.summary);
}
```
