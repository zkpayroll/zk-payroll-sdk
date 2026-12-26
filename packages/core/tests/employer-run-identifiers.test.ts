/**
 * Employer namespacing for payroll run identifiers (#840).
 *
 * Covers success cases, rejection and privacy cases, and boundary cases for
 * employer-scoped run identifiers across the core helpers and the typed
 * identifier validators.
 */

import { ValidationError } from "../src/core/errors";
import {
  RunIdentifier,
  normalizeRunId,
  parseRunIdentifier,
  deriveEmployerNamespace,
  scopeRunIdToEmployer,
  normalizeRunIdForEmployer,
  isRunIdScopedToEmployer,
} from "../src/core/run-identifier";
import {
  validatePayrollRunId,
  assertValidPayrollRunId,
  parsePayrollRunId,
  PayrollRunIdentifierError,
  PayrollRunIdentifierErrorCode,
} from "../src/identifiers";

const EMPLOYER_A = "GAK4GWMRWBGW5W7QZU6I4VAQQQYAWHTSKBPM62XAFPTDW56CFABQRFBR";
const EMPLOYER_B = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const HEX = "a".repeat(64);
const SECRET = "ConfidentialSalary$120,000";

function expectValidationError(action: () => unknown, code: string): ValidationError {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(ValidationError);
    const validationError = error as ValidationError;
    expect(validationError.code).toBe(code);
    expect(validationError.message).not.toContain(SECRET);
    return validationError;
  }
  throw new Error("Expected the call to throw a ValidationError");
}

describe("Employer-namespaced payroll run identifiers (#840)", () => {
  describe("generation and namespacing", () => {
    it("generates an employer-scoped run identifier with a stable namespace", () => {
      const runId = RunIdentifier.generateForEmployer(EMPLOYER_A);
      expect(runId).toMatch(/^run_emp_[a-f0-9]{16}_[a-f0-9]{64}$/);
      expect(RunIdentifier.isValid(runId)).toBe(true);

      const parsed = parseRunIdentifier(runId);
      expect(parsed.employerNamespace).toBe(deriveEmployerNamespace(EMPLOYER_A));
      expect(parsed.runHex).toHaveLength(64);
      expect(parsed.canonicalRunId).toBe(runId);
    });

    it("keeps legacy generation unchanged when no employer is supplied", () => {
      const runId = RunIdentifier.generate();
      expect(runId).toMatch(/^run_[a-f0-9]{64}$/);
      expect(parseRunIdentifier(runId).employerNamespace).toBeUndefined();
      expectValidationError(() => RunIdentifier.generate(null), "INVALID_EMPLOYER_ID");
    });

    it("namespaces the same run hex differently for different employers", () => {
      const scopedA = scopeRunIdToEmployer(`run_${HEX}`, EMPLOYER_A);
      const scopedB = scopeRunIdToEmployer(`run_${HEX}`, EMPLOYER_B);

      expect(scopedA).toBe(`run_${deriveEmployerNamespace(EMPLOYER_A)}_${HEX}`);
      expect(scopedB).toBe(`run_${deriveEmployerNamespace(EMPLOYER_B)}_${HEX}`);
      expect(scopedA).not.toBe(scopedB);
    });

    it("derives one namespace for trimmed and equivalent employer values", () => {
      expect(deriveEmployerNamespace(`  ${EMPLOYER_A}  `)).toBe(
        deriveEmployerNamespace(EMPLOYER_A)
      );
      expect(scopeRunIdToEmployer(`run_${HEX}`, EMPLOYER_A)).toBe(
        scopeRunIdToEmployer(`  ${HEX.toUpperCase()}  `, ` ${EMPLOYER_A} `)
      );
    });

    it("is idempotent when scoping an already-scoped run ID to the same employer", () => {
      const scoped = scopeRunIdToEmployer(`run_${HEX}`, EMPLOYER_A);
      expect(scopeRunIdToEmployer(scoped, EMPLOYER_A)).toBe(scoped);
      expect(scopeRunIdToEmployer(scoped.replace("run_emp_", "run_EMP_"), EMPLOYER_A)).toBe(scoped);
    });

    it("normalizes scoped run IDs in canonical lowercase form", () => {
      const scoped = `run_emp_${"ABCDEF0123456789"}_${HEX.toUpperCase()}`;
      expect(normalizeRunId(scoped)).toBe(`run_emp_${"abcdef0123456789"}_${HEX}`);
      expect(normalizeRunId(`  ${scoped}  `)).toBe(`run_emp_${"abcdef0123456789"}_${HEX}`);
    });

    it("generates correlation IDs that are isolated between employer namespaces", () => {
      const scopedA = scopeRunIdToEmployer(`run_${HEX}`, EMPLOYER_A);
      const scopedB = scopeRunIdToEmployer(`run_${HEX}`, EMPLOYER_B);

      const corrA1 = RunIdentifier.generateCorrelationId(scopedA, "private_pay");
      const corrA2 = RunIdentifier.generateCorrelationId(scopedA.toUpperCase(), "private_pay");
      const corrB = RunIdentifier.generateCorrelationId(scopedB, "private_pay");

      expect(RunIdentifier.isValidCorrelationId(corrA1)).toBe(true);
      expect(corrA1).toBe(corrA2);
      expect(corrA1).not.toBe(corrB);
      expect(corrA1).not.toBe(RunIdentifier.generateCorrelationId(`run_${HEX}`, "private_pay"));
    });

    it("keeps legacy correlation IDs unchanged", () => {
      expect(RunIdentifier.generateCorrelationId(`run_${HEX}`, "pay")).toBe(
        RunIdentifier.generateCorrelationId(HEX, "pay")
      );
      expect(
        RunIdentifier.isValidCorrelationId(RunIdentifier.generateCorrelationId(`run_${HEX}`, "pay"))
      ).toBe(true);
    });
  });

  describe("rejection and privacy", () => {
    it("rejects malformed employer identifiers without echoing the input", () => {
      const invalidEmployers: unknown[] = [
        null,
        undefined,
        "",
        "   ",
        123,
        {},
        `${SECRET}\n`,
        "x".repeat(129),
      ];
      for (const employer of invalidEmployers) {
        expectValidationError(() => deriveEmployerNamespace(employer), "INVALID_EMPLOYER_ID");
        expectValidationError(
          () => RunIdentifier.generateForEmployer(employer),
          "INVALID_EMPLOYER_ID"
        );
        expectValidationError(
          () => scopeRunIdToEmployer(`run_${HEX}`, employer),
          "INVALID_EMPLOYER_ID"
        );
      }
    });

    it("rejects a run identifier scoped to another employer", () => {
      const scopedToB = scopeRunIdToEmployer(`run_${HEX}`, EMPLOYER_B);

      expectValidationError(
        () => scopeRunIdToEmployer(scopedToB, EMPLOYER_A),
        "RUN_ID_EMPLOYER_MISMATCH"
      );
      expectValidationError(
        () => normalizeRunIdForEmployer(scopedToB, EMPLOYER_A),
        "RUN_ID_EMPLOYER_MISMATCH"
      );
      expect(isRunIdScopedToEmployer(scopedToB, EMPLOYER_A)).toBe(false);
      expect(isRunIdScopedToEmployer(scopedToB, EMPLOYER_B)).toBe(true);
      expect(isRunIdScopedToEmployer(`run_${HEX}`, EMPLOYER_A)).toBe(false);
    });

    it("rejects legacy unscoped run IDs when strict employer scope is required", () => {
      expectValidationError(
        () => normalizeRunIdForEmployer(`run_${HEX}`, EMPLOYER_A),
        "RUN_ID_NOT_SCOPED"
      );

      const error = expectValidationError(
        () => normalizeRunIdForEmployer(`run_${HEX}`, EMPLOYER_A),
        "RUN_ID_NOT_SCOPED"
      );
      expect(error.message).not.toContain(EMPLOYER_A);
    });

    it("rejects malformed scoped run identifiers without leaking input data", () => {
      const wrongScope = deriveEmployerNamespace(EMPLOYER_A).slice(4);
      const badValues: unknown[] = [
        `run_emp_${wrongScope.slice(0, 15)}_${HEX}`,
        `run_emp_${wrongScope}_${HEX.slice(0, 63)}`,
        `run_emp_${wrongScope}_${HEX}${SECRET}`,
        `run_emp_${"g".repeat(16)}_${HEX}`,
        `run_emp_${wrongScope}_${"g".repeat(64)}`,
        `run_emp__${HEX}`,
      ];
      for (const value of badValues) {
        expectValidationError(() => normalizeRunId(value), "INVALID_RUN_ID");
        expectValidationError(() => scopeRunIdToEmployer(value, EMPLOYER_A), "INVALID_RUN_ID");
      }
    });

    it("throws a safe typed error when scoped validation fails", () => {
      const malicious = `run_emp_${"0".repeat(16)}_${"a".repeat(64)}_${SECRET}`;
      try {
        assertValidPayrollRunId(malicious, { employer: EMPLOYER_A });
        fail("Should have thrown");
      } catch (err) {
        expect(err).toBeInstanceOf(PayrollRunIdentifierError);
        const error = err as PayrollRunIdentifierError;
        expect(error.message).not.toContain(SECRET);
        expect(error.message).not.toContain(EMPLOYER_A);
        expect(JSON.stringify(error)).not.toContain(SECRET);
      }
    });
  });

  describe("boundaries", () => {
    it("accepts an employer identifier at the 128-character limit and rejects 129", () => {
      expect(() => deriveEmployerNamespace("e".repeat(128))).not.toThrow();
      expectValidationError(() => deriveEmployerNamespace("e".repeat(129)), "INVALID_EMPLOYER_ID");
    });

    it("accepts exactly 16 hex scope characters and 64 hex run characters", () => {
      const scoped = `run_emp_${"0".repeat(16)}_${HEX}`;
      expect(RunIdentifier.isValid(scoped)).toBe(true);
      expect(normalizeRunId(scoped)).toBe(scoped);

      const shortScope = `run_emp_${"0".repeat(15)}_${HEX}`;
      const longRun = `run_emp_${"0".repeat(16)}_${HEX}a`;
      expect(RunIdentifier.isValid(shortScope)).toBe(false);
      expect(RunIdentifier.isValid(longRun)).toBe(false);
      expectValidationError(() => normalizeRunId(shortScope), "INVALID_RUN_ID");
      expectValidationError(() => normalizeRunId(longRun), "INVALID_RUN_ID");
    });

    it("accepts scoped identifiers at the default max length but rejects over maxLength", () => {
      const scoped = scopeRunIdToEmployer(`run_${HEX}`, EMPLOYER_A);
      expect(scoped.length).toBeLessThanOrEqual(128);
      const result = validatePayrollRunId(scoped, { maxLength: scoped.length });
      expect(result.isValid).toBe(true);
      expect(result.format).toBe("employer_scoped");

      const tooLong = validatePayrollRunId(scoped, { maxLength: scoped.length - 1 });
      expect(tooLong.isValid).toBe(false);
      expect(tooLong.code).toBe(PayrollRunIdentifierErrorCode.RUN_ID_TOO_LONG);
    });

    it("validates employer scope through the typed identifier API", () => {
      const scoped = scopeRunIdToEmployer(`run_${HEX}`, EMPLOYER_A);

      const matching = validatePayrollRunId(scoped, { employer: EMPLOYER_A });
      expect(matching.isValid).toBe(true);
      expect(matching.runId).toBe(scoped);
      expect(matching.format).toBe("employer_scoped");

      const mismatched = validatePayrollRunId(scoped, { employer: EMPLOYER_B });
      expect(mismatched.isValid).toBe(false);
      expect(mismatched.code).toBe(PayrollRunIdentifierErrorCode.RUN_ID_EMPLOYER_MISMATCH);

      const unscoped = validatePayrollRunId(`run_${HEX}`, { employer: EMPLOYER_A });
      expect(unscoped.isValid).toBe(false);
      expect(unscoped.code).toBe(PayrollRunIdentifierErrorCode.RUN_ID_EMPLOYER_SCOPE_REQUIRED);

      const invalidEmployer = validatePayrollRunId(scoped, { employer: "   " });
      expect(invalidEmployer.isValid).toBe(false);
      expect(invalidEmployer.code).toBe(PayrollRunIdentifierErrorCode.RUN_ID_EMPLOYER_INVALID);
    });

    it("canonicalizes mixed-case scoped identifiers through the typed API", () => {
      const scoped = scopeRunIdToEmployer(`run_${HEX}`, EMPLOYER_A);
      const mixed = scoped.replace("run_emp_", "run_EMP_").toUpperCase();
      const result = validatePayrollRunId(mixed);
      expect(result.isValid).toBe(true);
      expect(result.runId).toBe(scoped);

      const strictCase = validatePayrollRunId(mixed, { requireLowercase: true });
      expect(strictCase.isValid).toBe(false);

      expect(parsePayrollRunId(scoped, { employer: EMPLOYER_A })).toBe(scoped);
    });
  });
});
