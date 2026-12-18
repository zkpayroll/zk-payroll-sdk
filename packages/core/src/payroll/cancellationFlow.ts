/**
 * Payroll Run Cancellation Flow (#1176)
 *
 * Evaluates whether a payroll run may be cancelled and produces a
 * privacy-safe cancellation plan. A run is cancellable only from `draft` or
 * `scheduled`; terminal statuses (`executed`, `cancelled`, `failed`) cannot
 * move to `cancelled`.
 *
 * Privacy: results and errors carry only run-status names, stable reason
 * codes, and timing metadata. Free-text cancellation notes, salary amounts,
 * employee identifiers, and proof data are never copied into messages or
 * error context.
 *
 * @module
 */

import { ZkPayrollError } from "../core/errors";
import {
  getCancellationReasonLabel,
  isSupportedCancellationReason,
  type CancellationReasonCode,
} from "./cancellation";
import {
  PayrollRunStatus,
  canTransitionPayrollRunStatus,
  parsePayrollRunStatus,
} from "./runStatus";

/** Run statuses from which a payroll run may be cancelled. */
export const CANCELLABLE_PAYROLL_RUN_STATUSES: readonly PayrollRunStatus[] = Object.freeze([
  PayrollRunStatus.DRAFT,
  PayrollRunStatus.SCHEDULED,
]);

/**
 * Stable codes for payroll run cancellation flow checks and validation.
 * Callers branch on these codes instead of parsing message text.
 */
export const PayrollRunCancellationErrorCode = {
  /** The request is missing a run identifier. */
  MISSING_RUN_ID: "PAYROLL_RUN_CANCELLATION_MISSING_RUN_ID",
  /** The run identifier is not a non-empty string. */
  INVALID_RUN_ID: "PAYROLL_RUN_CANCELLATION_INVALID_RUN_ID",
  /** The request is missing a cancellation reason. */
  MISSING_REASON: "PAYROLL_RUN_CANCELLATION_MISSING_REASON",
  /** The cancellation reason is not a supported reason code. */
  UNKNOWN_REASON: "PAYROLL_RUN_CANCELLATION_UNKNOWN_REASON",
  /** The request is missing the run's current status. */
  MISSING_STATUS: "PAYROLL_RUN_CANCELLATION_MISSING_STATUS",
  /** The current status is not a known payroll run status. */
  UNKNOWN_STATUS: "PAYROLL_RUN_CANCELLATION_UNKNOWN_STATUS",
  /** The run is already cancelled. */
  ALREADY_CANCELLED: "PAYROLL_RUN_CANCELLATION_ALREADY_CANCELLED",
  /** The run is in a terminal status that cannot be cancelled. */
  NOT_CANCELLABLE: "PAYROLL_RUN_CANCELLATION_NOT_CANCELLABLE",
  /** `requestedAt` is not a usable epoch-millisecond value. */
  REQUESTED_AT_INVALID: "PAYROLL_RUN_CANCELLATION_REQUESTED_AT_INVALID",
} as const;

export type PayrollRunCancellationErrorCode =
  (typeof PayrollRunCancellationErrorCode)[keyof typeof PayrollRunCancellationErrorCode];

/**
 * Privacy-safe messages keyed by code. None of these strings reference
 * salary amounts, employee identifiers, proof data, or free-text notes.
 */
export const PAYROLL_RUN_CANCELLATION_ERROR_MESSAGES: Record<
  PayrollRunCancellationErrorCode,
  string
> = {
  [PayrollRunCancellationErrorCode.MISSING_RUN_ID]:
    "A payroll run identifier is required to cancel a run.",
  [PayrollRunCancellationErrorCode.INVALID_RUN_ID]:
    "The payroll run identifier must be a non-empty string.",
  [PayrollRunCancellationErrorCode.MISSING_REASON]:
    "A cancellation reason is required to cancel a payroll run.",
  [PayrollRunCancellationErrorCode.UNKNOWN_REASON]:
    "The cancellation reason is not supported by this SDK version.",
  [PayrollRunCancellationErrorCode.MISSING_STATUS]:
    "The payroll run status is required to evaluate cancellation.",
  [PayrollRunCancellationErrorCode.UNKNOWN_STATUS]:
    "The payroll run status is not supported by this SDK version.",
  [PayrollRunCancellationErrorCode.ALREADY_CANCELLED]:
    "This payroll run is already cancelled.",
  [PayrollRunCancellationErrorCode.NOT_CANCELLABLE]:
    "This payroll run cannot be cancelled in its current status.",
  [PayrollRunCancellationErrorCode.REQUESTED_AT_INVALID]:
    "The cancellation request time must be a non-negative integer epoch-millisecond value.",
};

/** Input describing a request to cancel a payroll run. */
export interface PayrollRunCancellationRequest {
  /** Identifier of the payroll run to cancel. */
  runId: string;
  /** Cancellation reason code (see `CANCELLATION_REASONS`). */
  reason: string;
  /** Current status of the run being cancelled. */
  currentStatus: string;
  /** Request time in epoch ms (defaults to `Date.now()` in evaluation). */
  requestedAt?: number;
  /** Optional free-text note. Never echoed into results, errors, or logs. */
  note?: string;
}

/** Structured result of evaluating a payroll run cancellation request. */
export interface PayrollRunCancellationEvaluation {
  /** True when the run may proceed to `cancelled`. */
  ok: boolean;
  /** True when the run is in a status that allows cancellation. */
  isCancellable: boolean;
  /** Stable code describing the verdict or the first failed rule. */
  code: PayrollRunCancellationErrorCode | "PAYROLL_RUN_CANCELLATION_OK";
  /** Privacy-safe description of the verdict. */
  message: string;
  /** Run identifier from the request, when it was a non-empty string. */
  runId?: string;
  /** Normalized reason code, when the reason is supported. */
  reason?: CancellationReasonCode;
  /** Normalized current status, when known. */
  fromStatus?: PayrollRunStatus;
  /** Target status when `ok` is true. */
  toStatus?: PayrollRunStatus;
  /** Request time in epoch ms used for the evaluation. */
  requestedAt?: number;
}

/** A cancellation plan produced when a run may be cancelled. */
export interface PayrollRunCancellationPlan {
  runId: string;
  reason: CancellationReasonCode;
  fromStatus: PayrollRunStatus;
  toStatus: PayrollRunStatus;
  requestedAt: number;
  /** Human-readable reason label, safe for UI. */
  reasonLabel: string;
  message: string;
}

const SAFE_CONTEXT_KEYS = new Set([
  "runId",
  "reason",
  "fromStatus",
  "toStatus",
  "requestedAt",
  "code",
]);

function sanitizeCancellationContext(
  context: Record<string, unknown>
): Record<string, unknown> {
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
 * Thrown when a payroll run cannot be cancelled or a cancellation request is
 * malformed. Messages and context never include free-text notes, salary
 * amounts, employee identifiers, or proof data.
 */
export class PayrollRunCancellationError extends ZkPayrollError {
  constructor(
    message: string,
    code: PayrollRunCancellationErrorCode,
    context: Record<string, unknown> = {},
    cause?: unknown
  ) {
    super(message, code, sanitizeCancellationContext(context), cause);
    this.name = "PayrollRunCancellationError";
  }
}

function isUsableTimestamp(value: unknown): value is number {
  return (
    typeof value === "number" && Number.isFinite(value) && Number.isInteger(value) && value >= 0
  );
}

/**
 * Returns true when a payroll run in `status` may be cancelled. Unknown or
 * missing values return false rather than throwing.
 */
export function isCancellablePayrollRunStatus(status: unknown): boolean {
  const parsed = parsePayrollRunStatus(status);
  return parsed.ok && CANCELLABLE_PAYROLL_RUN_STATUSES.includes(parsed.status);
}

/**
 * Evaluate a payroll run cancellation request without throwing.
 *
 * Checks the request fields and the run's current status. When evaluation
 * succeeds, `toStatus` is always `cancelled`. The free-text `note` field is
 * never copied into the result.
 *
 * @param request - Cancellation request to evaluate.
 * @param now - Reference time in epoch ms used when `requestedAt` is omitted.
 */
export function evaluatePayrollRunCancellation(
  request: PayrollRunCancellationRequest | null | undefined,
  now: number = Date.now()
): PayrollRunCancellationEvaluation {
  const base = { ok: false, isCancellable: false } as const;

  if (!request || typeof request !== "object") {
    return {
      ...base,
      code: PayrollRunCancellationErrorCode.MISSING_RUN_ID,
      message: PAYROLL_RUN_CANCELLATION_ERROR_MESSAGES[
        PayrollRunCancellationErrorCode.MISSING_RUN_ID
      ],
    };
  }

  const runId =
    typeof request.runId === "string" && request.runId.trim() !== ""
      ? request.runId.trim()
      : undefined;
  if (!runId) {
    return {
      ...base,
      code:
        request.runId === undefined || request.runId === null || request.runId === ""
          ? PayrollRunCancellationErrorCode.MISSING_RUN_ID
          : PayrollRunCancellationErrorCode.INVALID_RUN_ID,
      message:
        request.runId === undefined || request.runId === null || request.runId === ""
          ? PAYROLL_RUN_CANCELLATION_ERROR_MESSAGES[
              PayrollRunCancellationErrorCode.MISSING_RUN_ID
            ]
          : PAYROLL_RUN_CANCELLATION_ERROR_MESSAGES[
              PayrollRunCancellationErrorCode.INVALID_RUN_ID
            ],
    };
  }

  if (request.reason === undefined || request.reason === null || request.reason === "") {
    return {
      ...base,
      code: PayrollRunCancellationErrorCode.MISSING_REASON,
      message:
        PAYROLL_RUN_CANCELLATION_ERROR_MESSAGES[PayrollRunCancellationErrorCode.MISSING_REASON],
      runId,
    };
  }

  if (typeof request.reason !== "string" || !isSupportedCancellationReason(request.reason)) {
    return {
      ...base,
      code: PayrollRunCancellationErrorCode.UNKNOWN_REASON,
      message:
        PAYROLL_RUN_CANCELLATION_ERROR_MESSAGES[PayrollRunCancellationErrorCode.UNKNOWN_REASON],
      runId,
    };
  }

  const reason = request.reason;

  if (
    request.currentStatus === undefined ||
    request.currentStatus === null ||
    request.currentStatus === ""
  ) {
    return {
      ...base,
      code: PayrollRunCancellationErrorCode.MISSING_STATUS,
      message:
        PAYROLL_RUN_CANCELLATION_ERROR_MESSAGES[PayrollRunCancellationErrorCode.MISSING_STATUS],
      runId,
      reason,
    };
  }

  const statusResult = parsePayrollRunStatus(request.currentStatus);
  if (!statusResult.ok) {
    return {
      ...base,
      code: PayrollRunCancellationErrorCode.UNKNOWN_STATUS,
      message:
        PAYROLL_RUN_CANCELLATION_ERROR_MESSAGES[PayrollRunCancellationErrorCode.UNKNOWN_STATUS],
      runId,
      reason,
    };
  }

  const fromStatus = statusResult.status;

  const requestedAt = request.requestedAt ?? now;
  if (!isUsableTimestamp(requestedAt)) {
    return {
      ...base,
      code: PayrollRunCancellationErrorCode.REQUESTED_AT_INVALID,
      message:
        PAYROLL_RUN_CANCELLATION_ERROR_MESSAGES[
          PayrollRunCancellationErrorCode.REQUESTED_AT_INVALID
        ],
      runId,
      reason,
      fromStatus,
    };
  }

  if (fromStatus === PayrollRunStatus.CANCELLED) {
    return {
      ...base,
      code: PayrollRunCancellationErrorCode.ALREADY_CANCELLED,
      message:
        PAYROLL_RUN_CANCELLATION_ERROR_MESSAGES[PayrollRunCancellationErrorCode.ALREADY_CANCELLED],
      runId,
      reason,
      fromStatus,
      requestedAt,
    };
  }

  const cancellable =
    isCancellablePayrollRunStatus(fromStatus) &&
    canTransitionPayrollRunStatus(fromStatus, PayrollRunStatus.CANCELLED);

  if (!cancellable) {
    return {
      ...base,
      code: PayrollRunCancellationErrorCode.NOT_CANCELLABLE,
      message:
        PAYROLL_RUN_CANCELLATION_ERROR_MESSAGES[PayrollRunCancellationErrorCode.NOT_CANCELLABLE],
      runId,
      reason,
      fromStatus,
      requestedAt,
    };
  }

  return {
    ok: true,
    isCancellable: true,
    code: "PAYROLL_RUN_CANCELLATION_OK",
    message: `Payroll run can be cancelled from ${fromStatus}.`,
    runId,
    reason,
    fromStatus,
    toStatus: PayrollRunStatus.CANCELLED,
    requestedAt,
  };
}

/**
 * Returns true when the payroll run described by `request` may be cancelled.
 * Never throws.
 */
export function isPayrollRunCancellable(
  request: PayrollRunCancellationRequest | null | undefined,
  now: number = Date.now()
): boolean {
  return evaluatePayrollRunCancellation(request, now).ok;
}

/**
 * Throws {@link PayrollRunCancellationError} unless the run may be cancelled.
 *
 * @returns The cancellation plan on success.
 */
export function assertPayrollRunCancellable(
  request: PayrollRunCancellationRequest | null | undefined,
  now: number = Date.now()
): PayrollRunCancellationPlan {
  const evaluation = evaluatePayrollRunCancellation(request, now);
  if (!evaluation.ok || !evaluation.reason || !evaluation.fromStatus) {
    throw new PayrollRunCancellationError(evaluation.message, evaluation.code as PayrollRunCancellationErrorCode, {
      runId: evaluation.runId,
      reason: evaluation.reason,
      fromStatus: evaluation.fromStatus,
      code: evaluation.code,
    });
  }

  return {
    runId: evaluation.runId!,
    reason: evaluation.reason,
    fromStatus: evaluation.fromStatus,
    toStatus: PayrollRunStatus.CANCELLED,
    requestedAt: evaluation.requestedAt ?? now,
    reasonLabel: getCancellationReasonLabel(evaluation.reason),
    message: evaluation.message,
  };
}

/**
 * Privacy-safe one-line summary of a cancellation evaluation, for logs and
 * preflight output. Carries only status names, reason codes, and stable
 * error codes — never run identifiers, notes, or payroll data.
 */
export function formatPayrollRunCancellationSummary(
  evaluation: PayrollRunCancellationEvaluation
): string {
  if (evaluation.ok) {
    return `Payroll run can be cancelled from ${evaluation.fromStatus} (${evaluation.reason}).`;
  }
  return `Payroll run cancellation blocked: ${evaluation.code}.`;
}
