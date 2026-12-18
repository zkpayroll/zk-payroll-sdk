import {
  ApprovalSnapshotFreshnessError,
  ApprovalSnapshotFreshnessErrorCode,
  DEFAULT_APPROVAL_SNAPSHOT_CLOCK_SKEW_MS,
  DEFAULT_APPROVAL_SNAPSHOT_MAX_AGE_MS,
  DEFAULT_APPROVAL_SNAPSHOT_STALE_AFTER_MS,
  assertApprovalSnapshotFresh,
  evaluateApprovalSnapshotFreshness,
  formatApprovalSnapshotFreshnessSummary,
  getApprovalSnapshotFreshnessErrorMessage,
  isApprovalSnapshotFresh,
  isApprovalSnapshotFreshnessError,
} from "../src/draft/approvalSnapshotFreshness";
import {
  createApprovalSnapshot,
  type DraftApprovalSnapshot,
} from "../src/draft/draftApprovalSnapshot";
import type { PayrollDraft } from "../src/draft/types";
import { ZkPayrollError } from "../src/core/errors";

const NOW = Date.parse("2026-09-15T12:00:00.000Z");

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

describe("Approval snapshot freshness checks (#1180)", () => {
  describe("default thresholds", () => {
    it("exposes documented defaults", () => {
      expect(DEFAULT_APPROVAL_SNAPSHOT_MAX_AGE_MS).toBe(24 * 60 * 60 * 1000);
      expect(DEFAULT_APPROVAL_SNAPSHOT_STALE_AFTER_MS).toBe(60 * 60 * 1000);
      expect(DEFAULT_APPROVAL_SNAPSHOT_CLOCK_SKEW_MS).toBe(60_000);
    });

    it("classifies a snapshot approved at the reference time as fresh", () => {
      const freshness = evaluateApprovalSnapshotFreshness(snapshotAt(NOW), { now: NOW });

      expect(freshness.status).toBe("fresh");
      expect(freshness.code).toBe(ApprovalSnapshotFreshnessErrorCode.FRESH);
      expect(freshness.isFresh).toBe(true);
      expect(freshness.isStale).toBe(false);
      expect(freshness.isExpired).toBe(false);
      expect(freshness.ageMs).toBe(0);
      expect(freshness.remainingMs).toBe(DEFAULT_APPROVAL_SNAPSHOT_MAX_AGE_MS);
      expect(freshness.approvedAtMs).toBe(NOW);
      expect(freshness.maxAgeMs).toBe(DEFAULT_APPROVAL_SNAPSHOT_MAX_AGE_MS);
      expect(freshness.staleAfterMs).toBe(DEFAULT_APPROVAL_SNAPSHOT_STALE_AFTER_MS);
      expect(freshness.clockSkewMs).toBe(DEFAULT_APPROVAL_SNAPSHOT_CLOCK_SKEW_MS);
    });

    it("treats a snapshot exactly at the stale threshold as fresh", () => {
      const freshness = evaluateApprovalSnapshotFreshness(
        snapshotAt(NOW - DEFAULT_APPROVAL_SNAPSHOT_STALE_AFTER_MS),
        { now: NOW }
      );

      expect(freshness.status).toBe("fresh");
    });

    it("treats a snapshot one millisecond past the stale threshold as stale", () => {
      const freshness = evaluateApprovalSnapshotFreshness(
        snapshotAt(NOW - DEFAULT_APPROVAL_SNAPSHOT_STALE_AFTER_MS - 1),
        { now: NOW }
      );

      expect(freshness.status).toBe("stale");
      expect(freshness.code).toBe(ApprovalSnapshotFreshnessErrorCode.STALE);
      expect(freshness.isStale).toBe(true);
      expect(freshness.isFresh).toBe(false);
      expect(freshness.isExpired).toBe(false);
    });

    it("treats a snapshot exactly at the maximum age as stale", () => {
      const freshness = evaluateApprovalSnapshotFreshness(
        snapshotAt(NOW - DEFAULT_APPROVAL_SNAPSHOT_MAX_AGE_MS),
        { now: NOW }
      );

      expect(freshness.status).toBe("stale");
      expect(freshness.remainingMs).toBe(0);
    });

    it("treats a snapshot one millisecond past the maximum age as expired", () => {
      const freshness = evaluateApprovalSnapshotFreshness(
        snapshotAt(NOW - DEFAULT_APPROVAL_SNAPSHOT_MAX_AGE_MS - 1),
        { now: NOW }
      );

      expect(freshness.status).toBe("expired");
      expect(freshness.code).toBe(ApprovalSnapshotFreshnessErrorCode.EXPIRED);
      expect(freshness.isExpired).toBe(true);
      expect(freshness.isFresh).toBe(false);
      expect(freshness.remainingMs).toBe(0);
    });
  });

  describe("custom thresholds", () => {
    it("applies custom stale and maximum-age thresholds", () => {
      const freshness = evaluateApprovalSnapshotFreshness(snapshotAt(NOW - 5_000), {
        now: NOW,
        maxAgeMs: 10_000,
        staleAfterMs: 2_000,
      });

      expect(freshness.status).toBe("stale");
      expect(freshness.maxAgeMs).toBe(10_000);
      expect(freshness.staleAfterMs).toBe(2_000);
    });

    it("caps the default stale threshold at a smaller custom maxAgeMs", () => {
      const freshness = evaluateApprovalSnapshotFreshness(snapshotAt(NOW - 1_000), {
        now: NOW,
        maxAgeMs: 5_000,
      });

      expect(freshness.status).toBe("fresh");
      expect(freshness.staleAfterMs).toBe(5_000);
    });

    it("allows a zero stale threshold", () => {
      const freshness = evaluateApprovalSnapshotFreshness(snapshotAt(NOW - 1), {
        now: NOW,
        maxAgeMs: 10_000,
        staleAfterMs: 0,
      });

      expect(freshness.status).toBe("stale");
    });
  });

  describe("clock skew and unknown states", () => {
    it("treats a future approvedAt within the clock skew as fresh at age 0", () => {
      const freshness = evaluateApprovalSnapshotFreshness(
        snapshotAt(NOW + DEFAULT_APPROVAL_SNAPSHOT_CLOCK_SKEW_MS),
        { now: NOW }
      );

      expect(freshness.status).toBe("fresh");
      expect(freshness.ageMs).toBe(0);
    });

    it("returns unknown when approvedAt is beyond the clock skew", () => {
      const freshness = evaluateApprovalSnapshotFreshness(
        snapshotAt(NOW + DEFAULT_APPROVAL_SNAPSHOT_CLOCK_SKEW_MS + 1),
        { now: NOW }
      );

      expect(freshness.status).toBe("unknown");
      expect(freshness.code).toBe(ApprovalSnapshotFreshnessErrorCode.TIMESTAMP_IN_FUTURE);
      expect(freshness.isFresh).toBe(false);
      expect(freshness.isStale).toBe(false);
      expect(freshness.isExpired).toBe(false);
      expect(freshness.ageMs).toBeNull();
      expect(freshness.remainingMs).toBeNull();
    });

    it("returns unknown for a missing snapshot", () => {
      for (const value of [null, undefined, {} as unknown]) {
        const freshness = evaluateApprovalSnapshotFreshness(
          value as Pick<DraftApprovalSnapshot, "metadata"> | null | undefined,
          { now: NOW }
        );
        expect(freshness.status).toBe("unknown");
        expect(freshness.code).toBe(ApprovalSnapshotFreshnessErrorCode.INVALID_SNAPSHOT);
      }
    });

    it("returns unknown for an unusable approvedAt", () => {
      const badValues = [undefined, null, Number.NaN, Number.POSITIVE_INFINITY, -1, 1.5, "2026-09-15"];

      for (const approvedAt of badValues) {
        const freshness = evaluateApprovalSnapshotFreshness(
          snapshotWithMetadata({ approvedAt, checksum: "abc" }),
          { now: NOW }
        );
        expect(freshness.status).toBe("unknown");
        expect(freshness.code).toBe(ApprovalSnapshotFreshnessErrorCode.INVALID_TIMESTAMP);
      }
    });
  });

  describe("boolean and assertion helpers", () => {
    it("isApprovalSnapshotFresh returns true only for fresh snapshots", () => {
      expect(isApprovalSnapshotFresh(snapshotAt(NOW), { now: NOW })).toBe(true);
      expect(
        isApprovalSnapshotFresh(
          snapshotAt(NOW - DEFAULT_APPROVAL_SNAPSHOT_STALE_AFTER_MS - 1),
          { now: NOW }
        )
      ).toBe(false);
      expect(
        isApprovalSnapshotFresh(
          snapshotAt(NOW - DEFAULT_APPROVAL_SNAPSHOT_MAX_AGE_MS - 1),
          { now: NOW }
        )
      ).toBe(false);
      expect(isApprovalSnapshotFresh(null, { now: NOW })).toBe(false);
    });

    it("assertApprovalSnapshotFresh returns the result for a fresh snapshot", () => {
      const freshness = assertApprovalSnapshotFresh(snapshotAt(NOW), { now: NOW });
      expect(freshness.status).toBe("fresh");
    });

    it("assertApprovalSnapshotFresh throws a typed error for stale snapshots", () => {
      expect(() =>
        assertApprovalSnapshotFresh(
          snapshotAt(NOW - DEFAULT_APPROVAL_SNAPSHOT_STALE_AFTER_MS - 1),
          { now: NOW }
        )
      ).toThrow(
        expect.objectContaining({
          name: "ApprovalSnapshotFreshnessError",
          code: ApprovalSnapshotFreshnessErrorCode.STALE,
        })
      );
    });

    it("assertApprovalSnapshotFresh throws a typed error for expired snapshots", () => {
      try {
        assertApprovalSnapshotFresh(
          snapshotAt(NOW - DEFAULT_APPROVAL_SNAPSHOT_MAX_AGE_MS - 1),
          { now: NOW }
        );
        throw new Error("Expected assertApprovalSnapshotFresh to fail");
      } catch (error) {
        expect(error).toBeInstanceOf(ApprovalSnapshotFreshnessError);
        expect(error).toBeInstanceOf(ZkPayrollError);
        const typed = error as ApprovalSnapshotFreshnessError;
        expect(typed.code).toBe(ApprovalSnapshotFreshnessErrorCode.EXPIRED);
        expect(typed.issues).toEqual([
          expect.objectContaining({
            code: ApprovalSnapshotFreshnessErrorCode.EXPIRED,
            field: "metadata.approvedAt",
            severity: "error",
            critical: true,
          }),
        ]);
        expect(typed.context).toEqual(
          expect.objectContaining({
            status: "expired",
            maxAgeMs: DEFAULT_APPROVAL_SNAPSHOT_MAX_AGE_MS,
            field: "metadata.approvedAt",
          })
        );
      }
    });

    it("assertApprovalSnapshotFresh throws a typed error for unknown snapshots", () => {
      expect(() => assertApprovalSnapshotFresh(null, { now: NOW })).toThrow(
        expect.objectContaining({
          code: ApprovalSnapshotFreshnessErrorCode.INVALID_SNAPSHOT,
        })
      );
      expect(() =>
        assertApprovalSnapshotFresh(
          snapshotWithMetadata({ approvedAt: NOW, checksum: "abc" }),
          { now: NOW }
        )
      ).not.toThrow();
    });
  });

  describe("invalid options", () => {
    it("rejects non-finite or fractional now", () => {
      for (const now of [Number.NaN, Number.POSITIVE_INFINITY, -1, 1.5]) {
        expect(() =>
          evaluateApprovalSnapshotFreshness(snapshotAt(NOW), { now: now as number })
        ).toThrow(
          expect.objectContaining({
            code: ApprovalSnapshotFreshnessErrorCode.NOW_INVALID,
          })
        );
      }
    });

    it("rejects non-positive or fractional maxAgeMs", () => {
      for (const maxAgeMs of [0, -1, 1.5, Number.POSITIVE_INFINITY]) {
        expect(() => evaluateApprovalSnapshotFreshness(snapshotAt(NOW), { now: NOW, maxAgeMs })).toThrow(
          expect.objectContaining({
            code: ApprovalSnapshotFreshnessErrorCode.MAX_AGE_INVALID,
          })
        );
      }
    });

    it("rejects a staleAfterMs greater than maxAgeMs", () => {
      expect(() =>
        evaluateApprovalSnapshotFreshness(snapshotAt(NOW), {
          now: NOW,
          maxAgeMs: 10_000,
          staleAfterMs: 10_001,
        })
      ).toThrow(
        expect.objectContaining({
          code: ApprovalSnapshotFreshnessErrorCode.STALE_AFTER_EXCEEDS_MAX_AGE,
        })
      );
    });

    it("rejects negative or fractional clockSkewMs", () => {
      for (const clockSkewMs of [-1, 1.5, Number.NaN]) {
        expect(() =>
          evaluateApprovalSnapshotFreshness(snapshotAt(NOW), { now: NOW, clockSkewMs })
        ).toThrow(
          expect.objectContaining({
            code: ApprovalSnapshotFreshnessErrorCode.CLOCK_SKEW_INVALID,
          })
        );
      }
    });
  });

  describe("safe errors and privacy", () => {
    it("detects and maps freshness errors", () => {
      const error = new ApprovalSnapshotFreshnessError(
        "expired",
        ApprovalSnapshotFreshnessErrorCode.EXPIRED
      );
      expect(isApprovalSnapshotFreshnessError(error)).toBe(true);
      expect(
        isApprovalSnapshotFreshnessError({ code: ApprovalSnapshotFreshnessErrorCode.STALE })
      ).toBe(true);
      expect(isApprovalSnapshotFreshnessError({ code: "OTHER" })).toBe(false);
      expect(isApprovalSnapshotFreshnessError(null)).toBe(false);

      expect(getApprovalSnapshotFreshnessErrorMessage(error)).toContain("expired");
      expect(
        getApprovalSnapshotFreshnessErrorMessage({
          code: ApprovalSnapshotFreshnessErrorCode.STALE,
        })
      ).toContain("stale");
      expect(getApprovalSnapshotFreshnessErrorMessage("not an error")).toBe(
        getApprovalSnapshotFreshnessErrorMessage({
          code: ApprovalSnapshotFreshnessErrorCode.INVALID_SNAPSHOT,
        })
      );
    });

    it("formats a summary without draft entries, recipients, or amounts", () => {
      const freshness = evaluateApprovalSnapshotFreshness(snapshotAt(NOW), { now: NOW });
      const summary = formatApprovalSnapshotFreshnessSummary(freshness);

      expect(summary).toContain("APPROVAL SNAPSHOT FRESHNESS");
      expect(summary).toContain("Status: fresh");
      expect(summary).toContain(new Date(NOW).toISOString());
      expect(summary).not.toContain("GRECIPIENT");
      expect(summary).not.toContain("123456789");
      expect(summary).not.toContain("Sensitive Payroll Label");
      expect(summary).not.toContain("private salary note");
    });

    it("keeps sensitive draft values out of results and error contexts", () => {
      const freshness = evaluateApprovalSnapshotFreshness(
        snapshotAt(NOW - DEFAULT_APPROVAL_SNAPSHOT_MAX_AGE_MS - 1),
        { now: NOW }
      );
      const serialized = JSON.stringify(freshness);
      expect(serialized).not.toContain("GRECIPIENT");
      expect(serialized).not.toContain("123456789");
      expect(serialized).not.toContain("Sensitive Payroll Label");

      const error = new ApprovalSnapshotFreshnessError(
        "failed",
        ApprovalSnapshotFreshnessErrorCode.INVALID_SNAPSHOT,
        {
          status: "unknown",
          recipientAddress: "GRECIPIENT000",
          salary: 123456789,
          field: "snapshot",
        }
      );
      expect(JSON.stringify(error.context)).not.toContain("GRECIPIENT");
      expect(JSON.stringify(error.context)).not.toContain("123456789");
      expect(error.context.field).toBe("snapshot");
    });
  });
});
