/**
 * Treasury balance reconciliation (#1152).
 *
 * Compares an expected treasury balance, derived from an opening balance and
 * an ordered list of balance movements, against independently observed
 * on-chain balances. Each asset is reconciled separately and classified as
 * matching, mismatching, missing an observation, or observed without an
 * expectation.
 *
 * Movement semantics (all amounts are non-negative base units):
 * - Credits: `deposit`, `refund`, `release`
 * - Debits: `payout`, `withdrawal`, `reserve`
 *
 * Reasons never include balances, asset identifiers, or movement identifiers,
 * so reconciliation output can be logged without leaking sensitive data.
 */

import { assertTreasuryBalanceReconciliationInput } from "./balanceReconciliationValidation";

/** A movement that changes the expected treasury balance. */
export type TreasuryBalanceMovementKind =
  | "deposit"
  | "refund"
  | "release"
  | "payout"
  | "withdrawal"
  | "reserve";

/** A single balance movement within an expected treasury balance record. */
export interface TreasuryBalanceMovement {
  /** Stable identifier of the movement. */
  readonly id: string;
  /** Kind of movement. Credits increase the balance; debits decrease it. */
  readonly kind: TreasuryBalanceMovementKind;
  /** Non-negative movement amount in base units. */
  readonly amount: bigint;
}

/** Client-side expected treasury balance for one asset. */
export interface ExpectedTreasuryBalance {
  /** Asset identifier (for example `"native"` or a token contract address). */
  readonly asset: string;
  /** Opening balance before any of the movements, in base units. */
  readonly openingBalance: bigint;
  /** Movements applied to the opening balance, in order. */
  readonly movements: readonly TreasuryBalanceMovement[];
}

/** Independently observed on-chain treasury balance for one asset. */
export interface ObservedTreasuryBalance {
  /** Asset identifier. Must match the corresponding expected asset. */
  readonly asset: string;
  /** Observed balance in base units. */
  readonly balance: bigint;
  /** Optional ledger sequence the observation was taken at. */
  readonly ledger?: number;
  /** Optional epoch-millisecond timestamp of the observation. */
  readonly observedAt?: number;
}

/** Input to `reconcileTreasuryBalance`. */
export interface TreasuryBalanceReconciliationInput {
  readonly expected: readonly ExpectedTreasuryBalance[];
  readonly observed: readonly ObservedTreasuryBalance[];
}

/** Classification of one asset's expected-vs-observed balance comparison. */
export type TreasuryBalanceReconciliationCategory =
  | "match"
  | "balance_mismatch"
  | "missing_observation"
  | "unexpected_observation";

/** Reconciliation entry for one asset. */
export interface TreasuryBalanceReconciliationEntry {
  readonly asset: string;
  readonly category: TreasuryBalanceReconciliationCategory;
  readonly expectedBalance?: bigint;
  readonly observedBalance?: bigint;
  /** Expected minus observed, present when both sides exist. */
  readonly difference?: bigint;
  /** Human-readable explanation with no balances or identifiers echoed. */
  readonly reason: string;
}

/** Full result of reconciling expected and observed treasury balances. */
export interface TreasuryBalanceReconciliationResult {
  readonly entries: readonly TreasuryBalanceReconciliationEntry[];
  readonly counts: Readonly<Record<TreasuryBalanceReconciliationCategory, number>>;
  /** True only when every entry is a `match`. */
  readonly isReconciled: boolean;
  readonly totalExpected: bigint;
  readonly totalObserved: bigint;
  readonly generatedAt: number;
}

const CATEGORIES: readonly TreasuryBalanceReconciliationCategory[] = [
  "match",
  "balance_mismatch",
  "missing_observation",
  "unexpected_observation",
];

const CREDIT_KINDS: ReadonlySet<TreasuryBalanceMovementKind> = new Set([
  "deposit",
  "refund",
  "release",
]);

/**
 * Computes the expected balance for one asset from its opening balance and
 * movements. Does not mutate the input.
 */
export function computeExpectedTreasuryBalance(expected: ExpectedTreasuryBalance): bigint {
  let balance = expected.openingBalance;
  for (const movement of expected.movements) {
    balance += CREDIT_KINDS.has(movement.kind) ? movement.amount : -movement.amount;
  }
  return balance;
}

/**
 * Reconciles expected treasury balances against observed on-chain balances.
 *
 * Matching is by asset identifier. Every expected asset without a matching
 * observation is classified as `missing_observation`; every observed asset
 * without an expectation is classified as `unexpected_observation`.
 */
export function reconcileTreasuryBalance(
  input: TreasuryBalanceReconciliationInput
): TreasuryBalanceReconciliationResult {
  assertTreasuryBalanceReconciliationInput(input);
  const entries: TreasuryBalanceReconciliationEntry[] = [];

  const observedByAsset = new Map<string, ObservedTreasuryBalance>();
  for (const observed of input.observed) {
    if (!observedByAsset.has(observed.asset)) {
      observedByAsset.set(observed.asset, observed);
    }
  }

  const expectedAssets = new Set<string>();
  let totalExpected = 0n;

  for (const expected of input.expected) {
    if (expectedAssets.has(expected.asset)) continue;
    expectedAssets.add(expected.asset);

    const expectedBalance = computeExpectedTreasuryBalance(expected);
    totalExpected += expectedBalance;

    const observed = observedByAsset.get(expected.asset);
    if (!observed) {
      entries.push({
        asset: expected.asset,
        category: "missing_observation",
        expectedBalance,
        reason: "No observed treasury balance was provided for this asset.",
      });
      continue;
    }

    const difference = expectedBalance - observed.balance;
    if (difference === 0n) {
      entries.push({
        asset: expected.asset,
        category: "match",
        expectedBalance,
        observedBalance: observed.balance,
        difference,
        reason: "Expected and observed treasury balances agree.",
      });
    } else {
      entries.push({
        asset: expected.asset,
        category: "balance_mismatch",
        expectedBalance,
        observedBalance: observed.balance,
        difference,
        reason: "Observed treasury balance differs from the expected balance.",
      });
    }
  }

  let totalObserved = 0n;
  const seenObserved = new Set<string>();
  for (const observed of input.observed) {
    totalObserved += observed.balance;
    if (seenObserved.has(observed.asset)) continue;
    seenObserved.add(observed.asset);

    if (!expectedAssets.has(observed.asset)) {
      entries.push({
        asset: observed.asset,
        category: "unexpected_observation",
        observedBalance: observed.balance,
        reason: "Observed treasury balance has no corresponding expected record.",
      });
    }
  }

  const counts = Object.fromEntries(CATEGORIES.map((category) => [category, 0])) as Record<
    TreasuryBalanceReconciliationCategory,
    number
  >;
  for (const entry of entries) {
    counts[entry.category] += 1;
  }

  const isReconciled = entries.every((entry) => entry.category === "match");

  return {
    entries,
    counts,
    isReconciled,
    totalExpected,
    totalObserved,
    generatedAt: Date.now(),
  };
}
