# Treasury Balance Reconciliation (#1152, #1153, #1154)

`reconcileTreasuryBalance()` compares client-side expected treasury balances
against independently observed on-chain balances, one asset at a time. It
answers one question: does the balance we expect after recorded movements
match the balance the chain reports?

## Usage

```ts
import { reconcileTreasuryBalance } from "@zk-payroll/core";
import type { TreasuryBalanceReconciliationInput } from "@zk-payroll/core";

const input: TreasuryBalanceReconciliationInput = {
  expected: [
    {
      asset: "native",
      openingBalance: 100_000n,
      movements: [
        { id: "m1", kind: "deposit", amount: 25_000n },
        { id: "m2", kind: "payout", amount: 10_000n },
      ],
    },
  ],
  observed: [
    { asset: "native", balance: 115_000n, ledger: 123_456, observedAt: Date.now() },
  ],
};

const result = reconcileTreasuryBalance(input);

if (!result.isReconciled) {
  for (const entry of result.entries) {
    console.warn(entry.asset, entry.category, entry.reason);
  }
}
```

## Expected balance calculation

The expected balance is computed per asset from `openingBalance` plus
movements, in order:

| Movement kind | Effect on balance |
| --- | --- |
| `deposit`, `refund`, `release` | Credit (`+ amount`) |
| `payout`, `withdrawal`, `reserve` | Debit (`- amount`) |

`computeExpectedTreasuryBalance(expected)` exposes this calculation on its
own. Amounts are non-negative `bigint` values in base units. Inputs are never
mutated.

## Reconciliation categories

| Category | Meaning |
| --- | --- |
| `match` | Expected and observed balances for the asset are equal |
| `balance_mismatch` | Both sides exist, but the balances differ |
| `missing_observation` | An expected asset has no observed balance |
| `unexpected_observation` | An observed asset has no expected balance record |

Matching is by asset identifier. `isReconciled` is `true` only when every
entry is `match`; an empty input is reconciled with zero totals.

Each entry reports `asset`, `category`, `reason`, and, where available,
`expectedBalance`, `observedBalance`, and `difference`
(`expectedBalance - observedBalance`). The result also includes per-category
`counts`, `totalExpected`, `totalObserved`, and `generatedAt`.

Reconciliation reasons are generic and never echo asset identifiers, movement
identifiers, or balances, so results can be logged safely.

## Validation

`validateTreasuryBalanceReconciliationInput(input)` collects every issue
without throwing and returns typed issues. `assertTreasuryBalanceReconciliationInput(input)`
throws `TreasuryBalanceReconciliationError` with code
`ERR_TREASURY_BALANCE_RECONCILIATION_INVALID` when issues exist.
`reconcileTreasuryBalance()` calls the assertion first, so invalid input fails
closed before any comparison runs.

Validation rejects:

- non-object input, or missing/non-array `expected` or `observed` lists;
- non-object entries, blank asset identifiers, and duplicate assets in either list;
- non-`bigint` or negative opening balances, observed balances, and movement amounts;
- non-array movements, non-object movements, blank movement ids, and unknown movement kinds;
- negative or non-integer `ledger` values and negative or non-finite `observedAt` values.

Error messages, issue paths, and context never include asset identifiers,
movement identifiers, or balance values. `TreasuryBalanceReconciliationError`
exposes only the typed `issues`, a static `message`, a safe `remediation`, and
the stable `code`.
