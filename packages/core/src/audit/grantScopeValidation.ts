/**
 * Auditor Access Scope Validation (#1168)
 *
 * Provides a typed validation layer for auditor access scope inputs before they
 * are handed to {@link readEffectiveAuditGrantScope}. Raw grant descriptors
 * arrive from contract events, admin tooling, and compliance integrations in
 * many shapes — a string scope where an enum is expected, a date without a
 * timezone, a `null` grantee. Detecting every problem before resolution lets
 * forms highlight all invalid fields at once and lets servers reply with a
 * structured error rather than a stack trace.
 *
 * Two entry points are provided:
 *
 * - {@link validateAuditGrantScope} — accumulates every issue and returns a
 *   typed result. Prefer this in forms and batch pipelines.
 * - {@link assertValidAuditGrantScope} — throws an
 *   {@link AuditGrantScopeValidationError} on the first failure. Prefer this in
 *   service boundaries and middleware that want to fail fast.
 *
 * Both are privacy-preserving: validation messages name the offending field and
 * a stable code, but they never echo the grant payload, grantee address, scope
 * value, or any other caller-supplied content.
 *
 * @example
 * ```ts
 * const result = validateAuditGrantScope({
 *   grantId: "grant-abc",
 *   grantee: "GAUDITOR...",
 *   scope: "read-only",
 *   grantedBy: "GADMIN...",
 *   grantedAt: "2026-01-01T00:00:00.000Z",
 *   expiresAt: "2027-01-01T00:00:00.000Z",
 * });
 * if (!result.isValid) {
 *   console.error(result.issues.map((i) => `${i.field}: ${i.message}`).join("; "));
 * }
 * ```
 *
 * @module
 */

import { ZkPayrollError } from "../core/errors";
import { AUDIT_GRANT_SCOPES } from "./grantScope";
import type { AuditGrantRecord, AuditGrantScopeErrorCode } from "./grantScope";

// ---------------------------------------------------------------------------
// Error codes and messages
// ---------------------------------------------------------------------------

/**
 * Stable error codes for scope validation failures.
 * These reuse the codes defined on {@link AuditGrantScopeErrorCode} so the same
 * code space appears in both the validation layer and the reader.
 */
export type AuditGrantScopeValidationErrorCode =
  | AuditGrantScopeErrorCode
  | "AUDIT_GRANT_SCOPE_VALIDATION_FAILED";

/** Privacy-safe, human-readable messages for every validation error code. */
export const AUDIT_GRANT_SCOPE_VALIDATION_MESSAGES: Record<
  AuditGrantScopeValidationErrorCode,
  string
> = {
  AUDIT_GRANTS_INVALID: "Audit grants must be provided as an array.",
  AUDIT_GRANT_INVALID: "Each audit grant must be a non-null object.",
  AUDIT_GRANT_ID_REQUIRED: "Each audit grant must have a non-empty grant identifier.",
  AUDIT_GRANT_ID_DUPLICATE: "Grant identifiers must be unique across the supplied set.",
  AUDIT_GRANTEE_REQUIRED: "Each audit grant must name a non-empty grantee.",
  AUDIT_GRANT_SCOPE_INVALID: `Each audit grant scope must be one of: "${AUDIT_GRANT_SCOPES.join('", "')}".`,
  AUDIT_GRANT_TIMESTAMP_INVALID:
    "Grant timestamps (grantedAt, revokedAt) must be valid ISO-8601 strings.",
  AUDIT_GRANT_EXPIRY_INVALID:
    "The grant expiration (expiresAt) must be a valid ISO-8601 timestamp.",
  AUDIT_GRANT_LIFECYCLE_INVALID:
    "Grant lifecycle timestamps must follow chronological order: grantedAt ≤ expiresAt, revokedAt ≥ grantedAt.",
  AUDIT_GRANT_SCOPE_VALIDATION_FAILED:
    "One or more audit grant scope fields failed validation. Correct the issues and retry.",
};

// ---------------------------------------------------------------------------
// Structured issue type
// ---------------------------------------------------------------------------

/** A single structured validation issue from {@link validateAuditGrantScope}. */
export interface AuditGrantScopeIssue {
  /** Stable machine-readable code. */
  readonly code: AuditGrantScopeValidationErrorCode;
  /** Dot-notation path of the failing field, e.g. `grants[1].scope`. */
  readonly field: string;
  /** Privacy-safe, human-readable explanation of the failure. */
  readonly message: string;
}

// ---------------------------------------------------------------------------
// Result type
// ---------------------------------------------------------------------------

/** Result returned by {@link validateAuditGrantScope}. */
export type AuditGrantScopeValidationResult =
  | {
      readonly isValid: true;
      readonly issues: readonly [];
    }
  | {
      readonly isValid: false;
      readonly issues: readonly AuditGrantScopeIssue[];
    };

// ---------------------------------------------------------------------------
// Error class
// ---------------------------------------------------------------------------

/**
 * Thrown by {@link assertValidAuditGrantScope} when validation fails.
 *
 * Extends {@link ZkPayrollError} so it can be caught by the SDK's central error
 * handler. The `issues` array mirrors the output of {@link validateAuditGrantScope}.
 */
export class AuditGrantScopeValidationError extends ZkPayrollError {
  public readonly issues: readonly AuditGrantScopeIssue[];

  constructor(
    message: string,
    issues: readonly AuditGrantScopeIssue[] = [],
    cause?: unknown
  ) {
    super(
      message,
      "AUDIT_GRANT_SCOPE_VALIDATION_FAILED",
      { issueCount: issues.length },
      cause
    );
    this.name = "AuditGrantScopeValidationError";
    this.issues = Object.freeze(
      issues.map((entry) =>
        Object.freeze({ code: entry.code, field: entry.field, message: entry.message })
      )
    );
  }
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function makeIssue(
  code: AuditGrantScopeValidationErrorCode,
  field: string
): AuditGrantScopeIssue {
  return Object.freeze({
    code,
    field,
    message: AUDIT_GRANT_SCOPE_VALIDATION_MESSAGES[code],
  });
}

function isIsoTimestamp(value: unknown): boolean {
  return typeof value === "string" && !Number.isNaN(Date.parse(value));
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Validate an array of {@link AuditGrantRecord} inputs without throwing.
 *
 * Every grant in the array is inspected independently. All detected issues are
 * accumulated so a form or pipeline can surface every problem in one pass.
 *
 * Returns `{ isValid: true, issues: [] }` when all grants are well-formed, or
 * `{ isValid: false, issues: [...] }` with at least one issue when not.
 *
 * @param grants - The raw grant descriptors to validate.
 *
 * @example
 * ```ts
 * const result = validateAuditGrantScope(rawGrants);
 * if (!result.isValid) {
 *   result.issues.forEach((issue) => console.warn(issue.field, issue.message));
 * }
 * ```
 */
export function validateAuditGrantScope(
  grants: unknown
): AuditGrantScopeValidationResult {
  if (!Array.isArray(grants)) {
    return Object.freeze({
      isValid: false as const,
      issues: Object.freeze([makeIssue("AUDIT_GRANTS_INVALID", "grants")]),
    });
  }

  const issues: AuditGrantScopeIssue[] = [];
  const seenGrantIds = new Set<string>();

  for (let i = 0; i < grants.length; i++) {
    const raw = grants[i];
    const prefix = `grants[${i}]`;

    if (typeof raw !== "object" || raw === null) {
      issues.push(makeIssue("AUDIT_GRANT_INVALID", prefix));
      continue; // cannot inspect fields of a non-object
    }

    const grant = raw as Record<string, unknown>;

    // grantId
    const grantId = grant["grantId"];
    if (typeof grantId !== "string" || grantId.trim().length === 0) {
      issues.push(makeIssue("AUDIT_GRANT_ID_REQUIRED", `${prefix}.grantId`));
    } else if (seenGrantIds.has(grantId)) {
      issues.push(makeIssue("AUDIT_GRANT_ID_DUPLICATE", `${prefix}.grantId`));
    } else {
      seenGrantIds.add(grantId);
    }

    // grantee
    const grantee = grant["grantee"];
    if (typeof grantee !== "string" || grantee.trim().length === 0) {
      issues.push(makeIssue("AUDIT_GRANTEE_REQUIRED", `${prefix}.grantee`));
    }

    // scope
    const scope = grant["scope"];
    if (!AUDIT_GRANT_SCOPES.includes(scope as (typeof AUDIT_GRANT_SCOPES)[number])) {
      issues.push(makeIssue("AUDIT_GRANT_SCOPE_INVALID", `${prefix}.scope`));
    }

    // grantedAt
    const grantedAt = grant["grantedAt"];
    if (!isIsoTimestamp(grantedAt)) {
      issues.push(makeIssue("AUDIT_GRANT_TIMESTAMP_INVALID", `${prefix}.grantedAt`));
    }

    // expiresAt
    const expiresAt = grant["expiresAt"];
    if (!isIsoTimestamp(expiresAt)) {
      issues.push(makeIssue("AUDIT_GRANT_EXPIRY_INVALID", `${prefix}.expiresAt`));
    }

    // Lifecycle ordering: expiresAt must be >= grantedAt
    if (isIsoTimestamp(grantedAt) && isIsoTimestamp(expiresAt)) {
      const grantedAtMs = Date.parse(grantedAt as string);
      const expiresAtMs = Date.parse(expiresAt as string);
      if (expiresAtMs < grantedAtMs) {
        issues.push(makeIssue("AUDIT_GRANT_LIFECYCLE_INVALID", `${prefix}.expiresAt`));
      }
    }

    // revokedAt — optional; when present must be a parseable timestamp >= grantedAt
    const revokedAt = grant["revokedAt"];
    if (revokedAt !== undefined && revokedAt !== null) {
      if (!isIsoTimestamp(revokedAt)) {
        issues.push(makeIssue("AUDIT_GRANT_TIMESTAMP_INVALID", `${prefix}.revokedAt`));
      } else if (isIsoTimestamp(grantedAt)) {
        const revokedAtMs = Date.parse(revokedAt as string);
        const grantedAtMs = Date.parse(grantedAt as string);
        if (revokedAtMs < grantedAtMs) {
          issues.push(makeIssue("AUDIT_GRANT_LIFECYCLE_INVALID", `${prefix}.revokedAt`));
        }
      }
    }
  }

  if (issues.length > 0) {
    return Object.freeze({
      isValid: false as const,
      issues: Object.freeze(issues),
    });
  }

  return Object.freeze({ isValid: true as const, issues: Object.freeze([]) as readonly [] });
}

/**
 * Validate an array of {@link AuditGrantRecord} inputs, throwing on the first
 * set of failures.
 *
 * @throws {AuditGrantScopeValidationError} when any grant is malformed.
 *
 * @example
 * ```ts
 * // Throws if the grants contain any invalid records.
 * assertValidAuditGrantScope(rawGrants);
 * const report = readEffectiveAuditGrantScope(rawGrants as AuditGrantRecord[]);
 * ```
 */
export function assertValidAuditGrantScope(grants: unknown): void {
  const result = validateAuditGrantScope(grants);
  if (!result.isValid) {
    const detail = result.issues
      .map((entry) => `${entry.field}: ${entry.message}`)
      .join("; ");
    throw new AuditGrantScopeValidationError(
      `Audit grant scope validation failed: ${detail}`,
      result.issues
    );
  }
}
