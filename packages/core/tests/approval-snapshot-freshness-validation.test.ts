import {
  ApprovalSnapshotFreshnessError,
  ApprovalSnapshotFreshnessErrorCode,
  assertApprovalSnapshotFresh,
  evaluateApprovalSnapshotFreshness,
} from "../src/draft/approvalSnapshotFreshness";
import {
  assertValidApprovalSnapshotFreshness,
  isApprovalSnapshotFreshnessValid,
  validateApprovalSnapshotFreshness,
} from "../src/draft/approvalSnapshotFreshnessValidation";
import {
  createApprovalSnapshot,
  type DraftApprovalSnapshot,
} from "../src/draft/draftApprovalSnapshot";
import type { PayrollDraft } from "../src/draft/types";

const NOW = Date.parse("2026-09-15T12:00:00.000Z");
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const STALE_AFTER_MS = 60 * 60 * 1000;

function draft(): PayrollDraft {
  return {
    version: 1,
    createdAt: "2026-09-01T00:00:00.000Z",
    updatedAt: "2026-09-01T00:00:00.000Z",
    label: "Sensitive Payroll Label",
    entries: [
      {
        recipientId: "GRECIPIENT0000000000000000000000000000000000000000000000",
        amount: "123456789",
        asset: "native",
        note: "private salary note",
      },
    ],
  };
}

function snapshotAt(approvedAt: number): DraftApprovalSnapshot {
  return createApprovalSnapshot(draft(), "GAPPROVER0000000000000000000000000000000000000000000000000", {
    now: approvedAt,
  });
}

function snapshotWithMetadata(metadata: unknown): Pick<DraftApprovalSnapshot, "metadata"> {
  return { metadata } as unknown as Pick<DraftApprovalSnapshot, "metadata">;
}

function codes(issues: readonly { code: string }[]): string[] {
  return issues.map((issue) => issue.code);
}

const BASE_OPTIONS = { now: NOW, maxAgeMs: MAX_AGE_MS, staleAfterMs: STALE_AFTER_MS };

describe("Approval snapshot freshness validation (#1181)", () => {
  describe("valid snapshots", () => {
    it("accepts a fresh snapshot and includes the freshness evaluation", () => {
      const result = validateApprovalSnapshotFreshness(snapshotAt(NOW), BASE_OPTIONS);

      expect(result.isValid).toBe(true);
      expect(result.errorCount).toBe(0);
      expect(result.warningCount).toBe(0);
      expect(result.issues).toEqual([]);
      expect(result.errors).toEqual([]);
      expect(result.warnings).toEqual([]);
      expect(result.summary).toBe("Approval snapshot freshness is valid.");
      expect(result.validatedAt).toBe(NOW);
      expect(result.freshness?.status).toBe("fresh");
    });

    it("accepts a future approvedAt within the clock skew", () => {
      const result = validateApprovalSnapshotFreshness(snapshotAt(NOW + 60_000), BASE_OPTIONS);
      expect(result.isValid).toBe(true);
      expect(result.freshness?.status).toBe("fresh");
    });

    it("accepts a snapshot at exactly the stale threshold", () => {
      const result = validateApprovalSnapshotFreshness(
        snapshotAt(NOW - STALE_AFTER_MS),
        BASE_OPTIONS
      );
      expect(result.isValid).toBe(true);
      expect(result.freshness?.status).toBe("fresh");
    });

    it("reports a snapshot at exactly the maximum age as stale, not expired", () => {
      const result = validateApprovalSnapshotFreshness(
        snapshotAt(NOW - MAX_AGE_MS),
        BASE_OPTIONS
      );
      expect(result.isValid).toBe(true);
      expect(result.warningCount).toBe(1);
      expect(result.freshness?.status).toBe("stale");
    });
  });

  describe("stale and expired snapshots", () => {
    it("reports a stale snapshot as a non-blocking warning", () => {
      const result = validateApprovalSnapshotFreshness(
        snapshotAt(NOW - STALE_AFTER_MS - 1),
        BASE_OPTIONS
      );

      expect(result.isValid).toBe(true);
      expect(result.errorCount).toBe(0);
      expect(result.warningCount).toBe(1);
      expect(codes(result.issues)).toEqual([ApprovalSnapshotFreshnessErrorCode.STALE]);
      expect(result.issues[0]).toEqual(
        expect.objectContaining({
          field: "metadata.approvedAt",
          severity: "warning",
          critical: false,
        })
      );
      expect(result.summary).toBe("Approval snapshot freshness is valid with 1 warning(s).");
      expect(result.freshness?.status).toBe("stale");
    });

    it("treats warnings as errors in strict mode", () => {
      const result = validateApprovalSnapshotFreshness(
        snapshotAt(NOW - STALE_AFTER_MS - 1),
        { ...BASE_OPTIONS, strict: true }
      );

      expect(result.isValid).toBe(false);
      expect(result.errorCount).toBe(1);
      expect(result.warningCount).toBe(0);
      expect(result.issues[0]).toEqual(
        expect.objectContaining({
          code: ApprovalSnapshotFreshnessErrorCode.STALE,
          severity: "error",
          critical: true,
        })
      );
    });

    it("reports an expired snapshot as an error", () => {
      const result = validateApprovalSnapshotFreshness(
        snapshotAt(NOW - MAX_AGE_MS - 1),
        BASE_OPTIONS
      );

      expect(result.isValid).toBe(false);
      expect(result.errorCount).toBe(1);
      expect(codes(result.issues)).toEqual([ApprovalSnapshotFreshnessErrorCode.EXPIRED]);
      expect(result.freshness?.status).toBe("expired");
      expect(result.summary).toBe("Approval snapshot freshness validation failed: 1 error(s) found.");
    });
  });

  describe("snapshot metadata issues", () => {
    it("reports missing or malformed snapshots", () => {
      for (const value of [null, undefined, {} as unknown, { metadata: null } as unknown]) {
        const result = validateApprovalSnapshotFreshness(
          value as Pick<DraftApprovalSnapshot, "metadata"> | null | undefined,
          BASE_OPTIONS
        );
        expect(result.isValid).toBe(false);
        expect(codes(result.issues)).toContain(ApprovalSnapshotFreshnessErrorCode.INVALID_SNAPSHOT);
        expect(result.freshness).toBeUndefined();
      }
    });

    it("reports a missing approvedAt separately from an invalid one", () => {
      const missing = validateApprovalSnapshotFreshness(
        snapshotWithMetadata({ checksum: "abc" }),
        BASE_OPTIONS
      );
      expect(codes(missing.issues)).toContain(
        ApprovalSnapshotFreshnessErrorCode.APPROVED_AT_MISSING
      );

      const invalidValues = [Number.NaN, Number.POSITIVE_INFINITY, -1, 1.5, "2026-09-15"];
      for (const approvedAt of invalidValues) {
        const result = validateApprovalSnapshotFreshness(
          snapshotWithMetadata({ approvedAt, checksum: "abc" }),
          BASE_OPTIONS
        );
        expect(result.isValid).toBe(false);
        expect(codes(result.issues)).toContain(
          ApprovalSnapshotFreshnessErrorCode.INVALID_TIMESTAMP
        );
        expect(result.freshness).toBeUndefined();
      }
    });

    it("reports a future approvedAt beyond the clock skew", () => {
      const result = validateApprovalSnapshotFreshness(
        snapshotAt(NOW + 60_001),
        BASE_OPTIONS
      );
      expect(result.isValid).toBe(false);
      expect(codes(result.issues)).toContain(
        ApprovalSnapshotFreshnessErrorCode.TIMESTAMP_IN_FUTURE
      );
      expect(result.freshness).toBeUndefined();
    });

    it("reports missing or invalid checksums", () => {
      const missing = validateApprovalSnapshotFreshness(
        snapshotWithMetadata({ approvedAt: NOW }),
        BASE_OPTIONS
      );
      expect(codes(missing.issues)).toContain(
        ApprovalSnapshotFreshnessErrorCode.CHECKSUM_MISSING
      );
      expect(missing.isValid).toBe(false);

      for (const checksum of ["", "   ", 123, {}, null]) {
        const result = validateApprovalSnapshotFreshness(
          snapshotWithMetadata({ approvedAt: NOW, checksum }),
          BASE_OPTIONS
        );
        expect(result.isValid).toBe(false);
        expect(codes(result.issues)).toContain(
          checksum === null
            ? ApprovalSnapshotFreshnessErrorCode.CHECKSUM_MISSING
            : ApprovalSnapshotFreshnessErrorCode.CHECKSUM_INVALID
        );
      }
    });
  });

  describe("option issues", () => {
    it("accumulates every invalid option in one result", () => {
      const result = validateApprovalSnapshotFreshness(snapshotAt(NOW), {
        now: Number.NaN,
        maxAgeMs: 0,
        staleAfterMs: -1,
        clockSkewMs: -1,
      });

      expect(result.isValid).toBe(false);
      expect(result.errorCount).toBe(4);
      expect(codes(result.issues)).toEqual(
        expect.arrayContaining([
          ApprovalSnapshotFreshnessErrorCode.NOW_INVALID,
          ApprovalSnapshotFreshnessErrorCode.MAX_AGE_INVALID,
          ApprovalSnapshotFreshnessErrorCode.STALE_AFTER_INVALID,
          ApprovalSnapshotFreshnessErrorCode.CLOCK_SKEW_INVALID,
        ])
      );
      expect(result.freshness).toBeUndefined();
    });

    it("reports staleAfterMs greater than maxAgeMs", () => {
      const result = validateApprovalSnapshotFreshness(snapshotAt(NOW), {
        now: NOW,
        maxAgeMs: 10_000,
        staleAfterMs: 10_001,
      });

      expect(result.isValid).toBe(false);
      expect(codes(result.issues)).toEqual([
        ApprovalSnapshotFreshnessErrorCode.STALE_AFTER_EXCEEDS_MAX_AGE,
      ]);
      expect(result.freshness).toBeUndefined();
    });

    it("uses defaults when options are omitted", () => {
      const result = validateApprovalSnapshotFreshness(snapshotAt(Date.now()));
      expect(result.isValid).toBe(true);
      expect(result.freshness?.maxAgeMs).toBe(MAX_AGE_MS);
      expect(result.freshness?.staleAfterMs).toBe(STALE_AFTER_MS);
    });
  });

  describe("assertions and helpers", () => {
    it("isApprovalSnapshotFreshnessValid mirrors isValid", () => {
      expect(isApprovalSnapshotFreshnessValid(snapshotAt(NOW), BASE_OPTIONS)).toBe(true);
      expect(
        isApprovalSnapshotFreshnessValid(snapshotAt(NOW - MAX_AGE_MS - 1), BASE_OPTIONS)
      ).toBe(false);
    });

    it("assertValidApprovalSnapshotFreshness returns the result when valid", () => {
      const result = assertValidApprovalSnapshotFreshness(snapshotAt(NOW), BASE_OPTIONS);
      expect(result.isValid).toBe(true);
      expect(result.freshness?.status).toBe("fresh");
    });

    it("assertValidApprovalSnapshotFreshness throws a typed error with all issues", () => {
      try {
        assertValidApprovalSnapshotFreshness(snapshotWithMetadata({ approvedAt: -1 }), {
          now: Number.NaN,
          maxAgeMs: 0,
        });
        throw new Error("Expected assertValidApprovalSnapshotFreshness to fail");
      } catch (error) {
        expect(error).toBeInstanceOf(ApprovalSnapshotFreshnessError);
        const typed = error as ApprovalSnapshotFreshnessError;
        expect(codes(typed.issues ?? [])).toContain(ApprovalSnapshotFreshnessErrorCode.NOW_INVALID);
        expect(typed.issues?.length).toBeGreaterThanOrEqual(3);
        expect(typed.context.issueCount).toBe(typed.issues?.length);
      }
    });

    it("assertValidApprovalSnapshotFreshness throws for stale snapshots in strict mode", () => {
      expect(() =>
        assertValidApprovalSnapshotFreshness(snapshotAt(NOW - STALE_AFTER_MS - 1), {
          ...BASE_OPTIONS,
          strict: true,
        })
      ).toThrow(ApprovalSnapshotFreshnessError);
    });

    it("keeps sensitive draft values out of validation results and errors", () => {
      const result = validateApprovalSnapshotFreshness(
        snapshotAt(NOW - MAX_AGE_MS - 1),
        BASE_OPTIONS
      );
      const serialized = JSON.stringify(result);
      expect(serialized).not.toContain("GRECIPIENT");
      expect(serialized).not.toContain("123456789");
      expect(serialized).not.toContain("Sensitive Payroll Label");
      expect(serialized).not.toContain("private salary note");

      try {
        assertApprovalSnapshotFresh(snapshotAt(NOW - MAX_AGE_MS - 1), BASE_OPTIONS);
      } catch (error) {
        const message = (error as Error).message;
        expect(message).not.toContain("GRECIPIENT");
        expect(message).not.toContain("123456789");
      }
    });

    it("agrees with evaluateApprovalSnapshotFreshness on status", () => {
      for (const offset of [0, STALE_AFTER_MS + 1, MAX_AGE_MS + 1]) {
        const snapshot = snapshotAt(NOW - offset);
        const evaluated = evaluateApprovalSnapshotFreshness(snapshot, BASE_OPTIONS);
        const validated = validateApprovalSnapshotFreshness(snapshot, BASE_OPTIONS);
        expect(validated.freshness?.status).toBe(evaluated.status);
      }
    });
  });
});
