# Payout Failure Reason Mapping (#1156)

`packages/core/src/payroll/payoutFailureReasonMapping.ts` converts raw payout
failure codes, errors, and messages into stable, privacy-safe diagnostics.

## Public API

```ts
import {
  mapPayoutFailureReason,
  resolvePayoutFailureCode,
  isRetryablePayoutFailure,
  PAYOUT_FAILURE_REASON_ALIASES,
} from "@zk-payroll/core";

const reason = mapPayoutFailureReason(error);
reason.code;         // e.g. "INSUFFICIENT_BALANCE"
reason.retryable;    // true
reason.message;      // static, privacy-safe explanation
reason.action;       // recommended next step
reason.retryAfterMs; // suggested backoff, when retryable
```

- `mapPayoutFailureReason(input)` accepts a raw code string, an `Error`, or an
  object with `code`, `errorCode`, `reasonCode`, `failureCode`, or
  `diagnostics.code`.
- `resolvePayoutFailureCode(rawCode)` maps a known raw code or alias to a
  canonical `PayoutFailureCode`. It returns `undefined` for unknown codes.
- `isRetryablePayoutFailure(input)` returns whether the mapped failure is
  retryable.
- `PayoutFailureCode` is re-exported from `PaymentExecutorClient` for existing
  callers.

## Canonical codes and behavior

| Code                    | Retryable | Suggested backoff | Meaning                         |
| ----------------------- | --------- | ----------------- | ------------------------------- |
| `INSUFFICIENT_BALANCE`  | Yes       | 5000 ms           | Source account lacks balance.   |
| `INSUFFICIENT_ALLOWANCE`| Yes       | 5000 ms           | Token allowance is too low.     |
| `UNAUTHORIZED`          | No        | —                 | Signer is not authorized.       |
| `INVALID_RECIPIENT`     | No        | —                 | Recipient or asset is invalid.  |
| `INVALID_AMOUNT`        | No        | —                 | Amount is zero, negative, etc.  |
| `PRECISION_LOSS`        | No        | —                 | Amount is not representable.    |
| `CONTRACT_REJECTED`     | No        | —                 | Contract rejected or reverted.  |
| `NETWORK_ERROR`         | Yes       | 3000 ms           | Network or RPC failure.         |
| `TIMEOUT`               | Yes       | 2000 ms           | Transaction timed out.          |
| `TRANSIENT_FAILED`      | No        | —                 | Fallback for unknown failures.  |
| `UNKNOWN`               | No        | —                 | Explicit unknown classification.|

Recognized aliases include `INSUFFICIENT_FUNDS`, `CONTRACT_REVERTED`,
`RPC_TIMEOUT`, `ZERO_AMOUNT`, and `TIMED_OUT`. Message-based matching covers
common cases when no known code is present.

## Privacy guarantees

- Mapped diagnostics contain only static messages, actions, and stable codes.
- Raw error text, salary amounts, employee identifiers, recipient addresses,
  proofs, and payroll payloads are never copied into the mapping result.
- `PaymentExecutorClient.diagnoseExecutionFailure()` now uses this mapping and
  no longer attaches raw error text as `cause`.

## Tests

Focused coverage lives in
`packages/core/tests/payroll/payout-failure-reason-mapping.test.ts`.
