import {
  DRAFT_LOCK_BEHAVIOR_MESSAGES,
  DraftLockBehaviorError,
  MAX_DRAFT_LOCK_TTL_MS,
  MIN_DRAFT_LOCK_TTL_MS,
  PayrollDraftLockController,
  assertValidDraftLockRecord,
  validateDraftLockRecord,
  validateDraftLockTransition,
  type DraftLockRecord,
} from "../src/draft/draftLockManager";
import { ZkPayrollError } from "../src/core/errors";

const CHECKSUM_A = "a".repeat(64);
const CHECKSUM_B = "b".repeat(64);

describe("Payroll Draft Locking Behavior & Validation (#1128, #1129, #1130)", () => {
  it("acquires, blocks edits, renews, releases, and re-enables edits", () => {
    let now = Date.UTC(2026, 11, 20, 0, 0, 0);
    const controller = new PayrollDraftLockController({ nowMs: () => now });

    expect(controller.getLockStatus("draft-1").state).toBe("unlocked");
    expect(() => controller.assertDraftEditable("draft-1")).not.toThrow();

    const lock = controller.acquireLock({
      draftId: "draft-1",
      draftChecksum: CHECKSUM_A,
      actorId: "actor-1",
      ttlMs: 5 * 60_000,
      reasonCode: "APPROVAL_REVIEW",
    });
    expect(lock.state).toBe("locked");
    expect(lock.revision).toBe(1);
    expect(Object.isFrozen(lock)).toBe(true);
    expect(controller.getLockStatus("draft-1").state).toBe("locked");

    // Edits blocked while locked
    expect(() => controller.assertDraftEditable("draft-1")).toThrow(DraftLockBehaviorError);

    // Competing actor blocked
    expect(() =>
      controller.acquireLock({
        draftId: "draft-1",
        draftChecksum: CHECKSUM_A,
        actorId: "actor-2",
      })
    ).toThrow(DraftLockBehaviorError);

    // Same actor with mismatched checksum rejected
    expect(() =>
      controller.acquireLock({
        draftId: "draft-1",
        draftChecksum: CHECKSUM_B,
        actorId: "actor-1",
      })
    ).toThrow(DraftLockBehaviorError);

    // Renewal advances revision and extends expiry
    now += 60_000;
    const renewed = controller.renewLock({
      draftId: "draft-1",
      actorId: "actor-1",
      extendMs: 10 * 60_000,
    });
    expect(renewed.revision).toBe(2);
    expect(Date.parse(renewed.expiresAt!)).toBe(now + 10 * 60_000);

    // Non-holder cannot release without force
    expect(() => controller.releaseLock({ draftId: "draft-1", actorId: "actor-2" })).toThrow(
      DraftLockBehaviorError
    );

    const released = controller.releaseLock({ draftId: "draft-1", actorId: "actor-1" });
    expect(released.state).toBe("released");
    expect(released.revision).toBe(3);
    expect(controller.getLockStatus("draft-1").state).toBe("released");
    expect(() => controller.assertDraftEditable("draft-1")).not.toThrow();
  });

  it("treats expired locks as reclaimable and editable, and rejects renewing expired locks", () => {
    let now = Date.UTC(2026, 11, 20, 0, 0, 0);
    const controller = new PayrollDraftLockController({ nowMs: () => now });

    controller.acquireLock({
      draftId: "draft-exp",
      draftChecksum: CHECKSUM_A,
      actorId: "actor-1",
      ttlMs: MIN_DRAFT_LOCK_TTL_MS,
    });

    now += MIN_DRAFT_LOCK_TTL_MS + 1;
    expect(controller.getLockStatus("draft-exp").state).toBe("expired");
    expect(() => controller.assertDraftEditable("draft-exp")).not.toThrow();
    expect(() =>
      controller.renewLock({
        draftId: "draft-exp",
        actorId: "actor-1",
        extendMs: MIN_DRAFT_LOCK_TTL_MS,
      })
    ).toThrow(DraftLockBehaviorError);

    // Another actor can reclaim after expiry with updated checksum
    const reclaimed = controller.acquireLock({
      draftId: "draft-exp",
      draftChecksum: CHECKSUM_B,
      actorId: "actor-2",
      ttlMs: MIN_DRAFT_LOCK_TTL_MS,
    });
    expect(reclaimed.lockedBy).toBe("actor-2");
    expect(reclaimed.draftChecksum).toBe(CHECKSUM_B);
    expect(reclaimed.revision).toBe(2);
  });

  it("validates TTL bounds, lock records, and transitions", () => {
    const controller = new PayrollDraftLockController();
    expect(() =>
      controller.acquireLock({
        draftId: "d1",
        draftChecksum: CHECKSUM_A,
        actorId: "a1",
        ttlMs: MIN_DRAFT_LOCK_TTL_MS - 1,
      })
    ).toThrow(DraftLockBehaviorError);
    expect(() =>
      controller.acquireLock({
        draftId: "d1",
        draftChecksum: CHECKSUM_A,
        actorId: "a1",
        ttlMs: MAX_DRAFT_LOCK_TTL_MS + 1,
      })
    ).toThrow(DraftLockBehaviorError);

    const validRecord: DraftLockRecord = {
      draftId: "draft-v",
      draftChecksum: CHECKSUM_A,
      state: "locked",
      lockedBy: "op-1",
      lockedAt: "2026-12-20T00:00:00.000Z",
      expiresAt: "2026-12-20T00:10:00.000Z",
      revision: 1,
      reasonCode: "SUBMISSION_PREP",
    };
    expect(assertValidDraftLockRecord(validRecord).draftId).toBe("draft-v");

    const invalid = validateDraftLockRecord({
      draftId: "",
      draftChecksum: "short",
      state: "locked",
      lockedBy: "",
      lockedAt: "2026-12-20T00:10:00.000Z",
      expiresAt: "2026-12-20T00:05:00.000Z",
      revision: -1,
      reasonCode: "BAD",
    });
    expect(invalid.isValid).toBe(false);
    if (!invalid.isValid) {
      expect(invalid.issues.map((i) => i.code)).toEqual(
        expect.arrayContaining([
          "DRAFT_ID_REQUIRED",
          "DRAFT_CHECKSUM_INVALID",
          "LOCK_HOLDER_REQUIRED",
          "LOCK_EXPIRY_INVALID",
          "LOCK_REVISION_INVALID",
          "LOCK_REASON_CODE_INVALID",
        ])
      );
    }

    const badTransition = validateDraftLockTransition(
      { ...validRecord, state: "unlocked", lockedBy: null, lockedAt: null, expiresAt: null },
      { ...validRecord, state: "released", revision: 1 }
    );
    expect(badTransition.isValid).toBe(false);
    if (!badTransition.isValid) {
      expect(badTransition.issues.map((i) => i.code)).toEqual(
        expect.arrayContaining([
          "LOCK_TRANSITION_REVISION_NON_MONOTONIC",
          "LOCK_TRANSITION_INVALID",
        ])
      );
    }
  });

  it("enforces privacy: rejects sensitive fields and never leaks values in errors", () => {
    const secretSalary = "215000.00";
    const secretEmployee = "GEMPLOYEE_SECRET_42";

    try {
      assertValidDraftLockRecord({
        draftId: "SECRET_DRAFT_999",
        draftChecksum: CHECKSUM_A,
        state: "locked",
        lockedBy: "GSECRET_ACTOR",
        lockedAt: "2026-12-20T00:00:00.000Z",
        expiresAt: "2026-12-20T00:10:00.000Z",
        revision: 1,
        salary: secretSalary,
        employeeId: secretEmployee,
      });
      fail("expected assertValidDraftLockRecord to throw");
    } catch (err) {
      expect(err).toBeInstanceOf(DraftLockBehaviorError);
      expect(err).toBeInstanceOf(ZkPayrollError);
      const serialized = JSON.stringify({
        message: (err as Error).message,
        context: (err as DraftLockBehaviorError).context,
        issues: (err as DraftLockBehaviorError).issues,
      });
      expect(serialized).not.toContain(secretSalary);
      expect(serialized).not.toContain(secretEmployee);
      expect(serialized).not.toContain("SECRET_DRAFT_999");
      expect(serialized).not.toContain("GSECRET_ACTOR");
      expect(DRAFT_LOCK_BEHAVIOR_MESSAGES.SENSITIVE_DATA_NOT_ALLOWED).toBeDefined();
    }
  });
});
