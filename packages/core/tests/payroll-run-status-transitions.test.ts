import {
  PAYROLL_RUN_STATUS_TRANSITIONS,
  PAYROLL_RUN_STATUSES,
  PayrollRunStatusTransitionError,
  assertPayrollRunStatusHistory,
  assertPayrollRunStatusTransition,
  canTransitionPayrollRunStatus,
  getAllowedPayrollRunStatusTransitions,
  isTerminalPayrollRunStatus,
  validatePayrollRunStatusHistory,
  validatePayrollRunStatusTransition,
} from "../src/payroll/runStatus";

function captureError(fn: () => void): PayrollRunStatusTransitionError {
  try {
    fn();
  } catch (error) {
    return error as PayrollRunStatusTransitionError;
  }
  throw new Error("expected function to throw");
}

describe("payroll run status transitions", () => {
  it("allows the forward lifecycle: draft to scheduled to a final outcome", () => {
    expect(canTransitionPayrollRunStatus("draft", "scheduled")).toBe(true);
    expect(canTransitionPayrollRunStatus("scheduled", "executed")).toBe(true);
    expect(canTransitionPayrollRunStatus("scheduled", "failed")).toBe(true);
  });

  it("allows cancelling a run before it executes", () => {
    expect(canTransitionPayrollRunStatus("draft", "cancelled")).toBe(true);
    expect(canTransitionPayrollRunStatus("scheduled", "cancelled")).toBe(true);
  });

  it("rejects skipping scheduling", () => {
    expect(canTransitionPayrollRunStatus("draft", "executed")).toBe(false);
    expect(canTransitionPayrollRunStatus("draft", "failed")).toBe(false);
  });

  it("rejects any move out of a terminal status", () => {
    expect(canTransitionPayrollRunStatus("executed", "scheduled")).toBe(false);
    expect(canTransitionPayrollRunStatus("cancelled", "draft")).toBe(false);
    expect(canTransitionPayrollRunStatus("failed", "scheduled")).toBe(false);
    expect(canTransitionPayrollRunStatus("failed", "executed")).toBe(false);
  });

  it("rejects staying in the same status", () => {
    expect(canTransitionPayrollRunStatus("scheduled", "scheduled")).toBe(false);
  });

  it("normalizes case and whitespace like parsePayrollRunStatus", () => {
    expect(canTransitionPayrollRunStatus(" DRAFT ", "Scheduled")).toBe(true);
  });

  it("treats unknown or missing statuses as non-transitions instead of throwing", () => {
    expect(canTransitionPayrollRunStatus("draft", undefined)).toBe(false);
    expect(canTransitionPayrollRunStatus(42, "scheduled")).toBe(false);
    expect(canTransitionPayrollRunStatus("paused", "scheduled")).toBe(false);
  });

  it("throws a typed error for an unknown status without echoing the value", () => {
    const secret = "salary-private-value";
    const error = captureError(() => assertPayrollRunStatusTransition(secret, "scheduled"));

    expect(error).toBeInstanceOf(PayrollRunStatusTransitionError);
    expect(error.code).toBe("UNKNOWN_STATUS");
    expect(error.message).not.toContain(secret);
    expect(JSON.stringify(error)).not.toContain(secret);
  });

  it("throws MISSING_STATUS when the target status is empty", () => {
    const error = captureError(() => assertPayrollRunStatusTransition("draft", "  "));

    expect(error.code).toBe("MISSING_STATUS");
  });

  it("reports an invalid transition with the normalized statuses", () => {
    const error = captureError(() => assertPayrollRunStatusTransition("draft", "executed"));

    expect(error).toBeInstanceOf(PayrollRunStatusTransitionError);
    expect(error.code).toBe("INVALID_TRANSITION");
    expect(error.from).toBe("draft");
    expect(error.to).toBe("executed");
  });

  it("does not throw for any allowed transition", () => {
    for (const from of PAYROLL_RUN_STATUSES) {
      for (const to of getAllowedPayrollRunStatusTransitions(from)) {
        expect(() => assertPayrollRunStatusTransition(from, to)).not.toThrow();
      }
    }
  });

  it("gives terminal statuses no outgoing transitions", () => {
    for (const status of PAYROLL_RUN_STATUSES) {
      const hasTransitions = getAllowedPayrollRunStatusTransitions(status).length > 0;
      expect(hasTransitions).toBe(!isTerminalPayrollRunStatus(status));
    }
  });

  it("has exactly one transition-table entry per status", () => {
    expect(Object.keys(PAYROLL_RUN_STATUS_TRANSITIONS).sort()).toEqual(
      [...PAYROLL_RUN_STATUSES].sort()
    );
  });

  describe("validatePayrollRunStatusTransition", () => {
    it("returns normalized statuses for an allowed transition", () => {
      expect(validatePayrollRunStatusTransition(" DRAFT ", "Scheduled")).toEqual({
        ok: true,
        from: "draft",
        to: "scheduled",
      });
    });

    it("returns INVALID_TRANSITION instead of throwing", () => {
      const result = validatePayrollRunStatusTransition("draft", "executed");

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe("INVALID_TRANSITION");
        expect(result.from).toBe("draft");
        expect(result.to).toBe("executed");
      }
    });

    it("handles missing and unknown statuses without echoing raw input", () => {
      const secret = "employee-salary-secret";
      const missing = validatePayrollRunStatusTransition("draft", " ");
      const unknown = validatePayrollRunStatusTransition(secret, "scheduled");

      expect(missing.ok).toBe(false);
      if (!missing.ok) {
        expect(missing.code).toBe("MISSING_STATUS");
      }
      expect(unknown.ok).toBe(false);
      if (!unknown.ok) {
        expect(unknown.code).toBe("UNKNOWN_STATUS");
        expect(unknown.message).not.toContain(secret);
        expect(JSON.stringify(unknown)).not.toContain(secret);
      }
    });
  });

  describe("payroll run status history", () => {
    it("accepts a complete lifecycle from draft to a terminal status", () => {
      expect(validatePayrollRunStatusHistory(["draft", "scheduled", "executed"])).toEqual({
        ok: true,
        status: "executed",
        transitions: 2,
      });
      expect(validatePayrollRunStatusHistory(["draft", "cancelled"])).toEqual({
        ok: true,
        status: "cancelled",
        transitions: 1,
      });
      expect(assertPayrollRunStatusHistory(["draft", "scheduled", "failed"])).toBe("failed");
    });

    it("accepts a single draft status with zero transitions", () => {
      expect(validatePayrollRunStatusHistory(["draft"])).toEqual({
        ok: true,
        status: "draft",
        transitions: 0,
      });
    });

    it("rejects empty or non-array histories", () => {
      for (const input of [[], undefined, null, "draft"]) {
        const result = validatePayrollRunStatusHistory(input);
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.code).toBe("EMPTY_HISTORY");
        }
      }
    });

    it("rejects histories that do not start in draft or jump over scheduled", () => {
      const notDraft = validatePayrollRunStatusHistory(["scheduled", "executed"]);
      const skip = validatePayrollRunStatusHistory(["draft", "executed"]);

      expect(notDraft.ok).toBe(false);
      if (!notDraft.ok) {
        expect(notDraft.code).toBe("INVALID_INITIAL_STATUS");
        expect(notDraft.index).toBe(0);
      }
      expect(skip.ok).toBe(false);
      if (!skip.ok) {
        expect(skip.code).toBe("INVALID_TRANSITION");
        expect(skip.index).toBe(1);
      }
    });

    it("rejects any transition after a terminal status", () => {
      const result = validatePayrollRunStatusHistory(["draft", "scheduled", "executed", "cancelled"]);

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe("INVALID_TRANSITION");
        expect(result.from).toBe("executed");
        expect(result.to).toBe("cancelled");
      }
    });

    it("reports the index of a missing or unknown entry without echoing it", () => {
      const secret = "proof-private-witness";
      const missing = validatePayrollRunStatusHistory(["draft", "", "executed"]);
      const unknown = validatePayrollRunStatusHistory(["draft", secret]);

      expect(missing.ok).toBe(false);
      if (!missing.ok) {
        expect(missing.code).toBe("MISSING_STATUS");
        expect(missing.index).toBe(1);
      }
      expect(unknown.ok).toBe(false);
      if (!unknown.ok) {
        expect(unknown.code).toBe("UNKNOWN_STATUS");
        expect(unknown.index).toBe(1);
        expect(unknown.message).not.toContain(secret);
        expect(JSON.stringify(unknown)).not.toContain(secret);
      }
    });

    it("throws a typed error from the assert helper for an invalid history", () => {
      const error = captureError(() =>
        assertPayrollRunStatusHistory(["draft", "scheduled", "scheduled"])
      );

      expect(error).toBeInstanceOf(PayrollRunStatusTransitionError);
      expect(error.code).toBe("INVALID_TRANSITION");
      expect(error.from).toBe("scheduled");
      expect(error.to).toBe("scheduled");
    });
  });
});
