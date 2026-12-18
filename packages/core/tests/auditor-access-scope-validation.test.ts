/**
 * Tests for auditor access scope validation (#1168, #1171)
 *
 * Covers validateAuditGrantScope and assertValidAuditGrantScope:
 * success paths, failure accumulation, boundary conditions, and
 * the privacy contract (no raw input echoed in error messages).
 */

import {
  validateAuditGrantScope,
  assertValidAuditGrantScope,
  AuditGrantScopeValidationError,
  AUDIT_GRANT_SCOPE_VALIDATION_MESSAGES,
} from "../src/audit/grantScopeValidation";
import type { AuditGrantScopeIssue } from "../src/audit/grantScopeValidation";
import { ZkPayrollError } from "../src/core/errors";

// ---------------------------------------------------------------------------
// Test fixtures
// ---------------------------------------------------------------------------

const AUDITOR_A = "GBS5ZG3ORKZB4LT6JMPMFGSHZBFV3N2R6UJWDNGJTCKX3PZZ3ZJQ4Z3JHR";
const ADMIN = "GDNSDTGIEYJZP3DHYOEZ5WUJMZ5JDVEW7FTCFXCP3MDGXQKNGJ4XBZGWY";

/** Returns a valid grant descriptor with optional field overrides. */
function grant(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    grantId: "grant-1",
    grantee: AUDITOR_A,
    scope: "read-only",
    grantedBy: ADMIN,
    grantedAt: "2026-01-01T00:00:00.000Z",
    expiresAt: "2027-01-01T00:00:00.000Z",
    ...overrides,
  };
}

/** Finds the first issue matching a given field. */
function issueFor(issues: readonly AuditGrantScopeIssue[], field: string) {
  return issues.find((entry) => entry.field === field);
}

// ---------------------------------------------------------------------------
// Happy path
// ---------------------------------------------------------------------------

describe("validateAuditGrantScope — valid inputs", () => {
  it("accepts a single well-formed grant", () => {
    const result = validateAuditGrantScope([grant()]);
    expect(result.isValid).toBe(true);
    expect(result.issues).toHaveLength(0);
  });

  it("accepts multiple grants for the same grantee", () => {
    const result = validateAuditGrantScope([
      grant({ grantId: "g-1", scope: "read-only" }),
      grant({ grantId: "g-2", scope: "full-audit" }),
    ]);
    expect(result.isValid).toBe(true);
  });

  it("accepts an empty array", () => {
    const result = validateAuditGrantScope([]);
    expect(result.isValid).toBe(true);
    expect(result.issues).toHaveLength(0);
  });

  it("accepts both valid scope values", () => {
    expect(validateAuditGrantScope([grant({ scope: "read-only" })]).isValid).toBe(true);
    expect(validateAuditGrantScope([grant({ scope: "full-audit" })]).isValid).toBe(true);
  });

  it("accepts a grant with a valid revokedAt", () => {
    const result = validateAuditGrantScope([
      grant({ revokedAt: "2026-06-01T00:00:00.000Z" }),
    ]);
    expect(result.isValid).toBe(true);
  });

  it("accepts a grant whose revokedAt equals grantedAt (boundary)", () => {
    const result = validateAuditGrantScope([
      grant({ revokedAt: "2026-01-01T00:00:00.000Z" }),
    ]);
    expect(result.isValid).toBe(true);
  });

  it("accepts a grant whose expiresAt equals grantedAt (zero-length window)", () => {
    const result = validateAuditGrantScope([
      grant({ expiresAt: "2026-01-01T00:00:00.000Z" }),
    ]);
    expect(result.isValid).toBe(true);
  });

  it("ignores extra unknown fields on the grant object", () => {
    const result = validateAuditGrantScope([
      grant({ customMeta: "extra", auditPurpose: "quarterly-review" }),
    ]);
    expect(result.isValid).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Input-shape failures
// ---------------------------------------------------------------------------

describe("validateAuditGrantScope — input shape", () => {
  it("rejects a non-array (object)", () => {
    const result = validateAuditGrantScope({});
    expect(result.isValid).toBe(false);
    expect(result.issues[0]?.code).toBe("AUDIT_GRANTS_INVALID");
  });

  it("rejects a non-array (string)", () => {
    const result = validateAuditGrantScope("grants");
    expect(result.isValid).toBe(false);
    expect(result.issues[0]?.code).toBe("AUDIT_GRANTS_INVALID");
  });

  it("rejects null", () => {
    const result = validateAuditGrantScope(null);
    expect(result.isValid).toBe(false);
    expect(result.issues[0]?.code).toBe("AUDIT_GRANTS_INVALID");
  });

  it("rejects a null element inside the array", () => {
    const result = validateAuditGrantScope([null]);
    expect(result.isValid).toBe(false);
    expect(result.issues[0]?.code).toBe("AUDIT_GRANT_INVALID");
    expect(result.issues[0]?.field).toBe("grants[0]");
  });

  it("rejects a primitive element inside the array", () => {
    const result = validateAuditGrantScope([42]);
    expect(result.isValid).toBe(false);
    expect(result.issues[0]?.code).toBe("AUDIT_GRANT_INVALID");
  });
});

// ---------------------------------------------------------------------------
// Field-level failures: grantId
// ---------------------------------------------------------------------------

describe("validateAuditGrantScope — grantId", () => {
  it("rejects an empty grantId", () => {
    const result = validateAuditGrantScope([grant({ grantId: "" })]);
    expect(result.isValid).toBe(false);
    expect(issueFor(result.issues, "grants[0].grantId")?.code).toBe("AUDIT_GRANT_ID_REQUIRED");
  });

  it("rejects a whitespace-only grantId", () => {
    const result = validateAuditGrantScope([grant({ grantId: "   " })]);
    expect(result.isValid).toBe(false);
    expect(issueFor(result.issues, "grants[0].grantId")?.code).toBe("AUDIT_GRANT_ID_REQUIRED");
  });

  it("rejects a non-string grantId", () => {
    const result = validateAuditGrantScope([grant({ grantId: 123 })]);
    expect(result.isValid).toBe(false);
    expect(issueFor(result.issues, "grants[0].grantId")?.code).toBe("AUDIT_GRANT_ID_REQUIRED");
  });

  it("rejects duplicate grantIds across the array", () => {
    const result = validateAuditGrantScope([
      grant({ grantId: "dup-id" }),
      grant({ grantId: "dup-id", grantee: "GA2C5RFPE6GCKMY3Z4DC6NOURMDRYZ3UMDVQ4N5ACFBPQ4E3Y3376E67" }),
    ]);
    expect(result.isValid).toBe(false);
    const dup = result.issues.find((entry) => entry.code === "AUDIT_GRANT_ID_DUPLICATE");
    expect(dup).toBeDefined();
    expect(dup?.field).toBe("grants[1].grantId");
  });
});

// ---------------------------------------------------------------------------
// Field-level failures: grantee
// ---------------------------------------------------------------------------

describe("validateAuditGrantScope — grantee", () => {
  it("rejects a missing grantee", () => {
    const { grantee: _removed, ...rest } = grant();
    const result = validateAuditGrantScope([rest]);
    expect(result.isValid).toBe(false);
    expect(issueFor(result.issues, "grants[0].grantee")?.code).toBe("AUDIT_GRANTEE_REQUIRED");
  });

  it("rejects an empty grantee", () => {
    const result = validateAuditGrantScope([grant({ grantee: "" })]);
    expect(result.isValid).toBe(false);
    expect(issueFor(result.issues, "grants[0].grantee")?.code).toBe("AUDIT_GRANTEE_REQUIRED");
  });

  it("rejects a whitespace-only grantee", () => {
    const result = validateAuditGrantScope([grant({ grantee: "  " })]);
    expect(result.isValid).toBe(false);
    expect(issueFor(result.issues, "grants[0].grantee")?.code).toBe("AUDIT_GRANTEE_REQUIRED");
  });
});

// ---------------------------------------------------------------------------
// Field-level failures: scope
// ---------------------------------------------------------------------------

describe("validateAuditGrantScope — scope", () => {
  it("rejects an unknown scope string", () => {
    const result = validateAuditGrantScope([grant({ scope: "admin" })]);
    expect(result.isValid).toBe(false);
    expect(issueFor(result.issues, "grants[0].scope")?.code).toBe("AUDIT_GRANT_SCOPE_INVALID");
  });

  it("rejects a numeric scope", () => {
    const result = validateAuditGrantScope([grant({ scope: 1 })]);
    expect(result.isValid).toBe(false);
    expect(issueFor(result.issues, "grants[0].scope")?.code).toBe("AUDIT_GRANT_SCOPE_INVALID");
  });

  it("rejects undefined scope", () => {
    const { scope: _removed, ...rest } = grant();
    const result = validateAuditGrantScope([rest]);
    expect(result.isValid).toBe(false);
    expect(issueFor(result.issues, "grants[0].scope")?.code).toBe("AUDIT_GRANT_SCOPE_INVALID");
  });
});

// ---------------------------------------------------------------------------
// Field-level failures: timestamps
// ---------------------------------------------------------------------------

describe("validateAuditGrantScope — timestamps", () => {
  it("rejects an unparseable grantedAt", () => {
    const result = validateAuditGrantScope([grant({ grantedAt: "not-a-date" })]);
    expect(result.isValid).toBe(false);
    expect(issueFor(result.issues, "grants[0].grantedAt")?.code).toBe(
      "AUDIT_GRANT_TIMESTAMP_INVALID"
    );
  });

  it("rejects an unparseable expiresAt", () => {
    const result = validateAuditGrantScope([grant({ expiresAt: "" })]);
    expect(result.isValid).toBe(false);
    expect(issueFor(result.issues, "grants[0].expiresAt")?.code).toBe(
      "AUDIT_GRANT_EXPIRY_INVALID"
    );
  });

  it("rejects expiresAt earlier than grantedAt", () => {
    const result = validateAuditGrantScope([
      grant({
        grantedAt: "2026-06-01T00:00:00.000Z",
        expiresAt: "2026-05-01T00:00:00.000Z",
      }),
    ]);
    expect(result.isValid).toBe(false);
    expect(issueFor(result.issues, "grants[0].expiresAt")?.code).toBe(
      "AUDIT_GRANT_LIFECYCLE_INVALID"
    );
  });

  it("rejects an unparseable revokedAt", () => {
    const result = validateAuditGrantScope([grant({ revokedAt: "yesterday" })]);
    expect(result.isValid).toBe(false);
    expect(issueFor(result.issues, "grants[0].revokedAt")?.code).toBe(
      "AUDIT_GRANT_TIMESTAMP_INVALID"
    );
  });

  it("rejects revokedAt earlier than grantedAt", () => {
    const result = validateAuditGrantScope([
      grant({
        grantedAt: "2026-05-01T00:00:00.000Z",
        revokedAt: "2026-04-01T00:00:00.000Z",
      }),
    ]);
    expect(result.isValid).toBe(false);
    expect(issueFor(result.issues, "grants[0].revokedAt")?.code).toBe(
      "AUDIT_GRANT_LIFECYCLE_INVALID"
    );
  });

  it("ignores revokedAt: null (not revoked)", () => {
    const result = validateAuditGrantScope([grant({ revokedAt: null })]);
    expect(result.isValid).toBe(true);
  });

  it("ignores revokedAt: undefined (not revoked)", () => {
    const result = validateAuditGrantScope([grant({ revokedAt: undefined })]);
    expect(result.isValid).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Issue accumulation: multiple failures on a single grant
// ---------------------------------------------------------------------------

describe("validateAuditGrantScope — issue accumulation", () => {
  it("reports all failing fields in a single pass, not just the first", () => {
    const result = validateAuditGrantScope([
      {
        grantId: "",
        grantee: "",
        scope: "unknown-scope",
        grantedAt: "bad",
        expiresAt: "bad",
      },
    ]);
    expect(result.isValid).toBe(false);

    const codes = result.issues.map((entry) => entry.code);
    expect(codes).toContain("AUDIT_GRANT_ID_REQUIRED");
    expect(codes).toContain("AUDIT_GRANTEE_REQUIRED");
    expect(codes).toContain("AUDIT_GRANT_SCOPE_INVALID");
    expect(codes).toContain("AUDIT_GRANT_TIMESTAMP_INVALID");
    expect(codes).toContain("AUDIT_GRANT_EXPIRY_INVALID");
  });

  it("includes accurate field paths for every issue", () => {
    const result = validateAuditGrantScope([
      grant({ grantId: "", scope: "wrong" }),
      grant({ grantId: "ok", grantee: "" }),
    ]);
    expect(result.isValid).toBe(false);

    const fields = result.issues.map((entry) => entry.field);
    expect(fields).toContain("grants[0].grantId");
    expect(fields).toContain("grants[0].scope");
    expect(fields).toContain("grants[1].grantee");
  });
});

// ---------------------------------------------------------------------------
// assertValidAuditGrantScope
// ---------------------------------------------------------------------------

describe("assertValidAuditGrantScope", () => {
  it("does not throw for a valid array", () => {
    expect(() => assertValidAuditGrantScope([grant()])).not.toThrow();
  });

  it("throws AuditGrantScopeValidationError for an invalid array", () => {
    expect(() => assertValidAuditGrantScope([grant({ scope: "bad" })])).toThrow(
      AuditGrantScopeValidationError
    );
  });

  it("thrown error is also a ZkPayrollError", () => {
    expect(() => assertValidAuditGrantScope([grant({ grantId: "" })])).toThrow(ZkPayrollError);
  });

  it("thrown error carries a code of AUDIT_GRANT_SCOPE_VALIDATION_FAILED", () => {
    try {
      assertValidAuditGrantScope([grant({ scope: "bad" })]);
      throw new Error("expected throw");
    } catch (error) {
      expect(error).toBeInstanceOf(AuditGrantScopeValidationError);
      expect((error as AuditGrantScopeValidationError).code).toBe(
        "AUDIT_GRANT_SCOPE_VALIDATION_FAILED"
      );
    }
  });

  it("thrown error carries structured issues", () => {
    try {
      assertValidAuditGrantScope([grant({ grantId: "", scope: "bad" })]);
      throw new Error("expected throw");
    } catch (error) {
      const err = error as AuditGrantScopeValidationError;
      expect(err.issues.length).toBeGreaterThanOrEqual(2);
      expect(err.issues.some((entry) => entry.code === "AUDIT_GRANT_ID_REQUIRED")).toBe(true);
      expect(err.issues.some((entry) => entry.code === "AUDIT_GRANT_SCOPE_INVALID")).toBe(true);
    }
  });

  it("includes each failing field in the error message", () => {
    try {
      assertValidAuditGrantScope([grant({ grantee: "" })]);
      throw new Error("expected throw");
    } catch (error) {
      expect((error as AuditGrantScopeValidationError).message).toContain(
        "grants[0].grantee"
      );
    }
  });
});

// ---------------------------------------------------------------------------
// Privacy: no raw input echoed in messages or error context
// ---------------------------------------------------------------------------

describe("validateAuditGrantScope — privacy", () => {
  it("does not echo the grantee address in validation messages", () => {
    const result = validateAuditGrantScope([grant({ grantee: AUDITOR_A, scope: "leaked" })]);
    expect(result.isValid).toBe(false);
    for (const entry of result.issues) {
      expect(entry.message).not.toContain(AUDITOR_A);
      expect(entry.message).not.toContain("leaked");
    }
  });

  it("does not echo submitted scope values in messages", () => {
    const badScope = "salary-read-full-everything";
    const result = validateAuditGrantScope([grant({ scope: badScope })]);
    expect(result.isValid).toBe(false);
    for (const entry of result.issues) {
      expect(entry.message).not.toContain(badScope);
    }
  });

  it("does not echo admin address in messages", () => {
    const result = validateAuditGrantScope([grant({ grantedBy: ADMIN, grantId: "" })]);
    expect(result.isValid).toBe(false);
    for (const entry of result.issues) {
      expect(entry.message).not.toContain(ADMIN);
    }
  });

  it("does not echo admin address in thrown error message", () => {
    try {
      assertValidAuditGrantScope([grant({ grantedBy: ADMIN, scope: "bad" })]);
      throw new Error("expected throw");
    } catch (error) {
      expect((error as AuditGrantScopeValidationError).message).not.toContain(ADMIN);
    }
  });

  it("AuditGrantScopeValidationError context contains only issueCount", () => {
    try {
      assertValidAuditGrantScope([grant({ scope: "bad" })]);
      throw new Error("expected throw");
    } catch (error) {
      const ctx = (error as AuditGrantScopeValidationError).context as Record<string, unknown>;
      expect(typeof ctx.issueCount).toBe("number");
      expect(Object.keys(ctx)).toEqual(["issueCount"]);
    }
  });
});

// ---------------------------------------------------------------------------
// Immutability: result objects are frozen
// ---------------------------------------------------------------------------

describe("validateAuditGrantScope — immutability", () => {
  it("freezes the result object on success", () => {
    const result = validateAuditGrantScope([grant()]);
    expect(Object.isFrozen(result)).toBe(true);
  });

  it("freezes the result object on failure", () => {
    const result = validateAuditGrantScope([grant({ scope: "bad" })]);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.issues)).toBe(true);
  });

  it("freezes every issue in the issues array", () => {
    const result = validateAuditGrantScope([grant({ scope: "bad" })]);
    if (!result.isValid) {
      for (const entry of result.issues) {
        expect(Object.isFrozen(entry)).toBe(true);
      }
    }
  });

  it("AuditGrantScopeValidationError issues are frozen", () => {
    try {
      assertValidAuditGrantScope([grant({ grantee: "" })]);
      throw new Error("expected throw");
    } catch (error) {
      const err = error as AuditGrantScopeValidationError;
      expect(Object.isFrozen(err.issues)).toBe(true);
      for (const entry of err.issues) {
        expect(Object.isFrozen(entry)).toBe(true);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// AUDIT_GRANT_SCOPE_VALIDATION_MESSAGES — completeness
// ---------------------------------------------------------------------------

describe("AUDIT_GRANT_SCOPE_VALIDATION_MESSAGES", () => {
  it("provides a non-empty message for every code used by the validator", () => {
    const codesUsedByValidator: (keyof typeof AUDIT_GRANT_SCOPE_VALIDATION_MESSAGES)[] = [
      "AUDIT_GRANTS_INVALID",
      "AUDIT_GRANT_INVALID",
      "AUDIT_GRANT_ID_REQUIRED",
      "AUDIT_GRANT_ID_DUPLICATE",
      "AUDIT_GRANTEE_REQUIRED",
      "AUDIT_GRANT_SCOPE_INVALID",
      "AUDIT_GRANT_TIMESTAMP_INVALID",
      "AUDIT_GRANT_EXPIRY_INVALID",
      "AUDIT_GRANT_LIFECYCLE_INVALID",
      "AUDIT_GRANT_SCOPE_VALIDATION_FAILED",
    ];
    for (const code of codesUsedByValidator) {
      const msg = AUDIT_GRANT_SCOPE_VALIDATION_MESSAGES[code];
      expect(typeof msg).toBe("string");
      expect(msg.length).toBeGreaterThan(0);
    }
  });
});
