# Reset Approval State After a Draft Revision

Issue: [#836 — Reset approval state after a draft revision](https://github.com/zkpayroll/zk-payroll-sdk/issues/836)

Module: `packages/core/src/payroll/approvalInvalidationState.ts`

When a payroll draft is revised, approvals collected for the previous body
must not carry over: an approver signed off on content that no longer exists.
`resetApprovalStateForRevision` returns the approval record to a fresh `draft`
for the new revision so a new approval cycle starts from zero.

## Usage

```ts
import {
  resetApprovalStateForRevision,
  ApprovalInvalidationStateManager,
} from "@zk-payroll/core";

// Pure function
const result = resetApprovalStateForRevision(state, draft.revision, {
  expectedVersion: state.version, // optional optimistic-concurrency guard
  invalidatedBy: "payroll-admin",
});

if (result) {
  result.nextState.status; // "draft"
  result.nextState.approvalCount; // 0
  result.clearedApprovalsCount; // approvals that were discarded
}

// Or through the state manager, right after saving the revision
manager.resetForRevision(draftId, draft.revision);
```

## Behavior

| Previous state | New revision | Result |
| --- | --- | --- |
| `draft`, `pending`, `approved`, `invalidated`, `rejected` | higher | Reset to `draft` at the new revision |
| any non-terminal | same | `undefined` — nothing to reset |
| any | lower, non-integer, or `< 1` | `ApprovalInvalidationError` (`APPROVAL_INVALIDATED_MALFORMED`) |
| `executed`, `superseded` | any | `ApprovalInvalidationError` — terminal states are final |
| any, with a stale `expectedVersion` | any | `ApprovalInvalidationError` (`APPROVAL_INVALIDATED_MODIFICATION`) |

After a reset:

- `approvalCount` is `0` and the old approval window (`expiresAtMs`) is cleared.
- `requiredApprovalsCount` is preserved; the quorum policy did not change.
- `version` increments and the state hash is recomputed.
- If the previous state carried approval progress (`pending`, `approved`,
  `invalidated`, or any approvals), the reason is recorded as
  `APPROVAL_INVALIDATED_MODIFICATION` with `changedFields: ["revision"]`, so
  audit trails show why approvals were dropped.
- A draft revised twice is re-pinned to the latest revision, even when its
  state was already `invalidated`.

`invalidateForRevision` (#829) still exists for callers that only want to mark
old approvals `invalidated`; use `resetForRevision` to start a new approval
cycle on the revised draft.

## Privacy

The reset record and any error contain only counts, revision numbers, status
names and changed field *names*. Employee identifiers, salary amounts and
recipient addresses are never accepted or stored.
