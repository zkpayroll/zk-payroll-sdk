export const PayrollRunStatus = {
  DRAFT: "draft",
  SCHEDULED: "scheduled",
  EXECUTED: "executed",
  CANCELLED: "cancelled",
  FAILED: "failed",
} as const;
export type PayrollRunStatus = (typeof PayrollRunStatus)[keyof typeof PayrollRunStatus];
/** Stable ordered list for filters, forms, and exhaustive SDK integrations. */
export const PAYROLL_RUN_STATUSES: readonly PayrollRunStatus[] = Object.freeze(
  Object.values(PayrollRunStatus)
);
export type PayrollRunStatusParseResult =
  | { ok: true; status: PayrollRunStatus }
  | { ok: false; code: "MISSING_STATUS" | "UNKNOWN_STATUS"; message: string };
const VALUES = new Set<string>(PAYROLL_RUN_STATUSES);
const TERMINAL_VALUES = new Set<PayrollRunStatus>([
  PayrollRunStatus.EXECUTED,
  PayrollRunStatus.CANCELLED,
  PayrollRunStatus.FAILED,
]);

/** Converts an untrusted contract/API value without reflecting it in errors. */
export function parsePayrollRunStatus(value: unknown): PayrollRunStatusParseResult {
  if (typeof value !== "string" || value.trim() === "") {
    return { ok: false, code: "MISSING_STATUS", message: "Payroll run status is required." };
  }
  const normalized = value.trim().toLowerCase();
  if (!VALUES.has(normalized)) {
    return {
      ok: false,
      code: "UNKNOWN_STATUS",
      message: "Payroll run status is not supported by this SDK version.",
    };
  }
  return { ok: true, status: normalized as PayrollRunStatus };
}
export function isPayrollRunStatus(value: unknown): value is PayrollRunStatus {
  return parsePayrollRunStatus(value).ok;
}
export function isTerminalPayrollRunStatus(status: PayrollRunStatus): boolean {
  return TERMINAL_VALUES.has(status);
}

/**
 * Allowed run-status transitions. A run is scheduled before it can execute,
 * and terminal statuses (executed, cancelled, failed) have no outgoing
 * transitions, so a finished run cannot be reopened.
 */
export const PAYROLL_RUN_STATUS_TRANSITIONS: Readonly<
  Record<PayrollRunStatus, readonly PayrollRunStatus[]>
> = {
  draft: ["scheduled", "cancelled"],
  scheduled: ["executed", "failed", "cancelled"],
  executed: [],
  cancelled: [],
  failed: [],
};

export type PayrollRunStatusTransitionErrorCode =
  | "MISSING_STATUS"
  | "UNKNOWN_STATUS"
  | "INVALID_TRANSITION"
  | "EMPTY_HISTORY"
  | "INVALID_INITIAL_STATUS";

/**
 * Thrown when a run status change is not allowed. Only normalized, known
 * status names are attached; raw input values are never echoed.
 */
export class PayrollRunStatusTransitionError extends Error {
  readonly code: PayrollRunStatusTransitionErrorCode;
  readonly from?: PayrollRunStatus;
  readonly to?: PayrollRunStatus;

  constructor(
    code: PayrollRunStatusTransitionErrorCode,
    message: string,
    details: { from?: PayrollRunStatus; to?: PayrollRunStatus } = {}
  ) {
    super(message);
    this.name = "PayrollRunStatusTransitionError";
    this.code = code;
    this.from = details.from;
    this.to = details.to;
  }
}

/** Returns the statuses a run in `status` may move to; empty for terminal statuses. */
export function getAllowedPayrollRunStatusTransitions(
  status: PayrollRunStatus
): readonly PayrollRunStatus[] {
  return PAYROLL_RUN_STATUS_TRANSITIONS[status];
}

/**
 * Returns true when a run may move from `from` to `to`. Both values are
 * normalized like {@link parsePayrollRunStatus}; unknown or missing values
 * return false rather than throwing.
 */
export function canTransitionPayrollRunStatus(from: unknown, to: unknown): boolean {
  const source = parsePayrollRunStatus(from);
  const target = parsePayrollRunStatus(to);
  if (!source.ok || !target.ok) {
    return false;
  }
  return PAYROLL_RUN_STATUS_TRANSITIONS[source.status].includes(target.status);
}

export type PayrollRunStatusTransitionValidationResult =
  | { readonly ok: true; readonly from: PayrollRunStatus; readonly to: PayrollRunStatus }
  | {
      readonly ok: false;
      readonly code: PayrollRunStatusTransitionErrorCode;
      readonly message: string;
      readonly from?: PayrollRunStatus;
      readonly to?: PayrollRunStatus;
    };

/**
 * Validates a single run status transition without throwing. Inputs are
 * normalized like {@link parsePayrollRunStatus}. Errors carry only normalized,
 * known status names so untrusted values are never echoed.
 */
export function validatePayrollRunStatusTransition(
  from: unknown,
  to: unknown
): PayrollRunStatusTransitionValidationResult {
  const source = parsePayrollRunStatus(from);
  if (!source.ok) {
    return { ok: false, code: source.code, message: source.message };
  }
  const target = parsePayrollRunStatus(to);
  if (!target.ok) {
    return { ok: false, code: target.code, message: target.message };
  }
  if (!PAYROLL_RUN_STATUS_TRANSITIONS[source.status].includes(target.status)) {
    return {
      ok: false,
      code: "INVALID_TRANSITION",
      message: `Payroll run cannot move from ${source.status} to ${target.status}.`,
      from: source.status,
      to: target.status,
    };
  }
  return { ok: true, from: source.status, to: target.status };
}

/**
 * Throws {@link PayrollRunStatusTransitionError} unless a run may move from
 * `from` to `to`.
 */
export function assertPayrollRunStatusTransition(from: unknown, to: unknown): void {
  const result = validatePayrollRunStatusTransition(from, to);
  if (!result.ok) {
    throw new PayrollRunStatusTransitionError(result.code, result.message, {
      from: result.from,
      to: result.to,
    });
  }
}

export type PayrollRunStatusHistoryValidationResult =
  | {
      readonly ok: true;
      readonly status: PayrollRunStatus;
      readonly transitions: number;
    }
  | {
      readonly ok: false;
      readonly code: PayrollRunStatusTransitionErrorCode;
      readonly message: string;
      readonly index?: number;
      readonly from?: PayrollRunStatus;
      readonly to?: PayrollRunStatus;
    };

/**
 * Validates an ordered run status history. The history must be a non-empty
 * array that starts in `draft`, and every adjacent pair must be an allowed
 * transition. Returns the final status on success. Never throws and never
 * echoes raw input values.
 */
export function validatePayrollRunStatusHistory(
  history: unknown
): PayrollRunStatusHistoryValidationResult {
  if (!Array.isArray(history) || history.length === 0) {
    return {
      ok: false,
      code: "EMPTY_HISTORY",
      message: "Payroll run status history must contain at least one status.",
    };
  }

  const parsed: PayrollRunStatus[] = [];
  for (let index = 0; index < history.length; index++) {
    const result = parsePayrollRunStatus(history[index]);
    if (!result.ok) {
      return { ok: false, code: result.code, message: result.message, index };
    }
    parsed.push(result.status);
  }

  const initial = parsed[0];
  if (initial !== PayrollRunStatus.DRAFT) {
    return {
      ok: false,
      code: "INVALID_INITIAL_STATUS",
      message: `Payroll run status history must start in ${PayrollRunStatus.DRAFT}.`,
      index: 0,
      from: initial,
    };
  }

  for (let index = 1; index < parsed.length; index++) {
    const from = parsed[index - 1];
    const to = parsed[index];
    if (!PAYROLL_RUN_STATUS_TRANSITIONS[from].includes(to)) {
      return {
        ok: false,
        code: "INVALID_TRANSITION",
        message: `Payroll run cannot move from ${from} to ${to}.`,
        index,
        from,
        to,
      };
    }
  }

  return { ok: true, status: parsed[parsed.length - 1], transitions: parsed.length - 1 };
}

/**
 * Throws {@link PayrollRunStatusTransitionError} unless the ordered run status
 * history is valid. Returns the final status on success.
 */
export function assertPayrollRunStatusHistory(history: unknown): PayrollRunStatus {
  const result = validatePayrollRunStatusHistory(history);
  if (!result.ok) {
    throw new PayrollRunStatusTransitionError(result.code, result.message, {
      from: result.from,
      to: result.to,
    });
  }
  return result.status;
}
