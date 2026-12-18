import {
  assertSalaryCommitmentHash,
  assertSalaryCommitmentRequestHasRequiredFields,
  getSalaryCommitmentErrorMessage,
  isSalaryCommitmentError,
  mapSalaryCommitmentError,
  SalaryCommitmentError,
  SalaryCommitmentErrorCode,
} from "../../src/proofs/salaryCommitmentErrors";
import {
  SalaryCommitmentVersionError,
  SalaryCommitmentVersionErrorCode,
} from "../../src/proofs/salaryCommitmentVersionState";

const SENSITIVE = ["5000000", "GASECRETEMPLOYEE", "raw-preimage", "nullifier-secret", "a".repeat(64)];

describe("Salary commitment typed errors (#1090)", () => {
  it("maps version errors to typed salary commitment errors without leaking sensitive context", () => {
    const versionError = new SalaryCommitmentVersionError(
      "bad version",
      SalaryCommitmentVersionErrorCode.VERSION_MISMATCH,
      {
        expectedVersion: 2,
        currentVersion: 1,
        commitmentDigest: "a".repeat(64),
        employeeId: "GASECRETEMPLOYEE",
      }
    );

    const mapped = mapSalaryCommitmentError(versionError, { operation: "commit" });
    expect(mapped).toBeInstanceOf(SalaryCommitmentError);
    expect(mapped.code).toBe(SalaryCommitmentErrorCode.VERSION_MISMATCH);
    expect(mapped.context.operation).toBe("commit");
    expect(mapped.context.expectedVersion).toBe(2);
    expect(mapped.context).not.toHaveProperty("commitmentDigest");
    expect(mapped.context).not.toHaveProperty("employeeId");
    expect(JSON.stringify(mapped)).not.toContain("GASECRETEMPLOYEE");
    expect(JSON.stringify(mapped)).not.toContain("a".repeat(64));
  });

  it("validates commitment request fields and hash format with safe field-only context", () => {
    expect(() =>
      assertSalaryCommitmentRequestHasRequiredFields({
        employer: "",
        employee: "GASECRETEMPLOYEE",
        commitmentHash: "b".repeat(64),
        cycleId: 1n,
      })
    ).toThrow(
      expect.objectContaining({
        code: SalaryCommitmentErrorCode.INVALID_REQUEST,
        context: { field: "employer", operation: "commit" },
      })
    );

    try {
      assertSalaryCommitmentHash("bad-hash");
      throw new Error("expected hash validation to fail");
    } catch (error) {
      const typed = error as SalaryCommitmentError;
      expect(typed.code).toBe(SalaryCommitmentErrorCode.INVALID_COMMITMENT_HASH);
      expect(typed.context.field).toBe("commitmentHash");
      expect(typed.message).not.toContain("bad-hash");
      expect(JSON.stringify(typed)).not.toContain("GASECRETEMPLOYEE");
    }
  });

  it("normalizes unknown failures to safe messages", () => {
    const mapped = mapSalaryCommitmentError(
      new Error("duplicate commitment for employee GASECRETEMPLOYEE salary 5000000")
    );
    expect(mapped.code).toBe(SalaryCommitmentErrorCode.DUPLICATE_COMMITMENT);
    expect(mapped.message).toBe(
      "A duplicate salary commitment was detected. Generate a fresh commitment or remove the duplicate entry before submitting."
    );
    for (const value of SENSITIVE) {
      expect(mapped.message).not.toContain(value);
      expect(JSON.stringify(mapped.context)).not.toContain(value);
    }
  });

  it("recognizes typed errors and provides stable messages", () => {
    const err = new SalaryCommitmentError(
      "x",
      SalaryCommitmentErrorCode.CONTRACT_REJECTED,
      { operation: "verify_commitment", secret: "nope" } as any
    );
    expect(isSalaryCommitmentError(err)).toBe(true);
    expect(getSalaryCommitmentErrorMessage(err)).toContain("contract call was rejected");
    expect(err.context).not.toHaveProperty("secret");
    expect(assertSalaryCommitmentHash(`0x${"c".repeat(64)}`)).toBe("c".repeat(64));
  });
});
