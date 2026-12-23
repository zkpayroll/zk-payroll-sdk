import { executePayrollDryRun } from "../src/payroll/dryRunExecutor";
import type { PayrollRecipientInput } from "../src/payroll/recipientResolver";

function entry(overrides: Partial<PayrollRecipientInput> = {}): PayrollRecipientInput {
  return {
    employeeId: "employee-private-id",
    amount: 125n,
    asset: "XLM",
    ...overrides,
  };
}

describe("executePayrollDryRun", () => {
  it("returns totals and a fee estimate for a valid batch", async () => {
    const entries = [entry({ amount: 1n }), entry({ employeeId: "employee-2", amount: 2n })];
    const estimateFee = jest.fn().mockResolvedValue(7n);

    await expect(executePayrollDryRun(entries, { estimateFee })).resolves.toEqual({
      wouldSubmit: true,
      totalAmount: 3n,
      recipientCount: 2,
      estimatedFee: 7n,
      issues: [],
    });
    expect(estimateFee).toHaveBeenCalledWith(entries);
  });

  it("reports an empty batch without trying to estimate fees", async () => {
    const estimateFee = jest.fn().mockResolvedValue(1n);

    await expect(executePayrollDryRun([], { estimateFee })).resolves.toMatchObject({
      wouldSubmit: false,
      totalAmount: 0n,
      recipientCount: 0,
      issues: [{ code: "EMPTY_BATCH", message: "Payroll batch cannot be empty." }],
    });
    expect(estimateFee).not.toHaveBeenCalled();
  });

  it("reports invalid row values without including employee identifiers", async () => {
    const entries = [
      entry({ amount: 0n, asset: " " }),
      entry({ employeeId: "employee-private-id", amount: -1n }),
    ];
    const estimateFee = jest.fn().mockResolvedValue(1n);

    const result = await executePayrollDryRun(entries, { estimateFee });

    expect(result.wouldSubmit).toBe(false);
    expect(result.issues.map(({ code }) => code)).toEqual([
      "INVALID_AMOUNT",
      "INVALID_ASSET",
      "DUPLICATE_EMPLOYEE",
      "INVALID_AMOUNT",
    ]);
    expect(JSON.stringify(result.issues)).not.toContain("employee-private-id");
    expect(estimateFee).not.toHaveBeenCalled();
  });

  it("converts fee estimation failures to a safe incomplete-preview issue", async () => {
    const sensitiveDetails = [
      "employee-private-id",
      "salary-private-value",
      "proof-private-value",
      "payroll-private-id",
    ];
    const estimateFee = jest.fn().mockRejectedValue(new Error(sensitiveDetails.join(" ")));

    const result = await executePayrollDryRun([entry()], { estimateFee });

    expect(result).toMatchObject({
      wouldSubmit: false,
      estimatedFee: undefined,
      issues: [
        {
          code: "FEE_ESTIMATION_FAILED",
          message: "Fee estimation failed; the payroll preview is incomplete.",
        },
      ],
    });
    const diagnostics = JSON.stringify(result.issues);
    for (const detail of sensitiveDetails) {
      expect(diagnostics).not.toContain(detail);
    }
  });
});
