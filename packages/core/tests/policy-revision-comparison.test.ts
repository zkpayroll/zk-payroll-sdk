import {
  assertPayrollPolicyRevisionComparisonInput,
  comparePayrollPolicyRevisions,
  PayrollPolicyRevisionComparisonError,
  validatePayrollPolicyRevisionComparisonInput,
} from "../src/policy/revisionComparison";
import type { PayrollDraft } from "../src/policy/revisionComparison";

function baseDraft(overrides: Partial<PayrollDraft> = {}): PayrollDraft {
  return {
    draftId: "draft-1",
    version: 1,
    totalAmount: 1000n,
    asset: "USDC",
    recipients: [
      {
        id: "r1",
        amount: 600n,
        recipientAddress: "GAAA1111111111111111111111111111111111111111111111111111",
      },
      {
        id: "r2",
        amount: 400n,
        recipientAddress: "GBBB2222222222222222222222222222222222222222222222222222",
      },
    ],
    scheduleTimestamp: 100,
    policy: { maxBatchAmount: 5000n, requiredApprovalsCount: 2, allowedAsset: "USDC" },
    approvals: [{ approver: "GAPPROVER1", signature: "sig1", approvedAt: 50 }],
    ...overrides,
  };
}

describe("payroll policy revision comparison", () => {
  it("reports no changes for identical revisions", () => {
    const result = comparePayrollPolicyRevisions({ previous: baseDraft(), next: baseDraft() });
    expect(result.hasChanges).toBe(false);
    expect(result.changedFields).toEqual([]);
    expect(result.recipientChanges).toEqual([]);
    expect(result.summary).toEqual({
      addedRecipients: 0,
      removedRecipients: 0,
      modifiedRecipients: 0,
      approvalCountChanged: false,
    });
  });

  it("detects policy, amount, and schedule changes", () => {
    const next = baseDraft({
      version: 2,
      totalAmount: 1200n,
      scheduleTimestamp: 200,
      policy: { maxBatchAmount: 7000n, requiredApprovalsCount: 3, allowedAsset: "XLM" },
    });
    const result = comparePayrollPolicyRevisions({ previous: baseDraft(), next });
    expect(result.hasChanges).toBe(true);
    expect(result.changedFields).toEqual(
      expect.arrayContaining([
        "version",
        "totalAmount",
        "scheduleTimestamp",
        "policy.maxBatchAmount",
        "policy.requiredApprovalsCount",
        "policy.allowedAsset",
      ])
    );
  });

  it("detects recipient add/remove/modify", () => {
    const next = baseDraft({
      recipients: [
        {
          id: "r1",
          amount: 700n,
          recipientAddress: "GCCC3333333333333333333333333333333333333333333333333333",
        }, // modified
        {
          id: "r3",
          amount: 300n,
          recipientAddress: "GDDD4444444444444444444444444444444444444444444444444444",
        }, // added
      ],
    });
    const result = comparePayrollPolicyRevisions({ previous: baseDraft(), next });
    const kinds = result.recipientChanges.map((c) => `${c.recipientId}:${c.kind}`).sort();
    expect(kinds).toEqual(
      ["r1:amount_changed", "r1:recipient_changed", "r2:removed", "r3:added"].sort()
    );
    expect(result.summary.addedRecipients).toBe(1);
    expect(result.summary.removedRecipients).toBe(1);
    expect(result.summary.modifiedRecipients).toBe(1);
  });

  it("detects approval set changes without leaking approval contents in result", () => {
    const next = baseDraft({
      approvals: [{ approver: "GOTHER", signature: "sig2", approvedAt: 99 }],
    });
    const result = comparePayrollPolicyRevisions({ previous: baseDraft(), next });
    expect(result.changedFields).toContain("approvals");
    expect(result.summary.approvalCountChanged).toBe(false);
    // result must not echo signatures/approver addresses
    expect(JSON.stringify(result)).not.toContain("sig1");
    expect(JSON.stringify(result)).not.toContain("sig2");
    expect(JSON.stringify(result)).not.toContain("GAPPROVER1");
  });

  it("does not mutate inputs", () => {
    const previous = baseDraft();
    const next = baseDraft({ version: 2 });
    const prevCopy = JSON.stringify(previous, (_, v) => (typeof v === "bigint" ? v.toString() : v));
    comparePayrollPolicyRevisions({ previous, next });
    expect(JSON.stringify(previous, (_, v) => (typeof v === "bigint" ? v.toString() : v))).toBe(
      prevCopy
    );
  });
});

describe("payroll policy revision comparison validation", () => {
  it("rejects missing revisions", () => {
    const issues = validatePayrollPolicyRevisionComparisonInput({
      previous: undefined as unknown as PayrollDraft,
      next: baseDraft(),
    });
    expect(issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "MISSING_PREVIOUS_REVISION", path: "previous" }),
      ])
    );
  });

  it("rejects malformed policy/amount/recipients", () => {
    const bad = baseDraft({
      totalAmount: -1n as unknown as bigint,
      policy: { maxBatchAmount: 1n, requiredApprovalsCount: -1, allowedAsset: "" },
      recipients: [{ id: "", amount: 1n, recipientAddress: "" }],
    });
    const issues = validatePayrollPolicyRevisionComparisonInput({
      previous: baseDraft(),
      next: bad,
    });
    const codes = issues.map((i) => i.code);
    expect(codes).toEqual(
      expect.arrayContaining(["INVALID_TOTAL_AMOUNT", "INVALID_POLICY", "INVALID_RECIPIENTS"])
    );
  });

  it("assert throws safe typed error without leaking sensitive values", () => {
    const bad = baseDraft({ draftId: "", version: -1, scheduleTimestamp: -5 });
    expect(() =>
      assertPayrollPolicyRevisionComparisonInput({ previous: bad, next: baseDraft() })
    ).toThrow(PayrollPolicyRevisionComparisonError);
    try {
      assertPayrollPolicyRevisionComparisonInput({ previous: bad, next: baseDraft() });
    } catch (e) {
      const err = e as PayrollPolicyRevisionComparisonError;
      expect(err.code).toBe("ERR_POLICY_REVISION_COMPARISON_INVALID");
      expect(err.issues.length).toBeGreaterThan(0);
      // no recipient addresses / amounts echoed
      expect(err.message).not.toContain("GAAA");
      expect(err.message).not.toContain("1000");
      expect(JSON.stringify(err.issues)).not.toContain("GAAA");
    }
  });

  it("compare throws on invalid input", () => {
    expect(() =>
      comparePayrollPolicyRevisions({
        previous: baseDraft(),
        next: undefined as unknown as PayrollDraft,
      })
    ).toThrow(PayrollPolicyRevisionComparisonError);
  });
});
