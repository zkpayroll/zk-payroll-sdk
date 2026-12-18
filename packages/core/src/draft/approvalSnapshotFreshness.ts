/**
 * Approval Snapshot Freshness Checks (#1180)
 *
 * An approval snapshot records the draft state and the moment it was approved
 * (`metadata.approvedAt`). A snapshot that is too old must not be treated as a
 * valid approval for execution, even when its checksum still matches.
 *
 * This module classifies a snapshot as `fresh`, `stale`, `expired`, or
 * `unknown` relative to a reference time, with explicit stale and maximum-age
 * thresholds and a small clock-skew tolerance for future timestamps.
 *
 * Privacy: freshness results and errors contain only timing metadata. They
 * never include draft entries, recipient identifiers, or salary amounts.
 *
 * @module
 */

import { ZkPayrollError } from "../core/errors";
import type { DraftApprovalSnapshot } from "./draftApprovalSnapshot";

// ── Defaults ─────────────────────────────────────────────────────────────────

/** Default maximum age of an approval snapshot: 24 hours. */
export const DEFAULT_APPROVAL_SNAPSHOT_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** Default age after which an approval snapshot is reported as stale: 1 hour. */
export const DEFAULT_APPROVAL_SNAPSHOT_STALE_AFTER_MS = 60 * 60 * 1000;

/** Default clock-skew tolerance for future `approvedAt` timestamps: 60 seconds. */
export const DEFAULT_APPROVAL_SNAPSHOT_CLOCK_SKEW_MS = 60_000;

// ── Types ────────────────────────────────────────────────────────────────────

/** Freshness classification of an approval snapshot. */
export type ApprovalSnapshotFreshnessStatus = "fresh" | "stale" | "expired" | "unknown";

/**
 * Stable codes for approval snapshot freshness checks and validation.
 * Callers branch on these codes instead of parsing message text.
 */
export const ApprovalSnapshotFreshnessErrorCode = {
  /** The snapshot is within the stale threshold. */
  FRESH: "APPROVAL_SNAPSHOT_FRESH",
  /** The snapshot is older than the stale threshold but not yet expired. */
  STALE: "APPROVAL_SNAPSHOT_STALE",
  /** The snapshot is older than the maximum allowed age. */
  EXPIRED: "APPROVAL_SNAPSHOT_EXPIRED",
  /** The snapshot value is missing or not an object with metadata. */
  INVALID_SNAPSHOT: "APPROVAL_SNAPSHOT_INVALID",
  /** The snapshot has no usable `metadata.approvedAt` timestamp. */
  INVALID_TIMESTAMP: "APPROVAL_SNAPSHOT_TIMESTAMP_INVALID",
  /** `metadata.approvedAt` is missing. */
  APPROVED_AT_MISSING: "APPROVAL_SNAPSHOT_APPROVED_AT_MISSING",
  /** `metadata.approvedAt` is further in the future than the clock-skew tolerance. */
  TIMESTAMP_IN_FUTURE: "APPROVAL_SNAPSHOT_TIMESTAMP_IN_FUTURE",
  /** The snapshot has no checksum recorded. */
  CHECKSUM_MISSING: "APPROVAL_SNAPSHOT_CHECKSUM_MISSING",
  /** The snapshot checksum is not a non-empty string. */
  CHECKSUM_INVALID: "APPROVAL_SNAPSHOT_CHECKSUM_INVALID",
  /** Freshness options are invalid. */
  INVALID_OPTIONS: "APPROVAL_SNAPSHOT_FRESHNESS_OPTIONS_INVALID",
  /** The reference time (`now`) is not a usable epoch-millisecond value. */
  NOW_INVALID: "APPROVAL_SNAPSHOT_FRESHNESS_NOW_INVALID",
  /** `maxAgeMs` is not a positive finite integer. */
  MAX_AGE_INVALID: "APPROVAL_SNAPSHOT_FRESHNESS_MAX_AGE_INVALID",
  /** `staleAfterMs` is not a non-negative finite integer. */
  STALE_AFTER_INVALID: "APPROVAL_SNAPSHOT_FRESHNESS_STALE_AFTER_INVALID",
  /** `staleAfterMs` is greater than `maxAgeMs`. */
  STALE_AFTER_EXCEEDS_MAX_AGE: "APPROVAL_SNAPSHOT_FRESHNESS_STALE_AFTER_EXCEEDS_MAX_AGE",
  /** `clockSkewMs` is not a non-negative finite integer. */
  CLOCK_SKEW_INVALID: "APPROVAL_SNAPSHOT_FRESHNESS_CLOCK_SKEW_INVALID",
} as const;

export type ApprovalSnapshotFreshnessErrorCode =
  (typeof ApprovalSnapshotFreshnessErrorCode)[keyof typeof ApprovalSnapshotFreshnessErrorCode];

/**
 * Privacy-safe messages keyed by code. None of these strings reference draft
 * entries, recipient identifiers, or payroll amounts.
 */
export const APPROVAL_SNAPSHOT_FRESHNESS_ERROR_MESSAGES: Record<
  ApprovalSnapshotFreshnessErrorCode,
  string
> = {
  [ApprovalSnapshotFreshnessErrorCode.FRESH]:
    "The approval snapshot is fresh and can be used for execution.",
  [ApprovalSnapshotFreshnessErrorCode.STALE]:
    "The approval snapshot is stale. Review the draft and refresh the approval before execution.",
  [ApprovalSnapshotFreshnessErrorCode.EXPIRED]:
    "The approval snapshot has expired. Re-approve the draft before execution.",
  [ApprovalSnapshotFreshnessErrorCode.INVALID_SNAPSHOT]:
    "The approval snapshot is missing or malformed.",
  [ApprovalSnapshotFreshnessErrorCode.INVALID_TIMESTAMP]:
    "The approval snapshot timestamp is missing or is not a valid epoch-millisecond value.",
  [ApprovalSnapshotFreshnessErrorCode.APPROVED_AT_MISSING]:
    "The approval snapshot is missing its approval timestamp.",
  [ApprovalSnapshotFreshnessErrorCode.TIMESTAMP_IN_FUTURE]:
    "The approval snapshot timestamp is in the future beyond the allowed clock skew.",
  [ApprovalSnapshotFreshnessErrorCode.CHECKSUM_MISSING]:
    "The approval snapshot is missing its integrity checksum.",
  [ApprovalSnapshotFreshnessErrorCode.CHECKSUM_INVALID]:
    "The approval snapshot checksum must be a non-empty string.",
  [ApprovalSnapshotFreshnessErrorCode.INVALID_OPTIONS]:
    "Approval snapshot freshness options are invalid.",
  [ApprovalSnapshotFreshnessErrorCode.NOW_INVALID]:
    "The freshness reference time must be a non-negative integer epoch-millisecond value.",
  [ApprovalSnapshotFreshnessErrorCode.MAX_AGE_INVALID]:
    "The maximum snapshot age must be a positive integer number of milliseconds.",
  [ApprovalSnapshotFreshnessErrorCode.STALE_AFTER_INVALID]:
    "The stale threshold must be a non-negative integer number of milliseconds.",
  [ApprovalSnapshotFreshnessErrorCode.STALE_AFTER_EXCEEDS_MAX_AGE]:
    "The stale threshold must not be greater than the maximum snapshot age.",
  [ApprovalSnapshotFreshnessErrorCode.CLOCK_SKEW_INVALID]:
    "The clock-skew tolerance must be a non-negative integer number of milliseconds.",
};

/** Options controlling approval snapshot freshness evaluation. */
export interface ApprovalSnapshotFreshnessOptions {
  /** Reference time in epoch ms (defaults to `Date.now()`). */
  now?: number;
  /** Maximum allowed age before the snapshot is expired (default: 24 hours). */
  maxAgeMs?: number;
  /** Age after which the snapshot is stale but still usable (default: 1 hour). */
  staleAfterMs?: number;
  /** Allowed future drift for `approvedAt` in ms (default: 60 seconds). */
  clockSkewMs?: number;
}

/** Structured result of an approval snapshot freshness check. */
export interface ApprovalSnapshotFreshnessResult {
  /** Freshness classification. */
  status: ApprovalSnapshotFreshnessStatus;
  /** Stable code describing the classification or the reason it is unknown. */
  code: ApprovalSnapshotFreshnessErrorCode;
  /** True only when the snapshot is fresh. */
  isFresh: boolean;
  /** True when the snapshot is stale but not expired. */
  isStale: boolean;
  /** True when the snapshot is older than the maximum allowed age. */
  isExpired: boolean;
  /** Snapshot age in ms, clamped to 0 for timestamps within clock skew; null when unknown. */
  ageMs: number | null;
  /** Milliseconds remaining before expiry; null when unknown. */
  remainingMs: number | null;
  /** Parsed `metadata.approvedAt` in epoch ms, when usable. */
  approvedAtMs: number | null;
  /** Reference time used for the check. */
  evaluatedAt: number;
  /** Effective maximum age in ms. */
  maxAgeMs: number;
  /** Effective stale threshold in ms. */
  staleAfterMs: number;
  /** Effective clock-skew tolerance in ms. */
  clockSkewMs: number;
  /** Privacy-safe description of the result. */
  message: string;
}

/** One issue found while validating an approval snapshot freshness check. */
export interface ApprovalSnapshotFreshnessIssue {
  /** Stable code identifying the failed check. */
  code: ApprovalSnapshotFreshnessErrorCode;
  /** Field the issue relates to, when a specific one applies. */
  field?: string;
  /** Privacy-safe description. */
  message: string;
  /** Issue severity. */
  severity: "error" | "warning";
  /** Whether this issue makes the snapshot unusable for execution. */
  critical: boolean;
}

const SAFE_CONTEXT_KEYS = new Set([
  "status",
  "code",
  "field",
  "ageMs",
  "remainingMs",
  "approvedAtMs",
  "evaluatedAt",
  "maxAgeMs",
  "staleAfterMs",
  "clockSkewMs",
  "issueCount",
]);

function sanitizeFreshnessContext(context: Record<string, unknown>): Record<string, unknown> {
  const safe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(context)) {
    if (!SAFE_CONTEXT_KEYS.has(key)) continue;
    if (
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean" ||
      value === null
    ) {
      safe[key] = value;
    }
  }
  return safe;
}

/**
 * Thrown when an approval snapshot fails a freshness check or when freshness
 * options are invalid. Extends {@link ZkPayrollError}.
 */
export class ApprovalSnapshotFreshnessError extends ZkPayrollError {
  public readonly issues?: readonly ApprovalSnapshotFreshnessIssue[];

  constructor(
    message: string,
    code: ApprovalSnapshotFreshnessErrorCode = ApprovalSnapshotFreshnessErrorCode.INVALID_SNAPSHOT,
    context: Record<string, unknown> = {},
    cause?: unknown,
    issues?: readonly ApprovalSnapshotFreshnessIssue[]
  ) {
    super(message, code, sanitizeFreshnessContext(context), cause);
    this.name = "ApprovalSnapshotFreshnessError";
    if (issues) {
      this.issues = Object.freeze([...issues]);
    }
  }
}

/** Returns true when the value is an approval snapshot freshness error. */
export function isApprovalSnapshotFreshnessError(error: unknown): boolean {
  if (error instanceof ApprovalSnapshotFreshnessError) return true;
  if (
    error &&
    typeof error === "object" &&
    "code" in error &&
    typeof (error as Record<string, unknown>).code === "string"
  ) {
    const code = (error as Record<string, unknown>).code as string;
    return Object.values(ApprovalSnapshotFreshnessErrorCode).includes(
      code as ApprovalSnapshotFreshnessErrorCode
    );
  }
  return false;
}

/** Returns a privacy-safe message for an approval snapshot freshness error. */
export function getApprovalSnapshotFreshnessErrorMessage(error: unknown): string {
  if (
    error &&
    typeof error === "object" &&
    "code" in error &&
    typeof (error as Record<string, unknown>).code === "string"
  ) {
    const code = (error as Record<string, unknown>).code as ApprovalSnapshotFreshnessErrorCode;
    if (code in APPROVAL_SNAPSHOT_FRESHNESS_ERROR_MESSAGES) {
      return APPROVAL_SNAPSHOT_FRESHNESS_ERROR_MESSAGES[code];
    }
  }
  return APPROVAL_SNAPSHOT_FRESHNESS_ERROR_MESSAGES[
    ApprovalSnapshotFreshnessErrorCode.INVALID_SNAPSHOT
  ];
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function isUsableTimestamp(value: unknown): value is number {
  return (
    typeof value === "number" && Number.isFinite(value) && Number.isInteger(value) && value >= 0
  );
}

function invalidOptions(field: string, code: ApprovalSnapshotFreshnessErrorCode): never {
  throw new ApprovalSnapshotFreshnessError(
    APPROVAL_SNAPSHOT_FRESHNESS_ERROR_MESSAGES[code],
    code,
    { field }
  );
}

function resolveOptions(options: ApprovalSnapshotFreshnessOptions): {
  now: number;
  maxAgeMs: number;
  staleAfterMs: number;
  clockSkewMs: number;
} {
  const now = options.now ?? Date.now();
  if (!isUsableTimestamp(now)) {
    invalidOptions("now", ApprovalSnapshotFreshnessErrorCode.NOW_INVALID);
  }

  const maxAgeMs = options.maxAgeMs ?? DEFAULT_APPROVAL_SNAPSHOT_MAX_AGE_MS;
  if (!isUsableTimestamp(maxAgeMs) || maxAgeMs <= 0) {
    invalidOptions("maxAgeMs", ApprovalSnapshotFreshnessErrorCode.MAX_AGE_INVALID);
  }

  const staleAfterMs =
    options.staleAfterMs ?? Math.min(DEFAULT_APPROVAL_SNAPSHOT_STALE_AFTER_MS, maxAgeMs);
  if (!isUsableTimestamp(staleAfterMs)) {
    invalidOptions("staleAfterMs", ApprovalSnapshotFreshnessErrorCode.STALE_AFTER_INVALID);
  }
  if (staleAfterMs > maxAgeMs) {
    invalidOptions(
      "staleAfterMs",
      ApprovalSnapshotFreshnessErrorCode.STALE_AFTER_EXCEEDS_MAX_AGE
    );
  }

  const clockSkewMs = options.clockSkewMs ?? DEFAULT_APPROVAL_SNAPSHOT_CLOCK_SKEW_MS;
  if (!isUsableTimestamp(clockSkewMs)) {
    invalidOptions("clockSkewMs", ApprovalSnapshotFreshnessErrorCode.CLOCK_SKEW_INVALID);
  }

  return { now, maxAgeMs, staleAfterMs, clockSkewMs };
}

function result(
  status: ApprovalSnapshotFreshnessStatus,
  code: ApprovalSnapshotFreshnessErrorCode,
  base: {
    evaluatedAt: number;
    maxAgeMs: number;
    staleAfterMs: number;
    clockSkewMs: number;
  },
  values: {
    ageMs: number | null;
    remainingMs: number | null;
    approvedAtMs: number | null;
  }
): ApprovalSnapshotFreshnessResult {
  return Object.freeze({
    status,
    code,
    isFresh: status === "fresh",
    isStale: status === "stale",
    isExpired: status === "expired",
    ageMs: values.ageMs,
    remainingMs: values.remainingMs,
    approvedAtMs: values.approvedAtMs,
    evaluatedAt: base.evaluatedAt,
    maxAgeMs: base.maxAgeMs,
    staleAfterMs: base.staleAfterMs,
    clockSkewMs: base.clockSkewMs,
    message: APPROVAL_SNAPSHOT_FRESHNESS_ERROR_MESSAGES[code],
  });
}

// ── Evaluation ───────────────────────────────────────────────────────────────

/**
 * Classify an approval snapshot's freshness relative to `options.now`.
 *
 * Boundaries are inclusive on the fresh side:
 * - `ageMs <= staleAfterMs` is `fresh`
 * - `staleAfterMs < ageMs <= maxAgeMs` is `stale`
 * - `ageMs > maxAgeMs` is `expired`
 *
 * A future `approvedAt` within `clockSkewMs` is treated as age 0. A future
 * timestamp beyond the skew, or a missing/invalid timestamp, returns `unknown`.
 *
 * @throws {ApprovalSnapshotFreshnessError} when the options are invalid.
 */
export function evaluateApprovalSnapshotFreshness(
  snapshot: Pick<DraftApprovalSnapshot, "metadata"> | null | undefined,
  options: ApprovalSnapshotFreshnessOptions = {}
): ApprovalSnapshotFreshnessResult {
  const resolved = resolveOptions(options);
  const base = {
    evaluatedAt: resolved.now,
    maxAgeMs: resolved.maxAgeMs,
    staleAfterMs: resolved.staleAfterMs,
    clockSkewMs: resolved.clockSkewMs,
  };

  if (
    !snapshot ||
    typeof snapshot !== "object" ||
    !snapshot.metadata ||
    typeof snapshot.metadata !== "object"
  ) {
    return result("unknown", ApprovalSnapshotFreshnessErrorCode.INVALID_SNAPSHOT, base, {
      ageMs: null,
      remainingMs: null,
      approvedAtMs: null,
    });
  }

  const approvedAt = (snapshot.metadata as { approvedAt?: unknown }).approvedAt;
  if (!isUsableTimestamp(approvedAt)) {
    return result("unknown", ApprovalSnapshotFreshnessErrorCode.INVALID_TIMESTAMP, base, {
      ageMs: null,
      remainingMs: null,
      approvedAtMs: null,
    });
  }

  if (approvedAt - resolved.now > resolved.clockSkewMs) {
    return result("unknown", ApprovalSnapshotFreshnessErrorCode.TIMESTAMP_IN_FUTURE, base, {
      ageMs: null,
      remainingMs: null,
      approvedAtMs: approvedAt,
    });
  }

  const ageMs = Math.max(0, resolved.now - approvedAt);
  const remainingMs = Math.max(0, resolved.maxAgeMs - ageMs);

  if (ageMs > resolved.maxAgeMs) {
    return result("expired", ApprovalSnapshotFreshnessErrorCode.EXPIRED, base, {
      ageMs,
      remainingMs,
      approvedAtMs: approvedAt,
    });
  }

  if (ageMs > resolved.staleAfterMs) {
    return result("stale", ApprovalSnapshotFreshnessErrorCode.STALE, base, {
      ageMs,
      remainingMs,
      approvedAtMs: approvedAt,
    });
  }

  return result("fresh", ApprovalSnapshotFreshnessErrorCode.FRESH, base, {
    ageMs,
    remainingMs,
    approvedAtMs: approvedAt,
  });
}

/**
 * Returns true only when the approval snapshot is fresh.
 * Stale, expired, and unknown snapshots return false.
 */
export function isApprovalSnapshotFresh(
  snapshot: Pick<DraftApprovalSnapshot, "metadata"> | null | undefined,
  options: ApprovalSnapshotFreshnessOptions = {}
): boolean {
  return evaluateApprovalSnapshotFreshness(snapshot, options).status === "fresh";
}

/**
 * Asserts that an approval snapshot is fresh.
 *
 * @returns The freshness result when the snapshot is fresh.
 * @throws {ApprovalSnapshotFreshnessError} when the snapshot is stale,
 *   expired, invalid, or has a future timestamp beyond the clock skew.
 */
export function assertApprovalSnapshotFresh(
  snapshot: Pick<DraftApprovalSnapshot, "metadata"> | null | undefined,
  options: ApprovalSnapshotFreshnessOptions = {}
): ApprovalSnapshotFreshnessResult {
  const freshness = evaluateApprovalSnapshotFreshness(snapshot, options);
  if (freshness.status === "fresh") {
    return freshness;
  }

  const field =
    freshness.code === ApprovalSnapshotFreshnessErrorCode.INVALID_SNAPSHOT
      ? "snapshot"
      : "metadata.approvedAt";

  throw new ApprovalSnapshotFreshnessError(
    freshness.message,
    freshness.code,
    {
      status: freshness.status,
      ageMs: freshness.ageMs,
      remainingMs: freshness.remainingMs,
      approvedAtMs: freshness.approvedAtMs,
      evaluatedAt: freshness.evaluatedAt,
      maxAgeMs: freshness.maxAgeMs,
      staleAfterMs: freshness.staleAfterMs,
      clockSkewMs: freshness.clockSkewMs,
      field,
    },
    undefined,
    [
      {
        code: freshness.code,
        field,
        message: freshness.message,
        severity: "error",
        critical: true,
      },
    ]
  );
}

/**
 * Formats a freshness result as a short, privacy-safe summary for logs or CLI
 * output. Only timing metadata is included.
 */
export function formatApprovalSnapshotFreshnessSummary(
  freshness: ApprovalSnapshotFreshnessResult
): string {
  const approved =
    freshness.approvedAtMs === null
      ? "unknown"
      : new Date(freshness.approvedAtMs).toISOString();

  return [
    "APPROVAL SNAPSHOT FRESHNESS",
    `Status: ${freshness.status}`,
    `Approved: ${approved}`,
    `Age: ${freshness.ageMs === null ? "unknown" : `${freshness.ageMs}ms`}`,
    `Stale after: ${freshness.staleAfterMs}ms`,
    `Max age: ${freshness.maxAgeMs}ms`,
    `Message: ${freshness.message}`,
  ].join("\n");
}
