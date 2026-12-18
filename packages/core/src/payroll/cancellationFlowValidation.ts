/**
 * Validation for Payroll Run Cancellation Flow (#1177)
 *
 * `cancellationFlow.ts` evaluates a cancellation request and reports the
 * first failed rule. This module validates the request fields together,
 * accumulating every issue so forms and preflight checks can report all
 * problems at once.
 *
 * Rules:
 * - `runId` must be a non-empty string.
 * - `reason` must be a supported cancellation reason code.
 * - `currentStatus` must be a known payroll run status that may move to
 *   `cancelled`.
 * - `requestedAt`, when provided, must be a non-negative integer
 *   epoch-millisecond value.
 * - An `other` reason without a note is a warning; under `strict` it becomes
 *   an error.
 *
 * Privacy: issues contain only field names, status names, and stable codes.
 * They never include free-text notes, salary amounts, employee identifiers,
 * or proof data.
 *
 * @module
 */

import {
  PAYROLL_RUN_CANCELLATION_ERROR_MESSAGES,
  PayrollRunCancellationError,
  PayrollRunCancellationErrorCode,
  PayrollRunCancellationEvaluation,
  PayrollRunCancellationRequest,
  evaluatePayrollRunCancellation,
  isCancellablePayrollRunStatus,
} from "./cancellationFlow";
import { isSupportedCancellationReason } from "./cancellation";
import { parsePayrollRunStatus } from "./runStatus";

/** Options for validating a payroll run cancellation request. */
export interface PayrollRunCancellationValidationOptions {
  /** Reference time in epoch ms used when `requestedAt` is omitted. */
  now?: number;
  /** Treat warnings (such as `other` without a note) as errors (default: false). */
  strict?: boolean;
}

/** One issue found while validating a payroll run cancellation request. */
export interface PayrollRunCancellationIssue {
  /** Stable code identifying the failed check. */
  code: PayrollRunCancellationErrorCode | "PAYROLL_RUN_CANCELLATION_NOTE_RECOMMENDED";
  /** Field the issue relates to, when a specific one applies. */
  field?: string;
  /** Privacy-safe description. */
  message: string;
  /** Issue severity. */
  severity: "error" | "warning";
  /** Whether this issue blocks the cancellation. */
  critical: boolean;
}

/** Result of validating a payroll run cancellation request. */
export interface PayrollRunCancellationValidationResult {
  /** True when no error (and no warning under `strict`) was found. */
  isValid: boolean;
  /** Number of error issues. */
  errorCount: number;
  /** Number of warning issues. */
  warningCount: number;
  /** Every issue found, sorted by field and code for stable output. */
  issues: readonly PayrollRunCancellationIssue[];
  /** Error messages, safe for UI feedback and logging. */
  errors: readonly string[];
  /** Warning messages, safe for UI feedback and logging. */
  warnings: readonly string[];
  /** Human-readable summary of the verdict. */
  summary: string;
  /** Reference time used for validation. */
  validatedAt: number;
  /** Cancellation evaluation, present when the request fields are usable. */
  evaluation?: PayrollRunCancellationEvaluation;
}

const NOTE_RECOMMENDED_MESSAGE =
  "A short cancellation note is recommended when the reason is 'other'.";

function makeIssue(
  code: PayrollRunCancellationIssue["code"],
  field: string | undefined,
  severity: "error" | "warning" = "error"
): PayrollRunCancellationIssue {
  const message =
    code === "PAYROLL_RUN_CANCELLATION_NOTE_RECOMMENDED"
      ? NOTE_RECOMMENDED_MESSAGE
      : PAYROLL_RUN_CANCELLATION_ERROR_MESSAGES[code as PayrollRunCancellationErrorCode];
  return Object.freeze({
    code,
    field,
    message,
    severity,
    critical: severity === "error",
  });
}

/**
 * Validate a payroll run cancellation request without throwing. Accumulates
 * every field and state issue so callers can surface them together.
 *
 * @param request - The cancellation request to validate.
 * @param options - Validation options plus optional `strict` mode.
 */
export function validatePayrollRunCancellation(
  request: PayrollRunCancellationRequest | null | undefined,
  options: PayrollRunCancellationValidationOptions = {}
): PayrollRunCancellationValidationResult {
  const issues: PayrollRunCancellationIssue[] = [];
  const now = options.now ?? Date.now();

  if (!request || typeof request !== "object") {
    issues.push(makeIssue(PayrollRunCancellationErrorCode.MISSING_RUN_ID, "runId"));
    issues.push(makeIssue(PayrollRunCancellationErrorCode.MISSING_REASON, "reason"));
    issues.push(makeIssue(PayrollRunCancellationErrorCode.MISSING_STATUS, "currentStatus"));
    return finalize(issues, now, options.strict);
  }

  // runId
  const hasRunId = typeof request.runId === "string" && request.runId.trim() !== "";
  if (!hasRunId) {
    issues.push(
      makeIssue(
        request.runId === undefined || request.runId === null || request.runId === ""
          ? PayrollRunCancellationErrorCode.MISSING_RUN_ID
          : PayrollRunCancellationErrorCode.INVALID_RUN_ID,
        "runId"
      )
    );
  }

  // reason
  const hasReason =
    request.reason !== undefined && request.reason !== null && request.reason !== "";
  if (!hasReason) {
    issues.push(makeIssue(PayrollRunCancellationErrorCode.MISSING_REASON, "reason"));
  } else if (typeof request.reason !== "string" || !isSupportedCancellationReason(request.reason)) {
    issues.push(makeIssue(PayrollRunCancellationErrorCode.UNKNOWN_REASON, "reason"));
  } else if (request.reason === "other") {
    const hasNote = typeof request.note === "string" && request.note.trim() !== "";
    if (!hasNote) {
      issues.push(
        makeIssue("PAYROLL_RUN_CANCELLATION_NOTE_RECOMMENDED", "note", "warning")
      );
    }
  }

  // currentStatus
  const hasStatus =
    request.currentStatus !== undefined &&
    request.currentStatus !== null &&
    request.currentStatus !== "";
  if (!hasStatus) {
    issues.push(makeIssue(PayrollRunCancellationErrorCode.MISSING_STATUS, "currentStatus"));
  } else {
    const statusResult = parsePayrollRunStatus(request.currentStatus);
    if (!statusResult.ok) {
      issues.push(makeIssue(PayrollRunCancellationErrorCode.UNKNOWN_STATUS, "currentStatus"));
    } else if (statusResult.status === "cancelled") {
      issues.push(
        makeIssue(PayrollRunCancellationErrorCode.ALREADY_CANCELLED, "currentStatus")
      );
    } else if (!isCancellablePayrollRunStatus(statusResult.status)) {
      issues.push(
        makeIssue(PayrollRunCancellationErrorCode.NOT_CANCELLABLE, "currentStatus")
      );
    }
  }

  // requestedAt
  if (request.requestedAt !== undefined) {
    const value = request.requestedAt;
    const usable =
      typeof value === "number" && Number.isFinite(value) && Number.isInteger(value) && value >= 0;
    if (!usable) {
      issues.push(
        makeIssue(PayrollRunCancellationErrorCode.REQUESTED_AT_INVALID, "requestedAt")
      );
    }
  }

  // Full evaluation when the request looks usable enough to run it.
  let evaluation: PayrollRunCancellationEvaluation | undefined;
  const blocking = issues.some((issue) => issue.severity === "error");
  if (!blocking) {
    evaluation = evaluatePayrollRunCancellation(request, now);
    if (!evaluation.ok) {
      issues.push(makeIssue(evaluation.code as PayrollRunCancellationErrorCode, undefined));
    }
  }

  const result = finalize(issues, now, options.strict);
  return evaluation !== undefined ? { ...result, evaluation } : result;
}

function finalize(
  issues: readonly PayrollRunCancellationIssue[],
  now: number,
  strict: boolean | undefined
): PayrollRunCancellationValidationResult {
  const normalized = strict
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
        ? `Payroll run cancellation validation failed: ${errors.length} error(s) found.`
        : warnings.length > 0
          ? `Payroll run cancellation is valid with ${warnings.length} warning(s).`
          : "Payroll run cancellation is valid.",
    validatedAt: now,
  });
}

/**
 * Returns true when the payroll run cancellation request passes validation.
 */
export function isPayrollRunCancellationValid(
  request: PayrollRunCancellationRequest | null | undefined,
  options: PayrollRunCancellationValidationOptions = {}
): boolean {
  return validatePayrollRunCancellation(request, options).isValid;
}

/**
 * Validate a payroll run cancellation request and throw on failure.
 *
 * @returns The validation result when valid.
 * @throws {PayrollRunCancellationError} when validation fails, carrying the
 *   first error code. The free-text note is never included.
 */
export function assertValidPayrollRunCancellation(
  request: PayrollRunCancellationRequest | null | undefined,
  options: PayrollRunCancellationValidationOptions = {}
): PayrollRunCancellationValidationResult {
  const result = validatePayrollRunCancellation(request, options);
  if (!result.isValid) {
    const first = result.issues.find((issue) => issue.severity === "error");
    const code = (first?.code ?? PayrollRunCancellationErrorCode.INVALID_RUN_ID) as PayrollRunCancellationErrorCode;
    throw new PayrollRunCancellationError(
      first?.message ?? PAYROLL_RUN_CANCELLATION_ERROR_MESSAGES[code],
      code,
      { field: first?.field, code }
    );
  }
  return result;
}
