# Payroll Approval Quorum Validation (#691)

The `validatePayrollApprovalQuorum` and `assertPayrollApprovalQuorum` utilities validate that payroll executions have acquired the necessary quorum of valid, distinct, and authorized approvers prior to disbursement.

## Features

- **Threshold Enforcement**: Validates that the number of distinct valid approvals meets or exceeds `requiredQuorum`.
- **Authorized Approvers & Role Checks**: Optionally restricts valid approvals to explicit allowlists or specific roles.
- **Self-Approval Guard**: Can enforce that initiators cannot approve their own payroll executions (`allowSelfApproval: false`).
- **Percentage Quorums**: Supports minimum percentage of designated authorized approvers (`minQuorumPercentage`).
- **Structured Error Handling**: Throws `PayrollApprovalQuorumError` with details on missing count and invalid approvers.

## Input validation (#1083)

`validatePayrollApprovalQuorum` throws a `TypeError` (before looking at any approval) when the config can never be satisfied or would fail open:

| Config | Rejected when |
| --- | --- |
| `requiredQuorum` | not a positive integer (`NaN`, `Infinity`, `1.5`, `0`, a string) |
| `minQuorumPercentage` | not a finite number from 0 to 100 |
| `authorizedApprovers` | contains a blank or non-string ID, or has fewer distinct IDs (case- and whitespace-insensitive) than `requiredQuorum` |
| `allowSelfApproval: false` | `initiatorId` is missing or blank |

When `allowedRoles` is set, an approval with no role is listed in `invalidApprovals` ("Approver role is required") instead of counting toward quorum.

Error messages include counts only, never approver IDs.

