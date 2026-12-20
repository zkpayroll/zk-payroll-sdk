import {
  computeExpectedTreasuryBalance,
  reconcileTreasuryBalance,
} from "../src/treasury/balanceReconciliation";
import type {
  ExpectedTreasuryBalance,
  ObservedTreasuryBalance,
} from "../src/treasury/balanceReconciliation";

function expected(
  asset: string,
  openingBalance: bigint,
  movements: ExpectedTreasuryBalance["movements"] = []
): ExpectedTreasuryBalance {
  return { asset, openingBalance, movements };
}

function observed(asset: string, balance: bigint): ObservedTreasuryBalance {
  return { asset, balance, observedAt: 1_700_000_000_000 };
}

describe("computeExpectedTreasuryBalance", () => {
  it("adds credits and subtracts debits", () => {
    const balance = computeExpectedTreasuryBalance(
      expected("native", 10_000n, [
        { id: "m1", kind: "deposit", amount: 5_000n },
        { id: "m2", kind: "refund", amount: 500n },
        { id: "m3", kind: "release", amount: 1_000n },
        { id: "m4", kind: "payout", amount: 6_000n },
        { id: "m5", kind: "withdrawal", amount: 1_000n },
        { id: "m6", kind: "reserve", amount: 2_500n },
      ])
    );
    expect(balance).toBe(7_000n);
  });

  it("returns the opening balance when there are no movements", () => {
    expect(computeExpectedTreasuryBalance(expected("native", 1_234n))).toBe(1_234n);
  });

  it("does not mutate input movements", () => {
    const movement = { id: "m1", kind: "deposit" as const, amount: 50n };
    const input = expected("native", 100n, [movement]);
    computeExpectedTreasuryBalance(input);
    expect(input.openingBalance).toBe(100n);
    expect(input.movements).toHaveLength(1);
    expect(input.movements[0]).toBe(movement);
  });
});

describe("reconcileTreasuryBalance", () => {
  it("classifies a matching asset", () => {
    const result = reconcileTreasuryBalance({
      expected: [
        expected("native", 10_000n, [{ id: "m1", kind: "payout", amount: 2_500n }]),
      ],
      observed: [observed("native", 7_500n)],
    });

    expect(result.entries).toHaveLength(1);
    expect(result.entries[0]).toMatchObject({
      asset: "native",
      category: "match",
      expectedBalance: 7_500n,
      observedBalance: 7_500n,
      difference: 0n,
    });
    expect(result.counts.match).toBe(1);
    expect(result.isReconciled).toBe(true);
    expect(result.totalExpected).toBe(7_500n);
    expect(result.totalObserved).toBe(7_500n);
  });

  it("classifies a balance mismatch with the expected minus observed difference", () => {
    const result = reconcileTreasuryBalance({
      expected: [expected("native", 10_000n)],
      observed: [observed("native", 9_000n)],
    });

    expect(result.entries[0]).toMatchObject({
      category: "balance_mismatch",
      expectedBalance: 10_000n,
      observedBalance: 9_000n,
      difference: 1_000n,
    });
    expect(result.counts.balance_mismatch).toBe(1);
    expect(result.isReconciled).toBe(false);
  });

  it("reports a negative difference when observed exceeds expected", () => {
    const result = reconcileTreasuryBalance({
      expected: [expected("native", 1_000n)],
      observed: [observed("native", 1_500n)],
    });

    expect(result.entries[0]?.difference).toBe(-500n);
    expect(result.entries[0]?.category).toBe("balance_mismatch");
  });

  it("classifies an expected asset with no observation as missing", () => {
    const result = reconcileTreasuryBalance({
      expected: [expected("native", 1_000n)],
      observed: [],
    });

    expect(result.entries[0]).toMatchObject({
      asset: "native",
      category: "missing_observation",
      expectedBalance: 1_000n,
    });
    expect(result.entries[0]?.observedBalance).toBeUndefined();
    expect(result.isReconciled).toBe(false);
  });

  it("classifies an observed asset with no expectation as unexpected", () => {
    const result = reconcileTreasuryBalance({
      expected: [],
      observed: [observed("USDC", 2_000n)],
    });

    expect(result.entries[0]).toMatchObject({
      asset: "USDC",
      category: "unexpected_observation",
      observedBalance: 2_000n,
    });
    expect(result.totalExpected).toBe(0n);
    expect(result.totalObserved).toBe(2_000n);
    expect(result.isReconciled).toBe(false);
  });

  it("reconciles multiple assets independently and reports counts", () => {
    const result = reconcileTreasuryBalance({
      expected: [
        expected("native", 5_000n, [{ id: "m1", kind: "deposit", amount: 1_000n }]),
        expected("USDC", 3_000n),
        expected("EURC", 2_000n),
      ],
      observed: [
        observed("native", 6_000n),
        observed("USDC", 2_000n),
        observed("BTC", 1_000n),
      ],
    });

    expect(result.counts).toEqual({
      match: 1,
      balance_mismatch: 1,
      missing_observation: 1,
      unexpected_observation: 1,
    });
    expect(result.isReconciled).toBe(false);
    expect(result.totalExpected).toBe(11_000n);
    expect(result.totalObserved).toBe(10_000n);
  });

  it("treats empty input as reconciled with zero totals", () => {
    const result = reconcileTreasuryBalance({ expected: [], observed: [] });

    expect(result.entries).toHaveLength(0);
    expect(result.isReconciled).toBe(true);
    expect(result.totalExpected).toBe(0n);
    expect(result.totalObserved).toBe(0n);
  });

  it("reconciles a zero balance against a zero observation", () => {
    const result = reconcileTreasuryBalance({
      expected: [expected("native", 0n)],
      observed: [observed("native", 0n)],
    });

    expect(result.entries[0]?.category).toBe("match");
    expect(result.isReconciled).toBe(true);
  });

  it("keeps balances and identifiers out of reconciliation reasons", () => {
    const result = reconcileTreasuryBalance({
      expected: [expected("GASSETADDRESS123", 9_876n)],
      observed: [observed("GASSETADDRESS123", 1_234n)],
    });

    const reason = result.entries[0]?.reason ?? "";
    expect(reason).not.toContain("GASSETADDRESS123");
    expect(reason).not.toContain("9876");
    expect(reason).not.toContain("1234");
  });
});
