# Namespace payroll run identifiers by employer (#840)

## Summary

Payroll run identifiers can now be scoped to the employer that owns them. Run IDs generated for an employer use the format `run_emp_<16 hex namespace>_<64 hex run>`, where the namespace is a deterministic, domain-separated SHA-256 digest of the normalized employer identifier. This prevents two employers from colliding in caches, recovery state, audit lookups or correlation records even when they use the same run hex, while keeping legacy unscoped `run_<64 hex>` identifiers valid.

Closes #840.

## Why this matters

Previously `RunIdentifier.generate()` produced a global random `run_<64 hex>` token with no employer ownership. A run identifier stored or looked up by an operator could be shared across employer contexts, which risks cross-employer state collisions and incorrect payroll decisions. Namespacing run identifiers by employer fixes this at the SDK layer and keeps employer addresses and payroll data out of identifiers, logs and error messages.

## Changes

### Core run identifier helpers — `packages/core/src/core/run-identifier.ts`

- **`RunIdentifier.generate(employer?)`** — returns the legacy `run_<64 hex>` format when no employer is supplied. When an employer is supplied, returns `run_emp_<16 hex>_<64 hex>`.
- **`RunIdentifier.generateForEmployer(employer)`** — always generates an employer-scoped run identifier and rejects invalid employer input.
- **`deriveEmployerNamespace(employer)`** — validates the employer identifier (bounded 1–128 characters, no control characters, trimmed) and returns the deterministic `emp_<16 hex>` namespace. The raw employer value is never echoed in errors.
- **`scopeRunIdToEmployer(runId, employer)`** — namespaces legacy prefixed, bare-hex or already-scoped run IDs. Idempotent for the owning employer; rejects IDs scoped to another employer with `RUN_ID_EMPLOYER_MISMATCH`.
- **`normalizeRunIdForEmployer(runId, employer)`** — strict lookup helper that requires an employer-scoped ID, rejects legacy IDs with `RUN_ID_NOT_SCOPED` and other-employer IDs with `RUN_ID_EMPLOYER_MISMATCH`.
- **`normalizeRunId(runId)`** — now accepts scoped IDs, preserving the namespace while trimming whitespace and lowercasing hex.
- **`parseRunIdentifier(runId)`** — exposes the canonical ID, run hex and optional employer namespace.
- **`isRunIdScopedToEmployer(runId, employer)`** — boolean check that never throws.
- **`RunIdentifier.generateCorrelationId(runId, operation)`** — keeps the bounded `corr_<64 hex>_<8 hex>` format. Legacy run IDs produce the same correlation IDs as before; scoped run IDs hash the canonical scoped ID into the 64-hex component so correlations stay isolated per employer namespace.
- Fixed operation validation to reject control characters before trimming (for example a trailing newline) while still trimming harmless surrounding whitespace.

### Typed identifier validation — `packages/core/src/identifiers/`

- `validatePayrollRunId()` accepts employer-scoped IDs and reports `format: "employer_scoped"`.
- New `employer` validation option requires the ID to match that employer:
  - unscoped IDs → `RUN_ID_EMPLOYER_SCOPE_REQUIRED`
  - other-employer IDs → `RUN_ID_EMPLOYER_MISMATCH`
  - invalid employer option → `RUN_ID_EMPLOYER_INVALID`
- New privacy-preserving error codes and messages in `PayrollRunIdentifierErrorCode`; none interpolate the rejected employer address, run ID or payroll data.
- `assertValidPayrollRunId()` records only safe boolean/length context (`hasEmployerScope`).
- Empty/whitespace-only inputs now consistently return `RUN_ID_EMPTY` before control-character checks.

### Documentation

- Added an "Employer namespacing" section, format table entries, error codes and compatibility notes to `packages/core/docs/payroll-run-identifiers.md`.
- Updated the request identifier section in `README.md` with scoped generation and migration examples.

### Tests — `packages/core/tests/employer-run-identifiers.test.ts`

Covers:

- **Success**: scoped generation format, deterministic namespace, same run hex isolated across two employers, idempotent scoping, mixed-case normalization, scoped/legacy correlation IDs, strict normalization.
- **Rejection and privacy**: invalid employer types/empties/oversized/control-character inputs, cross-employer rejection, legacy rejection in strict mode, malformed scope/run-hex rejection, guarantee that errors do not echo employer addresses or salary secrets.
- **Boundaries**: 128/129-character employer limit, exact 16-hex scope and 64-hex run lengths, `maxLength` boundary on scoped IDs, typed validation with the `employer` option and lowercase enforcement.

## Usage

```typescript
import {
  RunIdentifier,
  scopeRunIdToEmployer,
  normalizeRunIdForEmployer,
} from "@zk-payroll/core";

// New run, namespaced to the employer
const runId = RunIdentifier.generate(employer); // run_emp_<16 hex>_<64 hex>

// Migrate an existing legacy run ID
const scoped = scopeRunIdToEmployer(legacyRunId, employer);

// Strict lookup (rejects unscoped or other-employer IDs)
const canonical = normalizeRunIdForEmployer(scoped, employer);

// Correlated request token
const correlationId = RunIdentifier.generateCorrelationId(runId, "private_pay");
```

## Compatibility

- Existing legacy `run_<64 hex>` identifiers remain valid; no format migration is required.
- `RunIdentifier.generate()` without an argument returns the legacy format.
- Legacy correlation IDs are unchanged; scoped correlation IDs stay within the existing `corr_<64 hex>_<8 hex>` format.
- New APIs and validation options are additive.

## QA

- Focused suites: `run-identifier`, `run-identifier-boundaries`, `payroll-run-identifiers`, `request-id` and new `employer-run-identifiers` — 69 tests pass.
- ESLint on all changed TypeScript files — clean.
- TypeScript check on changed modules — no errors in changed files. The repository has unrelated pre-existing type errors in other modules.
- Branch `fix/840-namespace-run-identifiers-by-employer` is based on `dev`; no merge conflicts with `origin/dev`.
