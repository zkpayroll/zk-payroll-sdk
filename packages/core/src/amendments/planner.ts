import {
  PayrollAdjustmentPreviewResult,
  PayrollAmendmentInput,
  AmendmentPlan,
} from "./types";
import { comparePayrollCommitments } from "../batch/diff";
import { AmendmentPolicyValidator } from "../policy/validation";

function createAdjustmentPreview(
  currentCommitments: { recipient: string; amount: bigint; asset: string }[],
  proposedCommitments: PayrollAmendmentInput["proposedCommitments"],
  diffs: AmendmentPlan["diffs"]
): PayrollAdjustmentPreviewResult {
  const assetTotals = new Map<string, { previousAmount: bigint; proposedAmount: bigint }>();

  for (const commitment of currentCommitments) {
    const totals = assetTotals.get(commitment.asset) ?? {
      previousAmount: 0n,
      proposedAmount: 0n,
    };
    totals.previousAmount += commitment.amount;
    assetTotals.set(commitment.asset, totals);
  }

  for (const commitment of proposedCommitments) {
    const totals = assetTotals.get(commitment.asset) ?? {
      previousAmount: 0n,
      proposedAmount: 0n,
    };
    totals.proposedAmount += commitment.amount;
    assetTotals.set(commitment.asset, totals);
  }

  return {
    addedCount: diffs.filter((diff) => diff.type === "added").length,
    modifiedCount: diffs.filter((diff) => diff.type === "modified").length,
    removedCount: diffs.filter((diff) => diff.type === "removed").length,
    assetTotals: [...assetTotals.entries()]
      .sort(([assetA], [assetB]) => assetA.localeCompare(assetB))
      .map(([asset, totals]) => ({
        asset,
        ...totals,
        netChange: totals.proposedAmount - totals.previousAmount,
      })),
  };
}

export class PayrollAmendmentPlanner {
  constructor(private validator: AmendmentPolicyValidator) {}

  async planAmendment(
    currentCommitments: { recipient: string; amount: bigint; asset: string }[],
    input: PayrollAmendmentInput
  ): Promise<AmendmentPlan> {
    const diffs = comparePayrollCommitments(currentCommitments, input);
    let warnings: string[];
    try {
      ({ warnings } = await this.validator.validate(input));
    } catch {
      throw new Error("Payroll amendment policy validation failed.");
    }

    const approvalRequired = diffs.length > 0;

    return {
      diffs: diffs as any,
      approvalRequired,
      warnings,
      preview: createAdjustmentPreview(currentCommitments, input.proposedCommitments, diffs),
      executionSteps: diffs.map((d) => ({
        action: "update",
        description: `Update commitment for ${d.recipient}`,
      })),
    };
  }
}
