# Salary Commitment Errors

Typed error support for salary commitment flows lives in `packages/core/src/proofs/salaryCommitmentErrors.ts`.

## Error type

`SalaryCommitmentError` extends `ZkPayrollError` and exposes:

- `code` / `salaryCommitmentCode`: stable machine-readable code.
- `retryable`: whether the caller may retry safely.
- `context`: sanitized diagnostic fields only.

## Stable codes

- `SALARY_COMMITMENT_INVALID_REQUEST`
- `SALARY_COMMITMENT_HASH_INVALID`
- `SALARY_COMMITMENT_NOT_FOUND`
- `DUPLICATE_SALARY_COMMITMENT`
- `SALARY_COMMITMENT_VERSION_UNSUPPORTED`
- `SALARY_COMMITMENT_VERSION_MISMATCH`
- `SALARY_COMMITMENT_VERSION_HEADER_MISSING`
- `SALARY_COMMITMENT_SNAPSHOT_NOT_FOUND`
- `SALARY_COMMITMENT_SNAPSHOT_NOT_ACTIVE`
- `SALARY_COMMITMENT_STALE_REVISION`
- `SALARY_COMMITMENT_STATE_INTEGRITY_COMPROMISED`
- `SALARY_COMMITMENT_CONTRACT_REJECTED`

Version-related codes reuse the existing salary commitment version state codes so callers can handle version failures consistently.

## Privacy

Error messages and context never include salary amounts, employee identifiers, addresses, commitment preimages, nullifiers, or raw commitment digests. Validation failures report only safe fields (for example `field` or `operation`).

## Usage

```ts
import {
  SalaryCommitmentClient,
  SalaryCommitmentError,
  isSalaryCommitmentError,
  mapSalaryCommitmentError,
} from "@zkpayroll/sdk";

try {
  await client.commit(request, signer);
} catch (error) {
  if (isSalaryCommitmentError(error)) {
    console.error(error.code);
  }
  throw mapSalaryCommitmentError(error, { operation: "commit" });
}
```
