import {
  assertPayoutFailureReasonMapping,
  DEFAULT_PAYOUT_FAILURE_REASON_MAP,
  isPayoutFailureCodeRetryable,
  normalizePayoutFailureReasonKey,
  PAYOUT_FAILURE_CODES,
  PayoutFailureReasonMappingError,
  resolvePayoutFailureCode,
  resolvePayoutFailureReason,
  validatePayoutFailureReasonMapping,
} from "../src/clients/payoutFailureReasonMapping";

describe("normalizePayoutFailureReasonKey", () => {
  it.each([
    ["Insufficient balance", "INSUFFICIENT_BALANCE"],
    ["insufficient-balance", "INSUFFICIENT_BALANCE"],
    ["  insufficient   balance  ", "INSUFFICIENT_BALANCE"],
    ["InsufficientBalance", "INSUFFICIENT_BALANCE"],
    ["INVALID_AMOUNT", "INVALID_AMOUNT"],
  ])("normalizes %p", (input, expected) => {
    expect(normalizePayoutFailureReasonKey(input)).toBe(expected);
  });

  it.each([null, undefined, "", "   ", 42, {}])("returns null for %p", (input) => {
    expect(normalizePayoutFailureReasonKey(input)).toBeNull();
  });
});

describe("validatePayoutFailureReasonMapping", () => {
  it("accepts the default mapping", () => {
    expect(validatePayoutFailureReasonMapping(DEFAULT_PAYOUT_FAILURE_REASON_MAP)).toEqual([]);
    expect(() => assertPayoutFailureReasonMapping(DEFAULT_PAYOUT_FAILURE_REASON_MAP)).not.toThrow();
  });

  it("accepts a custom mapping with normalized variants", () => {
    const mapping = {
      "Insufficient balance": "INSUFFICIENT_BALANCE",
      "rpc-timeout": "TIMEOUT",
    } as const;
    expect(validatePayoutFailureReasonMapping(mapping)).toEqual([]);
  });

  it.each([
    ["null mapping", null, "INVALID_MAPPING"],
    ["array mapping", [], "INVALID_MAPPING"],
    ["non-object mapping", "UNKNOWN", "INVALID_MAPPING"],
    ["empty mapping", {}, "EMPTY_MAPPING"],
    ["blank key", { "  ": "UNKNOWN" }, "INVALID_REASON_KEY"],
    ["unsupported failure code", { TIMEOUT: "SOMETHING_ELSE" }, "INVALID_FAILURE_CODE"],
    ["non-string failure code", { TIMEOUT: 7 }, "INVALID_FAILURE_CODE"],
    [
      "duplicate normalized key",
      { "insufficient balance": "INSUFFICIENT_BALANCE", INSUFFICIENT_BALANCE: "UNKNOWN" },
      "DUPLICATE_REASON_KEY",
    ],
  ])("rejects %s with %s", (_label, mapping, expectedCode) => {
    const issues = validatePayoutFailureReasonMapping(mapping);
    expect(issues.map((issue) => issue.code)).toContain(expectedCode);
  });

  it("throws a typed error with issues and remediation", () => {
    let caught: unknown;
    try {
      assertPayoutFailureReasonMapping({ TIMEOUT: "NOT_A_CODE" });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(PayoutFailureReasonMappingError);
    const error = caught as PayoutFailureReasonMappingError;
    expect(error.code).toBe("ERR_PAYOUT_FAILURE_REASON_MAPPING_INVALID");
    expect(error.issues.some((issue) => issue.code === "INVALID_FAILURE_CODE")).toBe(true);
    expect(error.remediation.length).toBeGreaterThan(0);
  });

  it("never echoes raw keys or values in error output", () => {
    let caught: unknown;
    try {
      assertPayoutFailureReasonMapping({ "secret-employee-reason": "SECRET_VALUE" });
    } catch (error) {
      caught = error;
    }
    const error = caught as PayoutFailureReasonMappingError;
    const serialized = JSON.stringify({
      message: error.message,
      issues: error.issues,
      context: error.context,
    });
    expect(serialized).not.toContain("secret-employee-reason");
    expect(serialized).not.toContain("SECRET_VALUE");
  });
});

describe("resolvePayoutFailureReason", () => {
  it("resolves known reasons case-insensitively and across separators", () => {
    expect(resolvePayoutFailureReason("insufficient balance")).toEqual({
      code: "INSUFFICIENT_BALANCE",
      matched: true,
    });
    expect(resolvePayoutFailureCode("InsufficientBalance")).toBe("INSUFFICIENT_BALANCE");
    expect(resolvePayoutFailureCode("rpc-error")).toBe("NETWORK_ERROR");
    expect(resolvePayoutFailureCode("transaction timed out")).toBe("TIMEOUT");
  });

  it("returns UNKNOWN with matched false for blank, non-string, and unmapped reasons", () => {
    expect(resolvePayoutFailureReason("")).toEqual({ code: "UNKNOWN", matched: false });
    expect(resolvePayoutFailureReason(null)).toEqual({ code: "UNKNOWN", matched: false });
    expect(resolvePayoutFailureReason("some proprietary reason")).toEqual({
      code: "UNKNOWN",
      matched: false,
    });
  });

  it("uses a custom mapping after validating it", () => {
    const mapping = { "custom failure": "CONTRACT_REJECTED" } as const;
    expect(resolvePayoutFailureCode("custom failure", mapping)).toBe("CONTRACT_REJECTED");
    expect(resolvePayoutFailureCode("insufficient balance", mapping)).toBe("UNKNOWN");
  });

  it("rejects an invalid custom mapping before resolving", () => {
    expect(() =>
      resolvePayoutFailureCode("timeout", { TIMEOUT: "BAD" as never })
    ).toThrow(PayoutFailureReasonMappingError);
  });
});

describe("PAYOUT_FAILURE_RETRYABLE", () => {
  it("classifies retryable and non-retryable codes", () => {
    expect(isPayoutFailureCodeRetryable("NETWORK_ERROR")).toBe(true);
    expect(isPayoutFailureCodeRetryable("TIMEOUT")).toBe(true);
    expect(isPayoutFailureCodeRetryable("INSUFFICIENT_BALANCE")).toBe(true);
    expect(isPayoutFailureCodeRetryable("UNAUTHORIZED")).toBe(false);
    expect(isPayoutFailureCodeRetryable("UNKNOWN")).toBe(false);
    expect(PAYOUT_FAILURE_CODES).toContain("PRECISION_LOSS");
  });
});
