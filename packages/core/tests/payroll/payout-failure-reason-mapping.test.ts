import {
  isRetryablePayoutFailure,
  mapPayoutFailureReason,
  resolvePayoutFailureCode,
} from "../../src/payroll/payoutFailureReasonMapping";

const SENSITIVE_VALUES = [
  "GASECRETEMPLOYEE1234567890",
  "5000000",
  "confidential salary",
  "raw-proof-secret",
];

describe("payout failure reason mapping (#1156, #1159)", () => {
  describe("success and canonical mapping", () => {
    it.each([
      ["INSUFFICIENT_BALANCE", "INSUFFICIENT_BALANCE", true, 5000],
      ["INSUFFICIENT_ALLOWANCE", "INSUFFICIENT_ALLOWANCE", true, 5000],
      ["UNAUTHORIZED", "UNAUTHORIZED", false, undefined],
      ["INVALID_RECIPIENT", "INVALID_RECIPIENT", false, undefined],
      ["INVALID_AMOUNT", "INVALID_AMOUNT", false, undefined],
      ["PRECISION_LOSS", "PRECISION_LOSS", false, undefined],
      ["CONTRACT_REJECTED", "CONTRACT_REJECTED", false, undefined],
      ["NETWORK_ERROR", "NETWORK_ERROR", true, 3000],
      ["TIMEOUT", "TIMEOUT", true, 2000],
      ["TRANSIENT_FAILED", "TRANSIENT_FAILED", false, undefined],
      ["UNKNOWN", "UNKNOWN", false, undefined],
    ])(
      "maps %s to a stable diagnostic",
      (rawCode, code, retryable, retryAfterMs) => {
        const result = mapPayoutFailureReason(rawCode);
        expect(result.code).toBe(code);
        expect(result.retryable).toBe(retryable);
        expect(result.retryAfterMs).toBe(retryAfterMs);
        expect(result.message.length).toBeGreaterThan(0);
        expect(result.action.length).toBeGreaterThan(0);
      }
    );

    it("maps aliases to canonical codes", () => {
      expect(resolvePayoutFailureCode("INSUFFICIENT_FUNDS")).toBe("INSUFFICIENT_BALANCE");
      expect(resolvePayoutFailureCode("contract_reverted")).toBe("CONTRACT_REJECTED");
      expect(resolvePayoutFailureCode("rpc_timeout")).toBe("TIMEOUT");
      expect(resolvePayoutFailureCode("ZERO_AMOUNT")).toBe("INVALID_AMOUNT");
    });

    it("maps code prefixes in strings and errors", () => {
      expect(mapPayoutFailureReason("RPC_TIMEOUT: ledger lookup failed").code).toBe("TIMEOUT");
      expect(
        mapPayoutFailureReason(new Error("INSUFFICIENT_FUNDS: balance too low")).code
      ).toBe("INSUFFICIENT_BALANCE");
    });

    it("maps error objects by code, errorCode, or diagnostics.code", () => {
      expect(mapPayoutFailureReason({ code: "FORBIDDEN" }).code).toBe("UNAUTHORIZED");
      expect(mapPayoutFailureReason({ errorCode: "ALLOWANCE_TOO_LOW" }).code).toBe(
        "INSUFFICIENT_ALLOWANCE"
      );
      expect(
        mapPayoutFailureReason({ diagnostics: { code: "CONTRACT_REVERTED" } }).code
      ).toBe("CONTRACT_REJECTED");
    });

    it("maps messages when no code is available", () => {
      expect(mapPayoutFailureReason(new Error("The source balance is too low")).code).toBe(
        "INSUFFICIENT_BALANCE"
      );
      expect(mapPayoutFailureReason("request timed out").code).toBe("TIMEOUT");
      expect(mapPayoutFailureReason("RPC connection failed").code).toBe("NETWORK_ERROR");
      expect(mapPayoutFailureReason("contract rejected payout").code).toBe(
        "CONTRACT_REJECTED"
      );
      expect(mapPayoutFailureReason("invalid recipient address").code).toBe(
        "INVALID_RECIPIENT"
      );
      expect(mapPayoutFailureReason("amount must be positive").code).toBe("INVALID_AMOUNT");
    });
  });

  describe("failure and boundary handling", () => {
    it("falls back safely for unknown or malformed input", () => {
      for (const input of [undefined, null, "", "   ", 42, {}, [], "some unknown failure"]) {
        const result = mapPayoutFailureReason(input);
        expect(result.code).toBe("TRANSIENT_FAILED");
        expect(result.retryable).toBe(false);
      }
    });

    it("returns undefined for unrecognized raw codes", () => {
      expect(resolvePayoutFailureCode("SOMETHING_NEW")).toBeUndefined();
      expect(resolvePayoutFailureCode("")).toBeUndefined();
      expect(resolvePayoutFailureCode(null as unknown as string)).toBeUndefined();
    });

    it("reports retryability through the helper", () => {
      expect(isRetryablePayoutFailure("INSUFFICIENT_BALANCE")).toBe(true);
      expect(isRetryablePayoutFailure("UNAUTHORIZED")).toBe(false);
      expect(isRetryablePayoutFailure(new Error("network failure"))).toBe(true);
    });

    it("returns a fresh mapping copy that callers cannot use to mutate the registry", () => {
      const first = mapPayoutFailureReason("TIMEOUT");
      const mutated = first as { code: string };
      mutated.code = "UNKNOWN";
      expect(mapPayoutFailureReason("TIMEOUT").code).toBe("TIMEOUT");
    });
  });

  describe("privacy", () => {
    it("does not echo raw error text or payroll data", () => {
      const rawError = new Error(
        "INSUFFICIENT_FUNDS: employee GASECRETEMPLOYEE1234567890 salary 5000000 confidential salary raw-proof-secret"
      );

      const result = mapPayoutFailureReason(rawError);
      const serialized = JSON.stringify(result);

      expect(result.code).toBe("INSUFFICIENT_BALANCE");
      for (const value of SENSITIVE_VALUES) {
        expect(serialized).not.toContain(value);
      }
      expect(result).not.toHaveProperty("cause");
    });

    it("ignores sensitive fields on error-like objects", () => {
      const result = mapPayoutFailureReason({
        code: "INVALID_RECIPIENT",
        recipient: "GASECRETEMPLOYEE1234567890",
        amount: "5000000",
        proof: "raw-proof-secret",
      });

      const serialized = JSON.stringify(result);
      expect(result.code).toBe("INVALID_RECIPIENT");
      for (const value of SENSITIVE_VALUES) {
        expect(serialized).not.toContain(value);
      }
    });
  });
});
