import {
  ComplianceHoldStatusValidationError,
  HOLD_STATUS_VALIDATION_MESSAGES,
  assertValidComplianceHoldStatus,
  evaluateComplianceHoldStatusFailClosed,
  parseHoldStatus,
  validateComplianceHoldStatus,
  validateComplianceHoldStatusList,
  validateHoldStatusTransition,
  type ComplianceHold,
} from "../src/compliance/index";
import { ZkPayrollError } from "../src/core/errors";

function makeActiveHold(overrides: Partial<ComplianceHold> = {}): ComplianceHold {
  return {
    holdId: "hold-001",
    target: { scope: "batch", id: "batch-2026-12" },
    state: "active",
    reasonCode: "SANCTIONS_SCREENING",
    placedBy: "GCOMPLIANCEOFFICER123",
    placedAt: 1700000000,
    ...overrides,
  };
}

function makeReleasedHold(overrides: Partial<ComplianceHold> = {}): ComplianceHold {
  return {
    holdId: "hold-002",
    target: { scope: "employee", id: "emp-42" },
    state: "released",
    reasonCode: "KYC_REVIEW_PENDING",
    placedBy: "GCOMPLIANCEOFFICER123",
    placedAt: 1700000000,
    releasedBy: "GCOMPLIANCEADMIN999",
    releasedAt: 1700003600,
    releaseReason: "Verified",
    ...overrides,
  };
}

describe("Compliance Hold Status Validation & Handling (#1145, #1146, #1147)", () => {
  it("accepts valid active and released holds and freezes asserted results", () => {
    const active = assertValidComplianceHoldStatus(makeActiveHold());
    expect(active.state).toBe("active");
    expect(Object.isFrozen(active)).toBe(true);
    expect(Object.isFrozen(active.target)).toBe(true);

    const released = assertValidComplianceHoldStatus(makeReleasedHold());
    expect(released.state).toBe("released");
    expect(released.releasedAt).toBe(1700003600);
  });

  it("rejects unknown state by default and allows it only when allowUnknown is true", () => {
    const unknownHold = makeActiveHold({ state: "unknown" });
    const strict = validateComplianceHoldStatus(unknownHold);
    expect(strict.isValid).toBe(false);
    if (!strict.isValid) {
      expect(strict.issues.map((i) => i.code)).toEqual(["HOLD_STATE_UNKNOWN_DISALLOWED"]);
    }

    const permissive = validateComplianceHoldStatus(unknownHold, { allowUnknown: true });
    expect(permissive.isValid).toBe(true);
  });

  it("accumulates field, release-metadata, and active/released conflict issues", () => {
    const invalidReleased = validateComplianceHoldStatus({
      holdId: "",
      target: { scope: "invalid", id: "" },
      state: "released",
      reasonCode: "BAD_CODE",
      placedBy: "",
      placedAt: -5,
    });
    expect(invalidReleased.isValid).toBe(false);
    if (!invalidReleased.isValid) {
      expect(invalidReleased.issues.map((i) => i.code)).toEqual(
        expect.arrayContaining([
          "HOLD_ID_REQUIRED",
          "HOLD_SCOPE_INVALID",
          "HOLD_TARGET_ID_REQUIRED",
          "HOLD_REASON_CODE_INVALID",
          "HOLD_PLACED_BY_REQUIRED",
          "HOLD_PLACED_AT_INVALID",
          "HOLD_RELEASE_METADATA_REQUIRED",
        ])
      );
    }

    const badReleaseOrder = validateComplianceHoldStatus(
      makeReleasedHold({ placedAt: 2000, releasedAt: 1000 })
    );
    expect(badReleaseOrder.isValid).toBe(false);
    if (!badReleaseOrder.isValid) {
      expect(badReleaseOrder.issues[0].code).toBe("HOLD_RELEASE_TIMESTAMP_INVALID");
    }

    const activeWithRelease = validateComplianceHoldStatus(
      makeActiveHold({ releasedBy: "GADMIN", releasedAt: 1700001000 })
    );
    expect(activeWithRelease.isValid).toBe(false);
    if (!activeWithRelease.isValid) {
      expect(activeWithRelease.issues[0].code).toBe("HOLD_ACTIVE_HAS_RELEASE_METADATA");
    }
  });

  it("validates hold lists and rejects duplicate holdIds", () => {
    expect(validateComplianceHoldStatusList("not-array").isValid).toBe(false);

    const dup = validateComplianceHoldStatusList([
      makeActiveHold({ holdId: "dup-1" }),
      makeReleasedHold({ holdId: "dup-1" }),
    ]);
    expect(dup.isValid).toBe(false);
    if (!dup.isValid) {
      expect(dup.issues.some((i) => i.code === "DUPLICATE_HOLD_ID")).toBe(true);
    }
  });

  it("enforces lifecycle transitions and treats released holds as terminal", () => {
    const active = makeActiveHold({ holdId: "h-1", target: { scope: "employee", id: "emp-42" } });
    const released = makeReleasedHold({
      holdId: "h-1",
      target: { scope: "employee", id: "emp-42" },
    });

    expect(validateHoldStatusTransition(active, released).isValid).toBe(true);

    const reopen = validateHoldStatusTransition(released, active);
    expect(reopen.isValid).toBe(false);
    if (!reopen.isValid) {
      expect(reopen.issues.map((i) => i.code)).toContain("HOLD_TRANSITION_FROM_RELEASED");
    }

    const mismatch = validateHoldStatusTransition(
      active,
      makeReleasedHold({ holdId: "h-other", target: { scope: "batch", id: "b-9" } })
    );
    expect(mismatch.isValid).toBe(false);
    if (!mismatch.isValid) {
      expect(mismatch.issues.map((i) => i.code)).toEqual(
        expect.arrayContaining(["HOLD_TRANSITION_ID_MISMATCH", "HOLD_TRANSITION_TARGET_MISMATCH"])
      );
    }
  });

  it("evaluates holds fail-closed across scopes and blocks on malformed/unknown payloads", () => {
    const scope = {
      employer: "org-1",
      period: "2026-12",
      batch: "batch-1",
      employee: "emp-42",
    };

    // Released hold does not block
    const clear = evaluateComplianceHoldStatusFailClosed(scope, [
      makeReleasedHold({ target: { scope: "employee", id: "emp-42" } }),
    ]);
    expect(clear.blocked).toBe(false);
    expect(clear.failedClosed).toBe(false);
    expect(clear.validationIssues).toEqual([]);

    // Broadest scope wins (employer over employee)
    const multi = evaluateComplianceHoldStatusFailClosed(scope, [
      makeActiveHold({ holdId: "h-emp", target: { scope: "employee", id: "emp-42" } }),
      makeActiveHold({ holdId: "h-org", target: { scope: "employer", id: "org-1" } }),
    ]);
    expect(multi.blocked).toBe(true);
    expect(multi.hold?.holdId).toBe("h-org");

    // Malformed raw hold record fails closed
    const malformed = evaluateComplianceHoldStatusFailClosed(scope, [
      { holdId: "broken", scope: "batch", state: "weird" },
    ]);
    expect(malformed.blocked).toBe(true);
    expect(malformed.failedClosed).toBe(true);
    expect(malformed.validationIssues.length).toBeGreaterThan(0);

    // Non-array fails closed
    const nonArray = evaluateComplianceHoldStatusFailClosed(scope, null);
    expect(nonArray.blocked).toBe(true);
    expect(nonArray.failedClosed).toBe(true);

    // Parser converts missing targetId to unknown, which fails closed
    const parsedUnknown = parseHoldStatus({ holdId: "h-x", scope: "batch", state: "active" });
    expect(parsedUnknown.state).toBe("unknown");
    const evalParsed = evaluateComplianceHoldStatusFailClosed(scope, [parsedUnknown]);
    expect(evalParsed.blocked).toBe(true);
    expect(evalParsed.failedClosed).toBe(true);
  });

  it("enforces privacy: rejects sensitive fields and never leaks values in errors", () => {
    const secretSalary = "192500.00";
    const secretProof = "zk_witness_secret_payload";
    const secretEmployeeId = "GEMPLOYEE_PRIVATE_KEY_999";

    const poisoned = {
      ...makeActiveHold({
        target: { scope: "employee", id: secretEmployeeId },
        placedBy: "GSECRETACTOR",
      }),
      salary: secretSalary,
      proof: secretProof,
    };

    try {
      assertValidComplianceHoldStatus(poisoned);
      fail("expected assertValidComplianceHoldStatus to throw");
    } catch (err) {
      expect(err).toBeInstanceOf(ComplianceHoldStatusValidationError);
      expect(err).toBeInstanceOf(ZkPayrollError);
      const serialized = JSON.stringify({
        message: (err as Error).message,
        context: (err as ComplianceHoldStatusValidationError).context,
        issues: (err as ComplianceHoldStatusValidationError).issues,
      });
      expect(serialized).not.toContain(secretSalary);
      expect(serialized).not.toContain(secretProof);
      expect(serialized).not.toContain(secretEmployeeId);
      expect(HOLD_STATUS_VALIDATION_MESSAGES.SENSITIVE_DATA_NOT_ALLOWED).toBeDefined();
    }
  });
});
