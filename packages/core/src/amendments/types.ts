export interface PayrollAmendmentInput {
  payrollId: string;
  proposedCommitments: {
    recipient: string;
    amount: bigint;
    asset: string;
  }[];
}

export interface AmendmentPlan {
  diffs: {
    type: "added" | "removed" | "modified";
    recipient: string;
    oldAmount?: bigint;
    newAmount?: bigint;
    asset: string;
  }[];
  approvalRequired: boolean;
  warnings: string[];
  preview: PayrollAdjustmentPreviewResult;
  executionSteps: {
    action: "approve" | "submit" | "update";
    description: string;
    contractCall?: {
      method: string;
      args: any[];
    };
  }[];
}

/** Aggregate, privacy-conscious result of previewing a payroll adjustment. */
export interface PayrollAdjustmentPreviewResult {
  addedCount: number;
  modifiedCount: number;
  removedCount: number;
  assetTotals: PayrollAdjustmentAssetTotal[];
}

/** Before/after totals for one asset in a payroll adjustment preview. */
export interface PayrollAdjustmentAssetTotal {
  asset: string;
  previousAmount: bigint;
  proposedAmount: bigint;
  netChange: bigint;
}
