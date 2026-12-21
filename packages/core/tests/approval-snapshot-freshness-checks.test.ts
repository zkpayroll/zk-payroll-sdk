import {
  ApprovalSnapshotFreshnessError,
  ApprovalSnapshotFreshnessErrorCode,
  DEFAULT_APPROVAL_SNAPSHOT_CLOCK_SKEW_MS,
  DEFAULT_APPROVAL_SNAPSHOT_MAX_AGE_MS,
  DEFAULT_APPROVAL_SNAPSHOT_STALE_AFTER_MS,
  assertApprovalSnapshotFresh,
  evaluateApprovalSnapshotFreshness,
  formatApprovalSnapshotFreshnessSummary,
} from "../src/draft/approvalSnapshotFreshness";
import {
  assertValidApprovalSnapshotFreshness,
  validateApprovalSnapshotFreshness,
} from "../src/draft/approvalSnapshotFreshnessValidation";
import {
  createApprovalSnapshot,
  validateApprovalSnapshot,
  type DraftApprovalSnapshot,
} from "../src/draft/draftApprovalSnapshot";
import type { PayrollDraft } from "../src/draft/types";
import { ZkPayrollError } from "../src/core/errors";

const NOW = Date.parse("2026-09-15T12:00:00.000Z");
const MAX_AGE_MS = DEFAULT_APPROVAL_SNAPSHOT_MAX_AGE_MS;
const STALE_AFTER_MS = DEFAULT_APPROVAL_SNAPSHOT_STALE_AFTER_MS;

function draft(): PayrollDraft {
  return {
    version: 1,
    createdAt: "2026-09-01T00:00:00.000Z",
    updatedAt: "2026-09-01T00:00:00.000Z",
    label: "Confidential Payroll",
    entries: [
      {
        recipientId: "GRECIPIENT0000000000000000000000000000000000000000000000",
        amount: "987654321",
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

const BASE_OPTIONS = { now: NOW, maxAgeMs: MAX_AGE_MS, staleAfterMs: STALE_AFTER_MS };

describe("Approval snapshot freshness checks (#1183)", () => {
  it("accepts a freshly created intact approval snapshot", () => {
    const snapshot = snapshotAt(NOW);

    expect(validateApprovalSnapshot(snapshot)).toBe(true);

    const freshness = evaluateApprovalSnapshotFreshness(snapshot, { now: NOW });
    expect(freshness.status).toBe("fresh");
    expect(freshness.code).toBe(ApprovalSnapshotFreshnessErrorCode.FRESH);
    expect(freshness.isFresh).toBe(true);
    expect(freshness.ageMs).toBe(0);
    expect(freshness.remainingMs).toBe(MAX_AGE_MS);
    expect(freshness.approvedAtMs).toBe(NOW);
  });

  it("classifies stale and expired snapshots at exact threshold boundaries", () => {
    const atStaleBoundary = evaluateApprovalSnapshotFreshness(
      snapshotAt(NOW - STALE_AFTER_MS),
      { now: NOW }
    );
    expect(atStaleBoundary.status).toBe("fresh");

    const pastStaleBoundary = evaluateApprovalSnapshotFreshness(
      snapshotAt(NOW - STALE_AFTER_MS - 1),
      { now: NOW }
    );
    expect(pastStaleBoundary.status).toBe("stale");
    expect(pastStaleBoundary.code).toBe(ApprovalSnapshotFreshnessErrorCode.STALE);
    expect(pastStaleBoundary.isStale).toBe(true);
    expect(pastStaleBoundary.isExpired).toBe(false);

    const atMaxAgeBoundary = evaluateApprovalSnapshotFreshness(
      snapshotAt(NOW - MAX_AGE_MS),
      { now: NOW }
    );
    expect(atMaxAgeBoundary.status).toBe("stale");
    expect(atMaxAgeBoundary.remainingMs).toBe(0);

    const pastMaxAgeBoundary = evaluateApprovalSnapshotFreshness(
      snapshotAt(NOW - MAX_AGE_MS - 1),
      { now: NOW }
    );
    expect(pastMaxAgeBoundary.status).toBe("expired");
    expect(pastMaxAgeBoundary.code).toBe(ApprovalSnapshotFreshnessErrorCode.EXPIRED);
    expect(pastMaxAgeBoundary.isExpired).toBe(true);
    expect(pastMaxAgeBoundary.remainingMs).toBe(0);
  });

  it("applies the clock-skew tolerance at its exact boundary", () => {
    const atSkewBoundary = evaluateApprovalSnapshotFreshness(
      snapshotAt(NOW + DEFAULT_APPROVAL_SNAPSHOT_CLOCK_SKEW_MS),
      { now: NOW }
    );
    expect(atSkewBoundary.status).toBe("fresh");
    expect(atSkewBoundary.ageMs).toBe(0);

    const beyondSkew = evaluateApprovalSnapshotFreshness(
      snapshotAt(NOW + DEFAULT_APPROVAL_SNAPSHOT_CLOCK_SKEW_MS + 1),
      { now: NOW }
    );
    expect(beyondSkew.status).toBe("unknown");
    expect(beyondSkew.code).toBe(ApprovalSnapshotFreshnessErrorCode.TIMESTAMP_IN_FUTURE);
    expect(beyondSkew.ageMs).toBeNull();
    expect(beyondSkew.remainingMs).toBeNull();
  });

  it("returns frozen freshness results that cannot be mutated", () => {
    const freshness = evaluateApprovalSnapshotFreshness(snapshotAt(NOW), { now: NOW });
    expect(Object.isFrozen(freshness)).toBe(true);

    const validation = validateApprovalSnapshotFreshness(snapshotAt(NOW), BASE_OPTIONS);
    expect(Object.isFrozen(validation)).toBe(true);
    expect(Object.isFrozen(validation.issues)).toBe(true);
    expect(Object.isFrozen(validation.errors)).toBe(true);
    expect(Object.isFrozen(validation.warnings)).toBe(true);
  });

  it("asserts freshness and reports typed privacy-safe errors for every failing state", () => {
    expect(assertApprovalSnapshotFresh(snapshotAt(NOW), { now: NOW }).status).toBe("fresh");

    const failingSnapshots: Array<{
      snapshot: Pick<DraftApprovalSnapshot, "metadata"> | null | undefined;
      code: ApprovalSnapshotFreshnessErrorCode;
    }> = [
      {
        snapshot: snapshotAt(NOW - STALE_AFTER_MS - 1),
        code: ApprovalSnapshotFreshnessErrorCode.STALE,
      },
      {
        snapshot: snapshotAt(NOW - MAX_AGE_MS - 1),
        code: ApprovalSnapshotFreshnessErrorCode.EXPIRED,
      },
      {
        snapshot: snapshotAt(NOW + DEFAULT_APPROVAL_SNAPSHOT_CLOCK_SKEW_MS + 1),
        code: ApprovalSnapshotFreshnessErrorCode.TIMESTAMP_IN_FUTURE,
      },
      {
        snapshot: null,
        code: ApprovalSnapshotFreshnessErrorCode.INVALID_SNAPSHOT,
      },
    ];

    for (const { snapshot, code } of failingSnapshots) {
      try {
        assertApprovalSnapshotFresh(snapshot, { now: NOW });
        throw new Error("Expected assertApprovalSnapshotFresh to throw");
      } catch (error) {
        expect(error).toBeInstanceOf(ApprovalSnapshotFreshnessError);
        expect(error).toBeInstanceOf(ZkPayrollError);
        const typed = error as ApprovalSnapshotFreshnessError;
        expect(typed.code).toBe(code);
        expect(typed.issues).toHaveLength(1);
        const serialized = `${typed.message} ${JSON.stringify(typed.context)}`;
        expect(serialized).not.toContain("GRECIPIENT");
        expect(serialized).not.toContain("987654321");
        expect(serialized).not.toContain("Confidential Payroll");
        expect(serialized).not.toContain("private salary note");
      }
    }
  });

  it("accumulates metadata and option issues during validation", () => {
    const result = validateApprovalSnapshotFreshness(
      snapshotWithMetadata({
        approvedAt: NOW + DEFAULT_APPROVAL_SNAPSHOT_CLOCK_SKEW_MS + 1,
      }),
      { now: NOW, maxAgeMs: 0, staleAfterMs: 5_000, clockSkewMs: 1_000 }
    );

    expect(result.isValid).toBe(false);
    expect(result.errorCount).toBeGreaterThanOrEqual(3);
    const codes = result.issues.map((issue) => issue.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        ApprovalSnapshotFreshnessErrorCode.TIMESTAMP_IN_FUTURE,
        ApprovalSnapshotFreshnessErrorCode.CHECKSUM_MISSING,
        ApprovalSnapshotFreshnessErrorCode.MAX_AGE_INVALID,
      ])
    );
    expect(result.freshness).toBeUndefined();
    expect(result.summary).toContain("validation failed");
  });

  it("throws from assertValidApprovalSnapshotFreshness with all issues attached", () => {
    try {
      assertValidApprovalSnapshotFreshness(
        snapshotWithMetadata({ approvedAt: -1, checksum: "" }),
        { now: Number.NaN, maxAgeMs: 0 }
      );
      throw new Error("Expected assertValidApprovalSnapshotFreshness to throw");
    } catch (error) {
      expect(error).toBeInstanceOf(ApprovalSnapshotFreshnessError);
      const typed = error as ApprovalSnapshotFreshnessError;
      expect(typed.issues?.length).toBeGreaterThanOrEqual(3);
      expect(typed.context.issueCount).toBe(typed.issues?.length);
      expect(JSON.stringify(typed.context)).not.toContain("GRECIPIENT");
    }
  });

  it("formats privacy-safe summaries for stale, expired, and unknown snapshots", () => {
    const cases: Array<{
      snapshot: Pick<DraftApprovalSnapshot, "metadata"> | null | undefined;
      expectedStatus: string;
    }> = [
      { snapshot: snapshotAt(NOW - STALE_AFTER_MS - 1), expectedStatus: "stale" },
      { snapshot: snapshotAt(NOW - MAX_AGE_MS - 1), expectedStatus: "expired" },
      { snapshot: null, expectedStatus: "unknown" },
    ];

    for (const { snapshot, expectedStatus } of cases) {
      const freshness = evaluateApprovalSnapshotFreshness(snapshot, { now: NOW });
      const summary = formatApprovalSnapshotFreshnessSummary(freshness);
      expect(summary).toContain("APPROVAL SNAPSHOT FRESHNESS");
      expect(summary).toContain(`Status: ${expectedStatus}`);
      expect(summary).not.toContain("GRECIPIENT");
      expect(summary).not.toContain("987654321");
      expect(summary).not.toContain("Confidential Payroll");
      expect(summary).not.toContain("private salary note");
    }
  });

  it("checks freshness from metadata even when snapshot draft contents were tampered with", () => {
    const snapshot = snapshotAt(NOW);
    const tampered = {
      ...snapshot,
      draft: {
        ...snapshot.draft,
        entries: [
          {
            ...snapshot.draft.entries[0],
            amount: "1",
          },
        ],
      },
    } as DraftApprovalSnapshot;

    expect(validateApprovalSnapshot(tampered)).toBe(false);
    expect(evaluateApprovalSnapshotFreshness(tampered, { now: NOW }).status).toBe("fresh");
  });
});
