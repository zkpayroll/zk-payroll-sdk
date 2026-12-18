# Auditor Access Scope Validation (#1168, #1170)

## Overview

Auditor access scope validation guards the boundary where raw grant descriptors — arriving
from contract events, admin tooling, and compliance spreadsheets — are handed to the
SDK's scope reader. Malformed inputs are caught before they reach resolution logic, every
invalid field is reported in a single structured result, and all messages are safe to log
verbatim.

This guide covers:

- [Why scope validation exists separately from scope reading](#why-separate-validation)
- [Scope model: what is an auditor access scope?](#scope-model)
- [API surface](#api-surface)
- [Validation rules](#validation-rules)
- [Privacy contract](#privacy-contract)
- [Error codes and messages](#error-codes-and-messages)
- [Usage patterns](#usage-patterns)

---

## Why separate validation

`readEffectiveAuditGrantScope` resolves lifecycle state and folds grants into an effective
scope. It validates inputs and throws a `ValidationError` on the first problem. That is
intentional for the reader: a single wrong grant should not silently produce a misleading
report.

However, service boundaries and admin forms need something different:

- **Accumulate all failures.** A form cannot ask the user to fix one field at a time.
- **Structured issues.** An API needs machine-readable codes, field paths, and stable
  messages so the caller can map them onto a specific UI control.
- **Earlier gate.** A batch pipeline that accepts grant descriptors over the network should
  reject the entire batch before any resolution happens.

`validateAuditGrantScope` and `assertValidAuditGrantScope` fill that gap.

---

## Scope model

An auditor access scope describes the breadth of a view-key grant on the ZK Payroll
contract. Two scopes are defined, ordered from narrowest to widest:

| Scope | Permitted access |
| :--- | :--- |
| `"read-only"` | Read committed payroll proofs and reconciliation receipts. Cannot request new view keys. |
| `"full-audit"` | All `"read-only"` permissions plus the ability to request further view-key grants for delegated audit. |

The *effective* scope for an auditor is the widest scope among their grants that are
**active** at the reference time. A lapsed or revoked grant never contributes to the
effective scope, even if it carried a wider permission.

---

## API surface

All exports are available from `@zk-payroll/core` and from the internal path
`packages/core/src/audit/grantScopeValidation`.

### `validateAuditGrantScope(grants)`

Validates an array of raw grant descriptors without throwing. Returns a discriminated union:

```ts
type AuditGrantScopeValidationResult =
  | { isValid: true;  issues: readonly [] }
  | { isValid: false; issues: readonly AuditGrantScopeIssue[] };
```

Every issue carries:
- `code` — a stable `AuditGrantScopeValidationErrorCode`.
- `field` — dot-notation path to the failing field, e.g. `grants[2].scope`.
- `message` — a privacy-safe, human-readable explanation.

### `assertValidAuditGrantScope(grants)`

Validates the same input but throws `AuditGrantScopeValidationError` when any grant is
malformed. The error's `issues` array mirrors the failing result from
`validateAuditGrantScope`.

### `AuditGrantScopeValidationError`

Extends `ZkPayrollError`. Can be caught with `instanceof ZkPayrollError` at the top of an
error boundary, or specifically with `instanceof AuditGrantScopeValidationError`.

```ts
error.issues       // readonly AuditGrantScopeIssue[]
error.code         // "AUDIT_GRANT_SCOPE_VALIDATION_FAILED"
error.context      // { issueCount: number }
```

---

## Validation rules

Each rule is checked for every grant in the array. Validation continues after the first
failure in a grant so all problems in a single record are surfaced together.

| Field | Rule | Error code |
| :--- | :--- | :--- |
| *(array)* | Input must be an array | `AUDIT_GRANTS_INVALID` |
| *(element)* | Each element must be a non-null object | `AUDIT_GRANT_INVALID` |
| `grantId` | Required; non-empty string | `AUDIT_GRANT_ID_REQUIRED` |
| `grantId` | Must be unique across the supplied array | `AUDIT_GRANT_ID_DUPLICATE` |
| `grantee` | Required; non-empty string | `AUDIT_GRANTEE_REQUIRED` |
| `scope` | Must be `"read-only"` or `"full-audit"` | `AUDIT_GRANT_SCOPE_INVALID` |
| `grantedAt` | Required; must be a parseable ISO-8601 string | `AUDIT_GRANT_TIMESTAMP_INVALID` |
| `expiresAt` | Required; must be a parseable ISO-8601 string | `AUDIT_GRANT_EXPIRY_INVALID` |
| `expiresAt` | Must be ≥ `grantedAt` | `AUDIT_GRANT_LIFECYCLE_INVALID` |
| `revokedAt` | When present, must be a parseable ISO-8601 string | `AUDIT_GRANT_TIMESTAMP_INVALID` |
| `revokedAt` | When present, must be ≥ `grantedAt` | `AUDIT_GRANT_LIFECYCLE_INVALID` |

`grantedBy` is not validated — it is informational metadata used only in messages and
never in lifecycle or scope resolution.

---

## Privacy contract

The validation layer follows the same privacy rules as the rest of the audit module:

- **No payload echo.** Validation error messages never repeat the submitted scope
  string, grantee address, timestamp values, or any other caller-supplied content.
- **Stable codes only.** Error text is drawn from the static
  `AUDIT_GRANT_SCOPE_VALIDATION_MESSAGES` map, not constructed from raw input.
- **Safe context.** The `AuditGrantScopeValidationError` context object contains only
  `{ issueCount: number }` — no grant identifiers, no addresses.

The result object and every issue are `Object.freeze`-d, so a downstream caller cannot
silently promote a failed validation to a successful one.

---

## Error codes and messages

| Code | Meaning |
| :--- | :--- |
| `AUDIT_GRANTS_INVALID` | Input was not an array. |
| `AUDIT_GRANT_INVALID` | An array element was not a non-null object. |
| `AUDIT_GRANT_ID_REQUIRED` | `grantId` was missing or empty. |
| `AUDIT_GRANT_ID_DUPLICATE` | `grantId` appeared more than once in the array. |
| `AUDIT_GRANTEE_REQUIRED` | `grantee` was missing or empty. |
| `AUDIT_GRANT_SCOPE_INVALID` | `scope` was not `"read-only"` or `"full-audit"`. |
| `AUDIT_GRANT_TIMESTAMP_INVALID` | `grantedAt` or `revokedAt` could not be parsed as a date. |
| `AUDIT_GRANT_EXPIRY_INVALID` | `expiresAt` could not be parsed as a date. |
| `AUDIT_GRANT_LIFECYCLE_INVALID` | A timestamp ordering constraint was violated. |
| `AUDIT_GRANT_SCOPE_VALIDATION_FAILED` | Top-level error code on `AuditGrantScopeValidationError`. |

---

## Usage patterns

### Form validation

```ts
import { validateAuditGrantScope } from "@zk-payroll/core";

function onSubmit(rawGrants: unknown) {
  const result = validateAuditGrantScope(rawGrants);
  if (!result.isValid) {
    for (const issue of result.issues) {
      markFieldError(issue.field, issue.message);
    }
    return;
  }
  // rawGrants is now known-good — pass to readEffectiveAuditGrantScope.
}
```

### Service boundary (fail fast)

```ts
import {
  assertValidAuditGrantScope,
  readEffectiveAuditGrantScope,
} from "@zk-payroll/core";
import type { AuditGrantRecord } from "@zk-payroll/core";

function resolveAuditorAccess(rawGrants: unknown, now: Date) {
  // Throws AuditGrantScopeValidationError with all issues if invalid.
  assertValidAuditGrantScope(rawGrants);
  return readEffectiveAuditGrantScope(rawGrants as AuditGrantRecord[], now);
}
```

### Catching validation errors

```ts
import {
  AuditGrantScopeValidationError,
  ZkPayrollError,
} from "@zk-payroll/core";

try {
  assertValidAuditGrantScope(input);
} catch (error) {
  if (error instanceof AuditGrantScopeValidationError) {
    // Structured: error.issues carries field + code + message per problem.
    logger.warn("Grant scope validation failed", { issueCount: error.issues.length });
  } else if (error instanceof ZkPayrollError) {
    logger.error("Unexpected SDK error", { code: error.code });
  }
}
```

### Combining with the scope reader

Validation and reading are intentionally separate steps. After `validateAuditGrantScope`
returns `isValid: true`, you may pass the same array directly to
`readEffectiveAuditGrantScope` with confidence that it will not throw a `ValidationError`
for input shape reasons. The reader may still throw for a malformed `now` argument.

```ts
import {
  validateAuditGrantScope,
  readEffectiveAuditGrantScope,
} from "@zk-payroll/core";
import type { AuditGrantRecord } from "@zk-payroll/core";

const result = validateAuditGrantScope(rawGrants);
if (result.isValid) {
  const report = readEffectiveAuditGrantScope(rawGrants as AuditGrantRecord[]);
  if (!report.allGranteesActive) {
    // report.message is privacy-safe and ready to log.
    console.warn(report.message);
  }
}
```

---

## Related modules

| Module | Purpose |
| :--- | :--- |
| `audit/grantScope.ts` | Core reader: resolves lifecycle state and folds grants into an effective scope. |
| `audit/grantExpiryValidation.ts` | Validates individual grant expiry descriptors (timestamps, retention windows). |
| `audit/accessExpiry.ts` | Formats and evaluates auditor access expiry status for display. |
| `audit/grantExpiryErrors.ts` | Typed error classes and codes for grant expiry failures. |
