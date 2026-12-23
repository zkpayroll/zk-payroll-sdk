import { PayrollAmendmentPlanner } from "../src/amendments/planner";
import { DefaultAmendmentPolicyValidator } from "../src/policy/validation";

describe("PayrollAmendmentPlanner", () => {
  it("should generate a plan with diffs", async () => {
    const planner = new PayrollAmendmentPlanner(new DefaultAmendmentPolicyValidator());
    const current = [{ recipient: "PRIVATE_EMPLOYEE_A", amount: 100n, asset: "XLM" }];
    const input = {
      payrollId: "1",
      proposedCommitments: [{ recipient: "PRIVATE_EMPLOYEE_A", amount: 200n, asset: "XLM" }],
    };

    const plan = await planner.planAmendment(current, input);

    expect(plan.diffs).toHaveLength(1);
    expect(plan.diffs[0].type).toBe("modified");
    expect(plan.approvalRequired).toBe(true);
    expect(plan.preview).toEqual({
      addedCount: 0,
      modifiedCount: 1,
      removedCount: 0,
      assetTotals: [
        {
          asset: "XLM",
          previousAmount: 100n,
          proposedAmount: 200n,
          netChange: 100n,
        },
      ],
    });
    expect(
      JSON.stringify(plan.preview, (_key, value) =>
        typeof value === "bigint" ? value.toString() : value
      )
    ).not.toContain("PRIVATE_EMPLOYEE");
  });

  it("reports additions, removals, asset changes, and unchanged totals safely", async () => {
    const planner = new PayrollAmendmentPlanner(new DefaultAmendmentPolicyValidator());
    const current = [
      { recipient: "PRIVATE_EMPLOYEE_A", amount: 100n, asset: "USDC" },
      { recipient: "PRIVATE_EMPLOYEE_B", amount: 50n, asset: "XLM" },
    ];
    const input = {
      payrollId: "private-payroll-id",
      proposedCommitments: [
        { recipient: "PRIVATE_EMPLOYEE_A", amount: 150n, asset: "USDC" },
        { recipient: "PRIVATE_EMPLOYEE_C", amount: 20n, asset: "XLM" },
      ],
    };

    const plan = await planner.planAmendment(current, input);

    expect(plan.preview).toEqual({
      addedCount: 1,
      modifiedCount: 1,
      removedCount: 1,
      assetTotals: [
        { asset: "USDC", previousAmount: 100n, proposedAmount: 150n, netChange: 50n },
        { asset: "XLM", previousAmount: 50n, proposedAmount: 20n, netChange: -30n },
      ],
    });
    expect(plan.warnings.join(" ")).not.toContain("PRIVATE_EMPLOYEE");
    expect(plan.warnings.join(" ")).not.toContain("private-payroll-id");
  });

  it("returns an empty preview for unchanged empty commitments", async () => {
    const planner = new PayrollAmendmentPlanner(new DefaultAmendmentPolicyValidator());
    const plan = await planner.planAmendment([], { payrollId: "payroll", proposedCommitments: [] });

    expect(plan.preview).toEqual({
      addedCount: 0,
      modifiedCount: 0,
      removedCount: 0,
      assetTotals: [],
    });
    expect(plan.approvalRequired).toBe(false);
  });

  it("does not expose sensitive policy error details", async () => {
    const planner = new PayrollAmendmentPlanner({
      validate: async () => {
        throw new Error("Employee PRIVATE_EMPLOYEE salary 5000 proof PRIVATE_PROOF");
      },
    });

    await expect(
      planner.planAmendment([], {
        payrollId: "PRIVATE_PAYROLL",
        proposedCommitments: [],
      })
    ).rejects.toThrow("Payroll amendment policy validation failed.");
  });
});
