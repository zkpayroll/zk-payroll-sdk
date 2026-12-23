# Payroll Adjustment Preview

`PayrollAmendmentPlanner.planAmendment` returns a `preview` alongside its
commitment diffs. The preview reports added, modified, and removed commitment
counts, plus previous and proposed totals and the net change for each asset.
Asset totals are sorted by asset code for stable display and serialization.

The aggregate preview contains no recipient identifiers. Keep detailed diffs
and payroll values within authorized review flows; do not copy them into logs
or error messages.

```ts
const plan = await planner.planAmendment(currentCommitments, amendmentInput);

for (const total of plan.preview.assetTotals) {
  // Show within the authorized payroll review UI.
  display(total.asset, total.previousAmount, total.proposedAmount, total.netChange);
}
```
