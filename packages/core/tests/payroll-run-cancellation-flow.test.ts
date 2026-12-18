/**
 * Payroll run cancellation flow tests (#1176, #1177, #1178, #1179)
 *
 * Covers: cancellable statuses, request evaluation success/failure/boundary
 * cases, validation accumulation and strict mode, privacy (notes and payroll
 * data never appear in errors or summaries), and documentation-linked error
 * codes.
 */

import {
  CANCELLABLE_PAYROLL_RUN_STATUSES,
  PAYROLL_RUN_CANCELLATION_ERROR_MESSAGES,
  PayrollRunCancellationError,
  PayrollRunCancellationErrorCode,
  assertPayrollRunCancellable,
  evaluatePayrollRunCancellation,
  formatPayrollRunCancellationSummary,
  isCancellablePayrollRunStatus,
  isPayrollRunCancellable,
  type PayrollRunCancellationRequest,
} from "../src/payroll/cancellationFlow";
import {
  assertValidPayrollRunCancellation,
  isPayrollRunCancellationValid,
  validatePayrollRunCancellation,
} from "../src/payroll/cancellationFlowValidation";
import { PayrollRunStatus } from "../src/payroll/runStatus";
import { ZkPayrollError } from "../src/core/errors";

const NOW = Date.parse("2026-09-15T12:00:00.000Z");

function request(overrides: Partial<PayrollRunCancellationRequest> = {}): PayrollRunCancellationRequest {
  return {
    runId: "run-123",
    reason: "schedule_error",
    currentStatus: "scheduled",
    requestedAt: NOW,
    ...overrides,
  };
}

describe("payroll run cancellation flow (#1176)", () => {
  describe("cancellable statuses", () => {
    it("allows draft and scheduled only", () => {
      expect(CANCELLABLE_PAYROLL_RUN_STATUSES).toEqual([
        PayrollRunStatus.DRAFT,
        PayrollRunStatus.SCHEDULED,
      ]);
      expect(isCancellablePayrollRunStatus("draft")).toBe(true);
      expect(isCancellablePayrollRunStatus("scheduled")).toBe(true);
      expect(isCancellablePayrollRunStatus("executed")).toBe(false);
      expect(isCancellablePayrollRunStatus("cancelled")).toBe(false);
      expect(isCancellablePayrollRunStatus("failed")).toBe(false);
      expect(isCancellablePayrollRunStatus("")).toBe(false);
      expect(isCancellablePayrollRunStatus(undefined)).toBe(false);
      expect(isCancellablePayrollRunStatus("nope")).toBe(false);
    });

    it("normalizes status case and whitespace", () => {
      expect(isCancellablePayrollRunStatus("  Draft  ")).toBe(true);
    });
  });

  describe("evaluatePayrollRunCancellation", () => {
    it("accepts a scheduled run and targets cancelled", () => {
      const evaluation = evaluatePayrollRunCancellation(request(), NOW);
      expect(evaluation.ok).toBe(true);
      expect(evaluation.isCancellable).toBe(true);
      expect(evaluation.code).toBe("PAYROLL_RUN_CANCELLATION_OK");
      expect(evaluation.fromStatus).toBe("scheduled");
      expect(evaluation.toStatus).toBe("cancelled");
      expect(evaluation.reason).toBe("schedule_error");
      expect(evaluation.runId).toBe("run-123");
      expect(evaluation.requestedAt).toBe(NOW);
    });

    it("accepts a draft run", () => {
      const evaluation = evaluatePayrollRunCancellation(
        request({ currentStatus: "draft" }),
        NOW
      );
      expect(evaluation.ok).toBe(true);
      expect(evaluation.fromStatus).toBe("draft");
    });

    it("rejects a missing request", () => {
      const evaluation = evaluatePayrollRunCancellation(null, NOW);
      expect(evaluation.ok).toBe(false);
      expect(evaluation.code).toBe(PayrollRunCancellationErrorCode.MISSING_RUN_ID);
    });

    it("rejects a missing runId", () => {
      const evaluation = evaluatePayrollRunCancellation(
        request({ runId: "" }),
        NOW
      );
      expect(evaluation.ok).toBe(false);
      expect(evaluation.code).toBe(PayrollRunCancellationErrorCode.MISSING_RUN_ID);
    });

    it("rejects a non-string runId", () => {
      const evaluation = evaluatePayrollRunCancellation(
        request({ runId: 42 as unknown as string }),
        NOW
      );
      expect(evaluation.ok).toBe(false);
      expect(evaluation.code).toBe(PayrollRunCancellationErrorCode.INVALID_RUN_ID);
    });

    it("rejects a missing reason", () => {
      const evaluation = evaluatePayrollRunCancellation(
        request({ reason: "" }),
        NOW
      );
      expect(evaluation.ok).toBe(false);
      expect(evaluation.code).toBe(PayrollRunCancellationErrorCode.MISSING_REASON);
    });

    it("rejects an unknown reason without echoing it", () => {
      const evaluation = evaluatePayrollRunCancellation(
        request({ reason: "not_a_real_reason" }),
        NOW
      );
      expect(evaluation.ok).toBe(false);
      expect(evaluation.code).toBe(PayrollRunCancellationErrorCode.UNKNOWN_REASON);
      expect(evaluation.message).not.toContain("not_a_real_reason");
    });

    it("rejects a missing currentStatus", () => {
      const evaluation = evaluatePayrollRunCancellation(
        request({ currentStatus: "" }),
        NOW
      );
      expect(evaluation.ok).toBe(false);
      expect(evaluation.code).toBe(PayrollRunCancellationErrorCode.MISSING_STATUS);
    });

    it("rejects an unknown currentStatus without echoing it", () => {
      const evaluation = evaluatePayrollRunCancellation(
        request({ currentStatus: "pending_payroll_secret" }),
        NOW
      );
      expect(evaluation.ok).toBe(false);
      expect(evaluation.code).toBe(PayrollRunCancellationErrorCode.UNKNOWN_STATUS);
      expect(evaluation.message).not.toContain("pending_payroll_secret");
    });

    it("rejects an already cancelled run", () => {
      const evaluation = evaluatePayrollRunCancellation(
        request({ currentStatus: "cancelled" }),
        NOW
      );
      expect(evaluation.ok).toBe(false);
      expect(evaluation.code).toBe(PayrollRunCancellationErrorCode.ALREADY_CANCELLED);
    });

    it("rejects an executed run as not cancellable", () => {
      const evaluation = evaluatePayrollRunCancellation(
        request({ currentStatus: "executed" }),
        NOW
      );
      expect(evaluation.ok).toBe(false);
      expect(evaluation.code).toBe(PayrollRunCancellationErrorCode.NOT_CANCELLABLE);
    });

    it("rejects a failed run as not cancellable", () => {
      const evaluation = evaluatePayrollRunCancellation(
        request({ currentStatus: "failed" }),
        NOW
      );
      expect(evaluation.ok).toBe(false);
      expect(evaluation.code).toBe(PayrollRunCancellationErrorCode.NOT_CANCELLABLE);
    });

    it("rejects a negative requestedAt", () => {
      const evaluation = evaluatePayrollRunCancellation(
        request({ requestedAt: -1 }),
        NOW
      );
      expect(evaluation.ok).toBe(false);
      expect(evaluation.code).toBe(PayrollRunCancellationErrorCode.REQUESTED_AT_INVALID);
    });

    it("rejects a non-integer requestedAt", () => {
      const evaluation = evaluatePayrollRunCancellation(
        request({ requestedAt: 1.5 }),
        NOW
      );
      expect(evaluation.ok).toBe(false);
      expect(evaluation.code).toBe(PayrollRunCancellationErrorCode.REQUESTED_AT_INVALID);
    });

    it("defaults requestedAt to the reference time", () => {
      const evaluation = evaluatePayrollRunCancellation(
        request({ requestedAt: undefined }),
        NOW
      );
      expect(evaluation.ok).toBe(true);
      expect(evaluation.requestedAt).toBe(NOW);
    });
  });

  describe("assertPayrollRunCancellable and isPayrollRunCancellable", () => {
    it("returns a plan on success", () => {
      const plan = assertPayrollRunCancellable(request(), NOW);
      expect(plan.runId).toBe("run-123");
      expect(plan.reason).toBe("schedule_error");
      expect(plan.reasonLabel).toBe("Schedule error");
      expect(plan.fromStatus).toBe("scheduled");
      expect(plan.toStatus).toBe("cancelled");
      expect(plan.requestedAt).toBe(NOW);
    });

    it("throws PayrollRunCancellationError on failure", () => {
      expect(() =>
        assertPayrollRunCancellable(request({ currentStatus: "executed" }), NOW)
      ).toThrow(PayrollRunCancellationError);
      try {
        assertPayrollRunCancellable(request({ currentStatus: "executed" }), NOW);
      } catch (error) {
        expect(error).toBeInstanceOf(ZkPayrollError);
        expect((error as PayrollRunCancellationError).code).toBe(
          PayrollRunCancellationErrorCode.NOT_CANCELLABLE
        );
      }
    });

    it("isPayrollRunCancellable mirrors evaluation without throwing", () => {
      expect(isPayrollRunCancellable(request(), NOW)).toBe(true);
      expect(isPayrollRunCancellable(request({ currentStatus: "failed" }), NOW)).toBe(false);
      expect(isPayrollRunCancellable(null, NOW)).toBe(false);
    });
  });

  describe("privacy", () => {
    it("never echoes the free-text note into messages or summaries", () => {
      const secretNote = "salary of Alice is 99999 and SSN 123-45-6789";
      const evaluation = evaluatePayrollRunCancellation(
        request({ currentStatus: "executed", note: secretNote }),
        NOW
      );
      expect(evaluation.message).not.toContain(secretNote);
      expect(evaluation.message).not.toContain("Alice");
      expect(evaluation.message).not.toContain("99999");

      const summary = formatPayrollRunCancellationSummary(evaluation);
      expect(summary).not.toContain(secretNote);
      expect(summary).not.toContain("Alice");
      expect(summary).not.toContain("run-123");
    });

    it("keeps note out of thrown errors", () => {
      const secretNote = "private employee compensation detail";
      try {
        assertPayrollRunCancellable(
          request({ currentStatus: "cancelled", note: secretNote }),
          NOW
        );
        throw new Error("expected throw");
      } catch (error) {
        const err = error as PayrollRunCancellationError;
        expect(err.message).not.toContain(secretNote);
        expect(JSON.stringify(err.context ?? {})).not.toContain(secretNote);
      }
    });

    it("documents privacy-safe error messages for every code", () => {
      for (const code of Object.values(PayrollRunCancellationErrorCode)) {
        const message = PAYROLL_RUN_CANCELLATION_ERROR_MESSAGES[code];
        expect(message.length).toBeGreaterThan(0);
        expect(message).not.toMatch(/salary|employee id|recipient|proof|note:/i);
      }
    });
  });

  describe("formatPayrollRunCancellationSummary", () => {
    it("summarizes success with status and reason only", () => {
      const summary = formatPayrollRunCancellationSummary(
        evaluatePayrollRunCancellation(request(), NOW)
      );
      expect(summary).toContain("scheduled");
      expect(summary).toContain("schedule_error");
      expect(summary).not.toContain("run-123");
    });

    it("summarizes failure with the stable code only", () => {
      const summary = formatPayrollRunCancellationSummary(
        evaluatePayrollRunCancellation(request({ currentStatus: "failed" }), NOW)
      );
      expect(summary).toContain(PayrollRunCancellationErrorCode.NOT_CANCELLABLE);
    });
  });
});

describe("payroll run cancellation validation (#1177)", () => {
  describe("valid requests", () => {
    it("accepts a scheduled run with a supported reason", () => {
      const result = validatePayrollRunCancellation(request(), { now: NOW });
      expect(result.isValid).toBe(true);
      expect(result.errorCount).toBe(0);
      expect(result.warningCount).toBe(0);
      expect(result.evaluation?.ok).toBe(true);
      expect(result.validatedAt).toBe(NOW);
    });

    it("accepts 'other' with a note without warnings", () => {
      const result = validatePayrollRunCancellation(
        request({ reason: "other", note: "see internal ticket" }),
        { now: NOW }
      );
      expect(result.isValid).toBe(true);
      expect(result.warningCount).toBe(0);
    });

    it("accepts an omitted requestedAt", () => {
      const result = validatePayrollRunCancellation(
        request({ requestedAt: undefined }),
        { now: NOW }
      );
      expect(result.isValid).toBe(true);
    });
  });

  describe("accumulated issues", () => {
    it("reports every missing field at once", () => {
      const result = validatePayrollRunCancellation({} as PayrollRunCancellationRequest, {
        now: NOW,
      });
      expect(result.isValid).toBe(false);
      const codes = result.issues.map((issue) => issue.code);
      expect(codes).toContain(PayrollRunCancellationErrorCode.MISSING_RUN_ID);
      expect(codes).toContain(PayrollRunCancellationErrorCode.MISSING_REASON);
      expect(codes).toContain(PayrollRunCancellationErrorCode.MISSING_STATUS);
      expect(result.errorCount).toBeGreaterThanOrEqual(3);
    });

    it("reports a missing request as multiple field errors", () => {
      const result = validatePayrollRunCancellation(null, { now: NOW });
      expect(result.isValid).toBe(false);
      expect(result.errorCount).toBeGreaterThanOrEqual(3);
    });

    it("flags a non-cancellable status", () => {
      const result = validatePayrollRunCancellation(
        request({ currentStatus: "executed" }),
        { now: NOW }
      );
      expect(result.isValid).toBe(false);
      expect(result.issues.map((i) => i.code)).toContain(
        PayrollRunCancellationErrorCode.NOT_CANCELLABLE
      );
    });

    it("flags an already cancelled status", () => {
      const result = validatePayrollRunCancellation(
        request({ currentStatus: "cancelled" }),
        { now: NOW }
      );
      expect(result.isValid).toBe(false);
      expect(result.issues.map((i) => i.code)).toContain(
        PayrollRunCancellationErrorCode.ALREADY_CANCELLED
      );
    });

    it("flags an invalid requestedAt", () => {
      const result = validatePayrollRunCancellation(
        request({ requestedAt: -5 }),
        { now: NOW }
      );
      expect(result.isValid).toBe(false);
      expect(result.issues.map((i) => i.code)).toContain(
        PayrollRunCancellationErrorCode.REQUESTED_AT_INVALID
      );
    });

    it("flags an unknown reason without echoing it", () => {
      const result = validatePayrollRunCancellation(
        request({ reason: "leak_this_secret_reason" }),
        { now: NOW }
      );
      expect(result.isValid).toBe(false);
      expect(result.errors.join(" ")).not.toContain("leak_this_secret_reason");
    });
  });

  describe("other-reason note warning", () => {
    it("warns when reason is other and note is empty", () => {
      const result = validatePayrollRunCancellation(
        request({ reason: "other", note: "   " }),
        { now: NOW }
      );
      expect(result.isValid).toBe(true);
      expect(result.warningCount).toBe(1);
      expect(result.issues[0].severity).toBe("warning");
      expect(result.issues[0].code).toBe("PAYROLL_RUN_CANCELLATION_NOTE_RECOMMENDED");
    });

    it("promotes the warning to an error under strict mode", () => {
      const result = validatePayrollRunCancellation(
        request({ reason: "other" }),
        { now: NOW, strict: true }
      );
      expect(result.isValid).toBe(false);
      expect(result.errorCount).toBe(1);
      expect(result.warningCount).toBe(0);
    });
  });

  describe("assertValidPayrollRunCancellation and isPayrollRunCancellationValid", () => {
    it("returns the result when valid", () => {
      const result = assertValidPayrollRunCancellation(request(), { now: NOW });
      expect(result.isValid).toBe(true);
    });

    it("throws on invalid input", () => {
      expect(() =>
        assertValidPayrollRunCancellation(request({ reason: "bogus" }), { now: NOW })
      ).toThrow(PayrollRunCancellationError);
    });

    it("isPayrollRunCancellationValid mirrors validation", () => {
      expect(isPayrollRunCancellationValid(request(), { now: NOW })).toBe(true);
      expect(
        isPayrollRunCancellationValid(request({ currentStatus: "failed" }), { now: NOW })
      ).toBe(false);
    });
  });

  describe("privacy in validation", () => {
    it("never includes the note in issues, errors, or summary", () => {
      const secretNote = "employee bank account 000111222";
      const result = validatePayrollRunCancellation(
        request({ reason: "other", note: secretNote, currentStatus: "executed" }),
        { now: NOW }
      );
      const dump = JSON.stringify({
        issues: result.issues,
        errors: result.errors,
        warnings: result.warnings,
        summary: result.summary,
      });
      expect(dump).not.toContain(secretNote);
      expect(dump).not.toContain("000111222");
    });
  });
});

describe("payroll run cancellation docs (#1178)", () => {
  it("exposes every documented error code with a non-empty message", () => {
    const documented: string[] = [
      PayrollRunCancellationErrorCode.MISSING_RUN_ID,
      PayrollRunCancellationErrorCode.INVALID_RUN_ID,
      PayrollRunCancellationErrorCode.MISSING_REASON,
      PayrollRunCancellationErrorCode.UNKNOWN_REASON,
      PayrollRunCancellationErrorCode.MISSING_STATUS,
      PayrollRunCancellationErrorCode.UNKNOWN_STATUS,
      PayrollRunCancellationErrorCode.ALREADY_CANCELLED,
      PayrollRunCancellationErrorCode.NOT_CANCELLABLE,
      PayrollRunCancellationErrorCode.REQUESTED_AT_INVALID,
    ];
    for (const code of documented) {
      expect(PAYROLL_RUN_CANCELLATION_ERROR_MESSAGES[code as keyof typeof PAYROLL_RUN_CANCELLATION_ERROR_MESSAGES]).toBeTruthy();
    }
  });
});
