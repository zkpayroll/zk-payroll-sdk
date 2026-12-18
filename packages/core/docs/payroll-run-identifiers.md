# Payroll run identifiers

`RunIdentifier` produces the opaque correlation tokens used to group one
payroll session across submission, polling, events, error messages, network
timing records and outbound HTTP requests.

Import it from the package root:

```typescript
import { RunIdentifier, normalizeRunId } from "@zk-payroll/core";

const runId = RunIdentifier.generate(); // run_<64 lowercase hex chars>
const requestId = RunIdentifier.generateCorrelationId(runId, "private_pay");
const retryId = RunIdentifier.generateRequestId("private_pay", {
  payrollId: "pr_123",
  amount: "5000000000",
});
```

## Employer namespacing

Payroll runs can be scoped to the employer that owns them so two employers can
never collide in caches, recovery state or audit lookups, even when they use
the same random run hex.

```typescript
import {
  RunIdentifier,
  deriveEmployerNamespace,
  scopeRunIdToEmployer,
  normalizeRunIdForEmployer,
} from "@zk-payroll/core";

// Generate a fresh run namespaced to the employer.
const runId = RunIdentifier.generate(employer); // run_emp_<16 hex>_<64 hex>
// Equivalent: RunIdentifier.generateForEmployer(employer)

// Namespace an existing legacy run ID (migration helper).
const scoped = scopeRunIdToEmployer(legacyRunId, employer);

// Strict lookup: reject legacy or other-employer run IDs.
const canonical = normalizeRunIdForEmployer(scoped, employer);
```

- The employer namespace is `emp_` plus 16 lowercase hex characters from a
  domain-separated SHA-256 digest of the trimmed employer identifier. The raw
  employer address is never embedded in the run ID or in error messages.
- `RunIdentifier.generate()` with no argument keeps returning the legacy
  `run_<64 hex>` format. Passing an employer switches to the scoped format.
- `scopeRunIdToEmployer(runId, employer)` accepts legacy `run_<hex>`, bare hex
  and already-scoped IDs. It is idempotent for the owning employer and rejects
  IDs scoped to a different employer with `RUN_ID_EMPLOYER_MISMATCH`.
- `normalizeRunIdForEmployer(runId, employer)` requires an employer-scoped ID
  and rejects legacy IDs with `RUN_ID_NOT_SCOPED` and other-employer IDs with
  `RUN_ID_EMPLOYER_MISMATCH`.
- `isRunIdScopedToEmployer(runId, employer)` returns a boolean and never throws.
- `deriveEmployerNamespace(employer)` returns the deterministic `emp_<16 hex>`
  namespace. `parseRunIdentifier(runId)` exposes the canonical ID, run hex and
  optional namespace.
- Correlation IDs derived from scoped runs remain in the bounded
  `corr_<64 hex>_<8 hex>` format and are isolated per employer namespace.
- Typed validation accepts scoped IDs (`format: "employer_scoped"`) and an
  optional `employer` option rejects unscoped (`RUN_ID_EMPLOYER_SCOPE_REQUIRED`)
  and other-employer (`RUN_ID_EMPLOYER_MISMATCH`) run IDs.

## Formats and invariants

| ID | Format | Stability |
| --- | --- | --- |
| Run ID | `run_` + 64 hexadecimal characters | Random per session; safe to reuse across operations in that session |
| Scoped run ID | `run_emp_` + 16 hex namespace + `_` + 64 hex | Random per session; namespace is deterministic per employer |
| Request ID | `req_` + 64 lowercase hex characters | Deterministic: same operation + parameters produce the same ID |
| Correlation ID | `corr_` + 64 hex + `_` + 8 lowercase hex characters | Deterministic for a (run, operation) pair |

- All IDs are opaque tokens. They carry no employee names, addresses,
  salaries or amounts.
- A run ID is a **session** identifier, not an idempotency key. Use a request
  ID for retry correlation and a domain-specific nonce/idempotency key for
  "process once" guarantees.
- `isValid`, `isValidRequestId` and `isValidCorrelationId` only accept exact
  formats; they never coerce non-string inputs.
- Operation names are trimmed and limited to 1–128 printable characters, so
  free-form or control-character payloads cannot become tokens or log
  injection vectors.

## Canonical state handling

State and cache keys should use the canonical form returned by
`normalizeRunId()` (or `RunIdentifier.normalizeRunId()`):

- both `run_<hex>` and bare `<hex>` are accepted;
- whitespace is trimmed;
- hex letters are lowercased;
- malformed values are rejected rather than silently stored.

```typescript
const key = `payroll:run:${normalizeRunId(storedRunId)}`;
```

This prevents the same run from occupying multiple state entries because one
caller saved the prefixed form and another saved bare hex, or because hex
casing differed. `RunIdentifier.generateCorrelationId()` normalizes its run
ID argument before hashing, so equivalent inputs always yield the same
correlation ID.

## Failure behavior

Validation failures throw a `ValidationError` with a stable code and never
echo the rejected value:

| Code | Cause |
| --- | --- |
| `INVALID_RUN_ID` | Run ID is not a string, or is not 64 hex characters (optionally prefixed with `run_` or employer-scoped with `run_emp_<16 hex>_`) |
| `INVALID_EMPLOYER_ID` | Employer identifier is not a bounded non-empty string, or contains control characters |
| `RUN_ID_NOT_SCOPED` | Strict employer lookup received a legacy unscoped run ID |
| `RUN_ID_EMPLOYER_MISMATCH` | Scoped run ID belongs to a different employer namespace |
| `INVALID_OPERATION` | Operation name is empty, non-string, longer than 128 characters, or contains control characters |
| `INVALID_REQUEST_PARAMS` | Request parameters are not a plain object, contain a circular reference, contain an unsupported numeric value, or exceed the depth (32) / size (1000 values) limits |

Examples of actionable, value-free messages:

> Invalid runId: expected 'run_' followed by 64 hexadecimal characters (or
> the bare hex form).

> Request parameters must not contain circular references.

Because messages never include the input, a malformed payload that happened
to contain payroll data cannot leak into logs or telemetry. Callers that only
need a boolean check should use `isValid`/`isValidRequestId`/
`isValidCorrelationId` instead of catching errors.

## Compatibility notes

- Legacy unscoped run IDs (`run_<64 hex>`) stay valid and keep their previous
  string format and deterministic request IDs; no format migration is required.
- Employer-scoped run IDs (`run_emp_<16 hex>_<64 hex>`) are additive. Use
  `scopeRunIdToEmployer()` or `RunIdentifier.generate(employer)` to adopt them.
- Empty/whitespace operation names and unsupported parameter graphs now throw
  instead of producing an ID or a raw `RangeError`/`TypeError`.
- A correlation ID derived from mixed-case or bare-hex run IDs is now
  canonicalized to lowercase. Consumers that compared correlation IDs as raw
  strings should normalize stored values with `normalizeRunId()` first.

See also [Request identifier propagation](../../README.md#request-identifier-propagation).
