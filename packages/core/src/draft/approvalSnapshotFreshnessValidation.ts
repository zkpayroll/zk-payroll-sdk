/**
 * Validation for Approval Snapshot Freshness Checks (#1181)
 *
 * `approvalSnapshotFreshness.ts` evaluates a snapshot and throws on the first
 * failed rule. This module validates the snapshot metadata and the freshness
 * options together, accumulating every issue so forms and preflight checks can
 * report all problems at once.
 *
 * Rules:
 * - The snapshot must have a metadata object with a usable `approvedAt`
 *   timestamp and a non-empty checksum.
 * - `approvedAt` must not be further in the future than `clockSkewMs`.
 * - `now`, `maxAgeMs`, `staleAfterMs`, and `clockSkewMs` must be valid
 *   integer millisecond values, and `staleAfterMs` must not exceed `maxAgeMs`.
 * - A stale snapshot is a warning; an expired snapshot is an error.
 *
 * Privacy: issues contain only field names and timing metadata. They never
 * include draft entries, recipient identifiers, or salary amounts.
 *
 * @module
 */

import type { DraftApprovalSnapshot } from "./draftApprovalSnapshot";
import {
  APPROVAL_SNAPSHOT_FRESHNESS_ERROR_MESSAGES,
  ApprovalSnapshotFreshnessError,
  ApprovalSnapshotFreshnessErrorCode,
  ApprovalSnapshotFreshnessIssue,
  ApprovalSnapshotFreshnessOptions,
  ApprovalSnapshotFreshnessResult,
  DEFAULT_APPROVAL_SNAPSHOT_CLOCK_SKEW_MS,
  DEFAULT_APPROVAL_SNAPSHOT_MAX_AGE_MS,
  DEFAULT_APPROVAL_SNAPSHOT_STALE_AFTER_MS,
  evaluateApprovalSnapshotFreshness,
} from "./approvalSnapshotFreshness";

/** Options for validating an approval snapshot freshness check. */
export interface ApprovalSnapshotFreshnessValidationOptions
  extends ApprovalSnapshotFreshnessOptions {
  /** Treat warnings (such as a stale snapshot) as errors (default: false). */
  strict?: boolean;
}

/** Result of validating an approval snapshot freshness check. */
export interface ApprovalSnapshotFreshnessValidationResult {
  /** True when no error (and no warning under `strict`) was found. */
  isValid: boolean;
  /** Number of error issues. */
  errorCount: number;
  /** Number of warning issues. */
  warningCount: number;
  /** Every issue found, sorted by field and code for stable output. */
  issues: readonly ApprovalSnapshotFreshnessIssue[];
  /** Error messages, safe for UI feedback and logging. */
  errors: readonly string[];
  /** Warning messages, safe for UI feedback and logging. */
  warnings: readonly string[];
  /** Human-readable summary of the verdict. */
  summary: string;
  /** Reference time used for validation. */
  validatedAt: number;
  /** Freshness evaluation, present when the snapshot and options are usable. */
  freshness?: ApprovalSnapshotFreshnessResult;
}

function isUsableTimestamp(value: unknown): value is number {
  return (
    typeof value === "number" && Number.isFinite(value) && Number.isInteger(value) && value >= 0
  );
}

function makeIssue(
  code: ApprovalSnapshotFreshnessErrorCode,
  field: string,
  severity: "error" | "warning" = "error"
): ApprovalSnapshotFreshnessIssue {
  return Object.freeze({
    code,
    field,
    message: APPROVAL_SNAPSHOT_FRESHNESS_ERROR_MESSAGES[code],
    severity,
    critical: severity === "error",
  });
}

/**
 * Validate an approval snapshot and its freshness options without throwing.
 *
 * @param snapshot - The approval snapshot to validate.
 * @param options - Freshness options plus optional `strict` mode.
 */
export function validateApprovalSnapshotFreshness(
  snapshot: Pick<DraftApprovalSnapshot, "metadata"> | null | undefined,
  options: ApprovalSnapshotFreshnessValidationOptions = {}
): ApprovalSnapshotFreshnessValidationResult {
  const issues: ApprovalSnapshotFreshnessIssue[] = [];

  // ── Options ────────────────────────────────────────────────────────────────
  let nowValid = true;
  let now = Date.now();
  if (options.now !== undefined) {
    if (isUsableTimestamp(options.now)) {
      now = options.now;
    } else {
      nowValid = false;
      issues.push(makeIssue(ApprovalSnapshotFreshnessErrorCode.NOW_INVALID, "now"));
    }
  }

  let maxAgeValid = true;
  let maxAgeMs = DEFAULT_APPROVAL_SNAPSHOT_MAX_AGE_MS;
  if (options.maxAgeMs !== undefined) {
    if (isUsableTimestamp(options.maxAgeMs) && options.maxAgeMs > 0) {
      maxAgeMs = options.maxAgeMs;
    } else {
      maxAgeValid = false;
      issues.push(makeIssue(ApprovalSnapshotFreshnessErrorCode.MAX_AGE_INVALID, "maxAgeMs"));
    }
  }

  let staleAfterValid = true;
  let staleAfterMs = Math.min(DEFAULT_APPROVAL_SNAPSHOT_STALE_AFTER_MS, maxAgeMs);
  if (options.staleAfterMs !== undefined) {
    if (!isUsableTimestamp(options.staleAfterMs)) {
      staleAfterValid = false;
      issues.push(makeIssue(ApprovalSnapshotFreshnessErrorCode.STALE_AFTER_INVALID, "staleAfterMs"));
    } else if (maxAgeValid && options.staleAfterMs > maxAgeMs) {
      staleAfterValid = false;
      issues.push(
        makeIssue(
          ApprovalSnapshotFreshnessErrorCode.STALE_AFTER_EXCEEDS_MAX_AGE,
          "staleAfterMs"
        )
      );
    } else {
      staleAfterMs = options.staleAfterMs;
    }
  }

  let clockSkewValid = true;
  let clockSkewMs = DEFAULT_APPROVAL_SNAPSHOT_CLOCK_SKEW_MS;
  if (options.clockSkewMs !== undefined) {
    if (isUsableTimestamp(options.clockSkewMs)) {
      clockSkewMs = options.clockSkewMs;
    } else {
      clockSkewValid = false;
      issues.push(makeIssue(ApprovalSnapshotFreshnessErrorCode.CLOCK_SKEW_INVALID, "clockSkewMs"));
    }
  }

  // ── Snapshot metadata ──────────────────────────────────────────────────────
  let snapshotUsable = true;
  let approvedAtMs: number | null = null;

  if (
    !snapshot ||
    typeof snapshot !== "object" ||
    !snapshot.metadata ||
    typeof snapshot.metadata !== "object"
  ) {
    snapshotUsable = false;
    issues.push(makeIssue(ApprovalSnapshotFreshnessErrorCode.INVALID_SNAPSHOT, "snapshot"));
  } else {
    const metadata = snapshot.metadata as { approvedAt?: unknown; checksum?: unknown };

    if (metadata.approvedAt === undefined || metadata.approvedAt === null) {
      snapshotUsable = false;
      issues.push(
        makeIssue(ApprovalSnapshotFreshnessErrorCode.APPROVED_AT_MISSING, "metadata.approvedAt")
      );
    } else if (!isUsableTimestamp(metadata.approvedAt)) {
      snapshotUsable = false;
      issues.push(
        makeIssue(ApprovalSnapshotFreshnessErrorCode.INVALID_TIMESTAMP, "metadata.approvedAt")
      );
    } else {
      approvedAtMs = metadata.approvedAt;
      if (clockSkewValid && approvedAtMs - now > clockSkewMs) {
        snapshotUsable = false;
        issues.push(
          makeIssue(ApprovalSnapshotFreshnessErrorCode.TIMESTAMP_IN_FUTURE, "metadata.approvedAt")
        );
      }
    }

    if (metadata.checksum === undefined || metadata.checksum === null) {
      issues.push(makeIssue(ApprovalSnapshotFreshnessErrorCode.CHECKSUM_MISSING, "metadata.checksum"));
    } else if (typeof metadata.checksum !== "string" || metadata.checksum.trim() === "") {
      issues.push(makeIssue(ApprovalSnapshotFreshnessErrorCode.CHECKSUM_INVALID, "metadata.checksum"));
    }
  }

  // ── Freshness evaluation ───────────────────────────────────────────────────
  let freshness: ApprovalSnapshotFreshnessResult | undefined;
  if (
    snapshotUsable &&
    approvedAtMs !== null &&
    nowValid &&
    maxAgeValid &&
    staleAfterValid &&
    clockSkewValid
  ) {
    freshness = evaluateApprovalSnapshotFreshness(snapshot, {
      now,
      maxAgeMs,
      staleAfterMs,
      clockSkewMs,
    });

    if (freshness.status === "stale") {
      issues.push(
        makeIssue(ApprovalSnapshotFreshnessErrorCode.STALE, "metadata.approvedAt", "warning")
      );
    } else if (freshness.status === "expired") {
      issues.push(
        makeIssue(ApprovalSnapshotFreshnessErrorCode.EXPIRED, "metadata.approvedAt", "error")
      );
    }
  }

  const normalized = options.strict
    ? issues.map((entry) =>
        entry.severity === "warning"
          ? { ...entry, severity: "error" as const, critical: true }
          : entry
      )
    : issues;

  normalized.sort(
    (a, b) => (a.field ?? "").localeCompare(b.field ?? "") || a.code.localeCompare(b.code)
  );

  const errors = normalized.filter((entry) => entry.severity === "error");
  const warnings = normalized.filter((entry) => entry.severity === "warning");

  return Object.freeze({
    isValid: errors.length === 0,
    errorCount: errors.length,
    warningCount: warnings.length,
    issues: Object.freeze([...normalized]),
    errors: Object.freeze(errors.map((entry) => entry.message)),
    warnings: Object.freeze(warnings.map((entry) => entry.message)),
    summary:
      errors.length > 0
        ? `Approval snapshot freshness validation failed: ${errors.length} error(s) found.`
        : warnings.length > 0
          ? `Approval snapshot freshness is valid with ${warnings.length} warning(s).`
          : "Approval snapshot freshness is valid.",
    validatedAt: now,
    ...(freshness !== undefined ? { freshness } : {}),
  });
}

/**
 * Returns true when the approval snapshot passes freshness validation.
 */
export function isApprovalSnapshotFreshnessValid(
  snapshot: Pick<DraftApprovalSnapshot, "metadata"> | null | undefined,
  options: ApprovalSnapshotFreshnessValidationOptions = {}
): boolean {
  return validateApprovalSnapshotFreshness(snapshot, options).isValid;
}

/**
 * Validate an approval snapshot freshness check and throw on failure.
 *
 * @returns The validation result when valid.
 * @throws {ApprovalSnapshotFreshnessError} when validation fails, carrying all
 *   issues.
 */
export function assertValidApprovalSnapshotFreshness(
  snapshot: Pick<DraftApprovalSnapshot, "metadata"> | null | undefined,
  options: ApprovalSnapshotFreshnessValidationOptions = {}
): ApprovalSnapshotFreshnessValidationResult {
  const validation = validateApprovalSnapshotFreshness(snapshot, options);
  if (!validation.isValid) {
    const first =
      validation.issues.find((entry) => entry.severity === "error") ?? validation.issues[0];
    const detail = validation.issues
      .map((entry) => `${entry.field ?? "snapshot"}: ${entry.message}`)
      .join("; ");

    throw new ApprovalSnapshotFreshnessError(
      `Approval snapshot freshness validation failed: ${detail}`,
      first?.code ?? ApprovalSnapshotFreshnessErrorCode.INVALID_SNAPSHOT,
      {
        issueCount: validation.issues.length,
        status: validation.freshness?.status,
      },
      undefined,
      validation.issues
    );
  }
  return validation;
}
