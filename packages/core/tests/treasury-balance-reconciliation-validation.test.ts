import {
  assertTreasuryBalanceReconciliationInput,
  TreasuryBalanceReconciliationError,
  validateTreasuryBalanceReconciliationInput,
} from "../src/treasury/balanceReconciliationValidation";
import { reconcileTreasuryBalance } from "../src/treasury/balanceReconciliation";

const validInput = {
  expected: [
    {
      asset: "native",
      openingBalance: 1_000n,
      movements: [{ id: "m1", kind: "deposit" as const, amount: 100n }],
    },
  ],
  observed: [{ asset: "native", balance: 1_100n, ledger: 42, observedAt: 1_700_000_000_000 }],
};

describe("validateTreasuryBalanceReconciliationInput", () => {
  it("accepts valid input with no issues", () => {
    expect(validateTreasuryBalanceReconciliationInput(validInput)).toEqual([]);
    expect(() => assertTreasuryBalanceReconciliationInput(validInput)).not.toThrow();
  });

  it("accepts empty expected and observed lists", () => {
    expect(validateTreasuryBalanceReconciliationInput({ expected: [], observed: [] })).toEqual([]);
  });

  it.each([
    ["null input", null, "MISSING_INPUT"],
    ["non-object input", "treasury", "MISSING_INPUT"],
    ["array input", [], "MISSING_INPUT"],
    ["missing expected list", { observed: [] }, "INVALID_EXPECTED_LIST"],
    ["missing observed list", { expected: [] }, "INVALID_OBSERVED_LIST"],
    ["non-object expected entry", { expected: [null], observed: [] }, "INVALID_EXPECTED_ENTRY"],
    ["non-object observed entry", { expected: [], observed: [null] }, "INVALID_OBSERVED_ENTRY"],
    [
      "blank expected asset",
      { expected: [{ asset: "  ", openingBalance: 0n, movements: [] }], observed: [] },
      "INVALID_ASSET",
    ],
    [
      "blank observed asset",
      { expected: [], observed: [{ asset: "", balance: 0n }] },
      "INVALID_ASSET",
    ],
    [
      "negative opening balance",
      { expected: [{ asset: "native", openingBalance: -1n, movements: [] }], observed: [] },
      "INVALID_OPENING_BALANCE",
    ],
    [
      "non-bigint opening balance",
      { expected: [{ asset: "native", openingBalance: 1, movements: [] }], observed: [] },
      "INVALID_OPENING_BALANCE",
    ],
    [
      "non-array movements",
      { expected: [{ asset: "native", openingBalance: 0n, movements: {} }], observed: [] },
      "INVALID_MOVEMENTS",
    ],
    [
      "non-object movement",
      {
        expected: [{ asset: "native", openingBalance: 0n, movements: ["deposit"] }],
        observed: [],
      },
      "INVALID_MOVEMENT",
    ],
    [
      "blank movement id",
      {
        expected: [
          { asset: "native", openingBalance: 0n, movements: [{ id: " ", kind: "deposit", amount: 1n }] },
        ],
        observed: [],
      },
      "INVALID_MOVEMENT_ID",
    ],
    [
      "unknown movement kind",
      {
        expected: [
          { asset: "native", openingBalance: 0n, movements: [{ id: "m1", kind: "burn", amount: 1n }] },
        ],
        observed: [],
      },
      "INVALID_MOVEMENT_KIND",
    ],
    [
      "negative movement amount",
      {
        expected: [
          {
            asset: "native",
            openingBalance: 0n,
            movements: [{ id: "m1", kind: "deposit", amount: -1n }],
          },
        ],
        observed: [],
      },
      "INVALID_MOVEMENT_AMOUNT",
    ],
    [
      "negative observed balance",
      { expected: [], observed: [{ asset: "native", balance: -1n }] },
      "INVALID_OBSERVED_BALANCE",
    ],
    [
      "negative observed ledger",
      { expected: [], observed: [{ asset: "native", balance: 0n, ledger: -1 }] },
      "INVALID_LEDGER",
    ],
    [
      "non-integer observed ledger",
      { expected: [], observed: [{ asset: "native", balance: 0n, ledger: 1.5 }] },
      "INVALID_LEDGER",
    ],
    [
      "invalid observed timestamp",
      { expected: [], observed: [{ asset: "native", balance: 0n, observedAt: Number.NaN }] },
      "INVALID_OBSERVED_AT",
    ],
    [
      "negative observed timestamp",
      { expected: [], observed: [{ asset: "native", balance: 0n, observedAt: -1 }] },
      "INVALID_OBSERVED_AT",
    ],
    [
      "duplicate expected asset",
      {
        expected: [
          { asset: "native", openingBalance: 0n, movements: [] },
          { asset: "native", openingBalance: 1n, movements: [] },
        ],
        observed: [],
      },
      "DUPLICATE_EXPECTED_ASSET",
    ],
    [
      "duplicate observed asset",
      {
        expected: [],
        observed: [
          { asset: "native", balance: 0n },
          { asset: "native", balance: 1n },
        ],
      },
      "DUPLICATE_OBSERVED_ASSET",
    ],
  ])("rejects %s with %s", (_label, input, expectedCode) => {
    const issues = validateTreasuryBalanceReconciliationInput(input);
    expect(issues.map((issue) => issue.code)).toContain(expectedCode);
  });

  it("collects all issues for a malformed entry without throwing", () => {
    const issues = validateTreasuryBalanceReconciliationInput({
      expected: [
        {
          asset: "",
          openingBalance: -5n,
          movements: [{ id: "", kind: "burn", amount: -1n }],
        },
      ],
      observed: [{ asset: "", balance: -2n, ledger: -1, observedAt: -1 }],
    });
    expect(issues.length).toBeGreaterThan(5);
  });

  it("throws a typed error with issues and remediation on valid-shaped but invalid input", () => {
    let caught: unknown;
    try {
      assertTreasuryBalanceReconciliationInput({
        expected: [{ asset: "native", openingBalance: -1n, movements: [] }],
        observed: [],
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(TreasuryBalanceReconciliationError);
    const error = caught as TreasuryBalanceReconciliationError;
    expect(error.code).toBe("ERR_TREASURY_BALANCE_RECONCILIATION_INVALID");
    expect(error.issues.some((issue) => issue.code === "INVALID_OPENING_BALANCE")).toBe(true);
    expect(error.remediation.length).toBeGreaterThan(0);
  });

  it("keeps asset identifiers, movement ids, and balances out of error output", () => {
    let caught: unknown;
    try {
      assertTreasuryBalanceReconciliationInput({
        expected: [
          {
            asset: "GASSETADDRESS123",
            openingBalance: -9_876n,
            movements: [{ id: "SECRET-MOVEMENT-ID", kind: "burn", amount: -4_321n }],
          },
        ],
        observed: [],
      });
    } catch (error) {
      caught = error;
    }
    const error = caught as TreasuryBalanceReconciliationError;
    const serialized = JSON.stringify({
      message: error.message,
      issues: error.issues,
      context: error.context,
    });
    expect(serialized).not.toContain("GASSETADDRESS123");
    expect(serialized).not.toContain("SECRET-MOVEMENT-ID");
    expect(serialized).not.toContain("9876");
    expect(serialized).not.toContain("4321");
  });

  it("makes reconcileTreasuryBalance fail closed on invalid input", () => {
    expect(() =>
      reconcileTreasuryBalance({
        expected: [{ asset: "native", openingBalance: 0n, movements: [] }],
        observed: [{ asset: "native", balance: -1n }],
      })
    ).toThrow(TreasuryBalanceReconciliationError);
  });
});
