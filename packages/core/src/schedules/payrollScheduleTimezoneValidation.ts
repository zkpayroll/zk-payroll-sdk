/**
 * Validation for Payroll Schedule Timezone Handling (#1185)
 *
 * Validates a timezone-aware payroll schedule request and accumulates every
 * issue without throwing. Field-level issues are returned with stable codes
 * and privacy-safe messages so forms and preflight checks can report all
 * problems at once.
 *
 * Rules:
 * - The timezone (or configured default timezone) must be a valid IANA zone.
 * - Local date-time components must be valid; ambiguous fall-back times and
 *   nonexistent spring-forward times are errors unless a deterministic
 *   resolution policy is configured, in which case they are warnings.
 * - `date` must be a valid date input when provided and must not be combined
 *   with `localDateTime` without a warning.
 * - `cutoffTimestamp` must be valid and strictly before the execution time.
 * - `frequency`, `leadTimeHours`, and `periodLabel` must be valid.
 * - Options must be valid non-negative timestamps/durations and supported
 *   policies. Under `strict`, warnings become errors.
 *
 * Privacy: issues contain only field names, stable codes, and static
 * messages. They never echo employee, recipient, salary, proof, or payroll
 * values.
 *
 * @module
 */

import { ZkPayrollError } from "../core/errors";
import { PayrollTimezoneBoundaryError } from "../payroll/errors";
import {
  isValidPayrollLocalDateTime,
  isValidPayrollTimezone,
  normalizePayrollScheduleWithTimezone,
  normalizePayrollTimezone,
  resolvePayrollLocalDateTime,
  type PayrollLocalDateTimeResolution,
  type PayrollLocalTimeDisambiguation,
  type PayrollNonexistentTimePolicy,
  type PayrollScheduleTimezoneInput,
  type PayrollScheduleTimezoneOptions,
} from "./payrollScheduleTimezone";
import type {
  NormalizedPayrollSchedule,
  PayrollScheduleFrequency,
} from "./scheduleNormalizer";

/** Stable issue codes for payroll schedule timezone validation. */
export const PayrollScheduleTimezoneIssueCode = {
  /** The request input is not an object. */
  INVALID_INPUT: "PAYROLL_SCHEDULE_TIMEZONE_INPUT_INVALID",
  /** The timezone is missing a valid IANA identifier. */
  INVALID_TIMEZONE: "PAYROLL_SCHEDULE_TIMEZONE_INVALID",
  /** The schedule date cannot be parsed. */
  INVALID_DATE: "PAYROLL_SCHEDULE_DATE_INVALID",
  /** Local calendar or clock components are invalid. */
  INVALID_LOCAL_TIME: "PAYROLL_SCHEDULE_LOCAL_TIME_INVALID",
  /** Local time is ambiguous because of a DST fall-back overlap. */
  AMBIGUOUS_LOCAL_TIME: "PAYROLL_SCHEDULE_LOCAL_TIME_AMBIGUOUS",
  /** Local time does not exist because of a DST spring-forward gap. */
  NONEXISTENT_LOCAL_TIME: "PAYROLL_SCHEDULE_LOCAL_TIME_NONEXISTENT",
  /** The explicit cutoff timestamp cannot be parsed. */
  INVALID_CUTOFF: "PAYROLL_SCHEDULE_CUTOFF_INVALID",
  /** The cutoff timestamp is not before the execution timestamp. */
  CUTOFF_NOT_BEFORE_EXECUTION: "PAYROLL_SCHEDULE_CUTOFF_NOT_BEFORE_EXECUTION",
  /** The schedule frequency is not supported. */
  INVALID_FREQUENCY: "PAYROLL_SCHEDULE_FREQUENCY_INVALID",
  /** The lead time is not a non-negative finite number of hours. */
  INVALID_LEAD_TIME: "PAYROLL_SCHEDULE_LEAD_TIME_INVALID",
  /** The period label is not a string. */
  INVALID_PERIOD_LABEL: "PAYROLL_SCHEDULE_PERIOD_LABEL_INVALID",
  /** A schedule timezone option is invalid. */
  INVALID_OPTION: "PAYROLL_SCHEDULE_TIMEZONE_OPTION_INVALID",
  /** Both date and localDateTime were supplied. */
  DATE_AND_LOCAL_TIME_BOTH_PROVIDED:
    "PAYROLL_SCHEDULE_DATE_AND_LOCAL_TIME_BOTH_PROVIDED",
} as const;

export type PayrollScheduleTimezoneIssueCode =
  (typeof PayrollScheduleTimezoneIssueCode)[keyof typeof PayrollScheduleTimezoneIssueCode];

/** Privacy-safe messages keyed by issue code. */
export const PAYROLL_SCHEDULE_TIMEZONE_ISSUE_MESSAGES: Record<
  PayrollScheduleTimezoneIssueCode,
  string
> = {
  [PayrollScheduleTimezoneIssueCode.INVALID_INPUT]:
    "Payroll schedule timezone input must be an object.",
  [PayrollScheduleTimezoneIssueCode.INVALID_TIMEZONE]:
    "Payroll schedule timezone must be a valid IANA timezone identifier.",
  [PayrollScheduleTimezoneIssueCode.INVALID_DATE]:
    "Payroll schedule date must be a valid ISO date string, epoch millisecond timestamp, or Date object.",
  [PayrollScheduleTimezoneIssueCode.INVALID_LOCAL_TIME]:
    "Payroll schedule local date time must contain valid calendar and clock components.",
  [PayrollScheduleTimezoneIssueCode.AMBIGUOUS_LOCAL_TIME]:
    "Payroll schedule local time is ambiguous because of a daylight-saving fall-back; select an earlier or later occurrence.",
  [PayrollScheduleTimezoneIssueCode.NONEXISTENT_LOCAL_TIME]:
    "Payroll schedule local time does not exist because of a daylight-saving spring-forward gap.",
  [PayrollScheduleTimezoneIssueCode.INVALID_CUTOFF]:
    "Payroll schedule cutoff timestamp must be a valid ISO date string, epoch millisecond timestamp, or Date object.",
  [PayrollScheduleTimezoneIssueCode.CUTOFF_NOT_BEFORE_EXECUTION]:
    "Payroll schedule cutoff timestamp must be before the execution timestamp.",
  [PayrollScheduleTimezoneIssueCode.INVALID_FREQUENCY]:
    "Payroll schedule frequency is not supported.",
  [PayrollScheduleTimezoneIssueCode.INVALID_LEAD_TIME]:
    "Payroll schedule lead time must be a non-negative finite number of hours.",
  [PayrollScheduleTimezoneIssueCode.INVALID_PERIOD_LABEL]:
    "Payroll schedule period label must be a string.",
  [PayrollScheduleTimezoneIssueCode.INVALID_OPTION]:
    "Payroll schedule timezone option is invalid.",
  [PayrollScheduleTimezoneIssueCode.DATE_AND_LOCAL_TIME_BOTH_PROVIDED]:
    "Both date and localDateTime were provided; localDateTime takes precedence.",
};

/** Validation options for a payroll schedule timezone request. */
export interface PayrollScheduleTimezoneValidationOptions
  extends PayrollScheduleTimezoneOptions {
  /** Treat warnings as errors (default: false). */
  strict?: boolean;
}

/** One issue found while validating a payroll schedule timezone request. */
export interface PayrollScheduleTimezoneValidationIssue {
  /** Stable code identifying the failed check. */
  code: PayrollScheduleTimezoneIssueCode;
  /** Field the issue relates to, when a specific one applies. */
  field?: string;
  /** Privacy-safe description. */
  message: string;
  /** Issue severity. */
  severity: "error" | "warning";
  /** Whether this issue makes the schedule unusable. */
  critical: boolean;
}

/** Result of validating a payroll schedule timezone request. */
export interface PayrollScheduleTimezoneValidationResult {
  /** True when no error (and no warning under `strict`) was found. */
  isValid: boolean;
  /** Number of error issues. */
  errorCount: number;
  /** Number of warning issues. */
  warningCount: number;
  /** Every issue found, sorted by field and code for stable output. */
  issues: readonly PayrollScheduleTimezoneValidationIssue[];
  /** Error messages, safe for UI feedback and logging. */
  errors: readonly string[];
  /** Warning messages, safe for UI feedback and logging. */
  warnings: readonly string[];
  /** Human-readable summary of the verdict. */
  summary: string;
  /** Reference time used for validation. */
  validatedAt: number;
  /** Resolved local-time details when `localDateTime` was provided and valid. */
  resolution?: PayrollLocalDateTimeResolution;
  /** Normalized schedule when validation succeeds. */
  normalizedSchedule?: NormalizedPayrollSchedule;
}

/**
 * Thrown when payroll schedule timezone validation fails. Carries every issue
 * found while exposing only safe codes, field names, and static messages.
 */
export class PayrollScheduleTimezoneValidationError extends ZkPayrollError {
  public readonly issues: readonly PayrollScheduleTimezoneValidationIssue[];

  constructor(issues: readonly PayrollScheduleTimezoneValidationIssue[]) {
    const first = issues.find((issue) => issue.severity === "error") ?? issues[0];
    super(
      first?.message ?? "Payroll schedule timezone validation failed.",
      first?.code ?? PayrollScheduleTimezoneIssueCode.INVALID_INPUT,
      { issueCount: issues.length }
    );
    this.name = "PayrollScheduleTimezoneValidationError";
    this.issues = Object.freeze([...issues]);
  }
}

/** Returns true when the value is a payroll schedule timezone validation error. */
export function isPayrollScheduleTimezoneValidationError(
  error: unknown
): error is PayrollScheduleTimezoneValidationError {
  return error instanceof PayrollScheduleTimezoneValidationError;
}

const SCHEDULE_FREQUENCIES: readonly PayrollScheduleFrequency[] = [
  "monthly",
  "semi_monthly",
  "bi_weekly",
  "weekly",
  "quarterly",
  "custom",
];

function makeIssue(
  code: PayrollScheduleTimezoneIssueCode,
  field: string,
  severity: "error" | "warning" = "error"
): PayrollScheduleTimezoneValidationIssue {
  return Object.freeze({
    code,
    field,
    message: PAYROLL_SCHEDULE_TIMEZONE_ISSUE_MESSAGES[code],
    severity,
    critical: severity === "error",
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUsableReferenceTimestamp(value: unknown): value is number {
  return (
    typeof value === "number" && Number.isFinite(value) && Number.isInteger(value) && value >= 0
  );
}

function isScheduleFrequency(value: unknown): value is PayrollScheduleFrequency {
  return (
    typeof value === "string" &&
    SCHEDULE_FREQUENCIES.includes(value as PayrollScheduleFrequency)
  );
}

function isLeadTimeHours(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function parseScheduleTimestamp(
  value: unknown
): { ok: true; timestamp: number } | { ok: false } {
  if (typeof value === "number") {
    return Number.isFinite(value) ? { ok: true, timestamp: value } : { ok: false };
  }
  if (value instanceof Date) {
    const timestamp = value.getTime();
    return Number.isFinite(timestamp) ? { ok: true, timestamp } : { ok: false };
  }
  if (typeof value === "string") {
    if (value.trim() === "") {
      return { ok: false };
    }
    const timestamp = Date.parse(value);
    return Number.isFinite(timestamp) ? { ok: true, timestamp } : { ok: false };
  }
  return { ok: false };
}

/**
 * Validate a payroll schedule timezone request without throwing and accumulate
 * every issue. On success, `normalizedSchedule` contains the canonical UTC
 * schedule and `resolution` contains local-time resolution details when
 * `localDateTime` was supplied.
 */
export function validatePayrollScheduleTimezone(
  input: PayrollScheduleTimezoneInput | null | undefined,
  options: PayrollScheduleTimezoneValidationOptions = {}
): PayrollScheduleTimezoneValidationResult {
  const issues: PayrollScheduleTimezoneValidationIssue[] = [];

  const safeOptions: PayrollScheduleTimezoneValidationOptions = isRecord(options)
    ? options
    : {};
  if (!isRecord(options)) {
    issues.push(makeIssue(PayrollScheduleTimezoneIssueCode.INVALID_OPTION, "options"));
  }

  let referenceTimestamp: number | undefined;
  if (safeOptions.referenceTimestamp !== undefined) {
    if (isUsableReferenceTimestamp(safeOptions.referenceTimestamp)) {
      referenceTimestamp = safeOptions.referenceTimestamp;
    } else {
      issues.push(
        makeIssue(PayrollScheduleTimezoneIssueCode.INVALID_OPTION, "referenceTimestamp")
      );
    }
  }
  const validatedAt = referenceTimestamp ?? Date.now();

  let defaultTimezone = "UTC";
  let timezoneValid = true;
  if (safeOptions.defaultTimezone !== undefined) {
    if (
      typeof safeOptions.defaultTimezone === "string" &&
      isValidPayrollTimezone(safeOptions.defaultTimezone)
    ) {
      defaultTimezone = normalizePayrollTimezone(safeOptions.defaultTimezone);
    } else {
      timezoneValid = false;
      issues.push(makeIssue(PayrollScheduleTimezoneIssueCode.INVALID_TIMEZONE, "defaultTimezone"));
    }
  }

  let defaultFrequency: PayrollScheduleFrequency | undefined;
  if (safeOptions.defaultFrequency !== undefined) {
    if (isScheduleFrequency(safeOptions.defaultFrequency)) {
      defaultFrequency = safeOptions.defaultFrequency;
    } else {
      issues.push(
        makeIssue(PayrollScheduleTimezoneIssueCode.INVALID_FREQUENCY, "defaultFrequency")
      );
    }
  }

  let defaultLeadTimeHours: number | undefined;
  if (safeOptions.defaultLeadTimeHours !== undefined) {
    if (isLeadTimeHours(safeOptions.defaultLeadTimeHours)) {
      defaultLeadTimeHours = safeOptions.defaultLeadTimeHours;
    } else {
      issues.push(
        makeIssue(PayrollScheduleTimezoneIssueCode.INVALID_LEAD_TIME, "defaultLeadTimeHours")
      );
    }
  }

  let ambiguousTime: PayrollLocalTimeDisambiguation | undefined;
  if (safeOptions.ambiguousTime !== undefined) {
    if (
      safeOptions.ambiguousTime === "earlier" ||
      safeOptions.ambiguousTime === "later" ||
      safeOptions.ambiguousTime === "reject"
    ) {
      ambiguousTime = safeOptions.ambiguousTime;
    } else {
      issues.push(makeIssue(PayrollScheduleTimezoneIssueCode.INVALID_OPTION, "ambiguousTime"));
    }
  }

  let nonexistentTime: PayrollNonexistentTimePolicy | undefined;
  if (safeOptions.nonexistentTime !== undefined) {
    if (
      safeOptions.nonexistentTime === "shift_forward" ||
      safeOptions.nonexistentTime === "reject"
    ) {
      nonexistentTime = safeOptions.nonexistentTime;
    } else {
      issues.push(makeIssue(PayrollScheduleTimezoneIssueCode.INVALID_OPTION, "nonexistentTime"));
    }
  }

  if (safeOptions.strict !== undefined && typeof safeOptions.strict !== "boolean") {
    issues.push(makeIssue(PayrollScheduleTimezoneIssueCode.INVALID_OPTION, "strict"));
  }

  let request: PayrollScheduleTimezoneInput;
  let requestUsable = true;
  if (input === undefined || input === null) {
    request = {};
  } else if (isRecord(input)) {
    request = input as PayrollScheduleTimezoneInput;
  } else {
    request = {};
    requestUsable = false;
    issues.push(makeIssue(PayrollScheduleTimezoneIssueCode.INVALID_INPUT, "input"));
  }

  let timezone = defaultTimezone;
  if (requestUsable && request.timezone !== undefined) {
    if (typeof request.timezone !== "string") {
      timezoneValid = false;
      issues.push(makeIssue(PayrollScheduleTimezoneIssueCode.INVALID_TIMEZONE, "timezone"));
    } else if (request.timezone.trim() !== "") {
      if (isValidPayrollTimezone(request.timezone)) {
        timezone = normalizePayrollTimezone(request.timezone);
        timezoneValid = true;
      } else {
        timezoneValid = false;
        issues.push(makeIssue(PayrollScheduleTimezoneIssueCode.INVALID_TIMEZONE, "timezone"));
      }
    }
  }

  let explicitExecutionTimestamp: number | undefined;
  let resolution: PayrollLocalDateTimeResolution | undefined;
  const localDateTime = requestUsable ? request.localDateTime : undefined;
  const date = requestUsable ? request.date : undefined;
  const hasLocalDateTime = localDateTime !== undefined && localDateTime !== null;
  const hasDate = date !== undefined && date !== null;

  if (hasLocalDateTime && hasDate) {
    issues.push(
      makeIssue(
        PayrollScheduleTimezoneIssueCode.DATE_AND_LOCAL_TIME_BOTH_PROVIDED,
        "localDateTime",
        "warning"
      )
    );
  }

  if (hasLocalDateTime) {
    if (!isValidPayrollLocalDateTime(localDateTime)) {
      issues.push(makeIssue(PayrollScheduleTimezoneIssueCode.INVALID_LOCAL_TIME, "localDateTime"));
    } else if (timezoneValid) {
      try {
        resolution = resolvePayrollLocalDateTime(localDateTime, timezone, {
          ambiguousTime,
          nonexistentTime,
        });
        explicitExecutionTimestamp = resolution.timestamp;
        if (resolution.ambiguous) {
          issues.push(
            makeIssue(
              PayrollScheduleTimezoneIssueCode.AMBIGUOUS_LOCAL_TIME,
              "localDateTime",
              "warning"
            )
          );
        }
        if (resolution.shiftedForward) {
          issues.push(
            makeIssue(
              PayrollScheduleTimezoneIssueCode.NONEXISTENT_LOCAL_TIME,
              "localDateTime",
              "warning"
            )
          );
        }
      } catch (error) {
        if (error instanceof PayrollTimezoneBoundaryError) {
          switch (error.details.reason) {
            case "ambiguous_local_time":
              issues.push(
                makeIssue(PayrollScheduleTimezoneIssueCode.AMBIGUOUS_LOCAL_TIME, "localDateTime")
              );
              break;
            case "nonexistent_local_time":
              issues.push(
                makeIssue(PayrollScheduleTimezoneIssueCode.NONEXISTENT_LOCAL_TIME, "localDateTime")
              );
              break;
            case "invalid_timezone":
              issues.push(makeIssue(PayrollScheduleTimezoneIssueCode.INVALID_TIMEZONE, "timezone"));
              break;
            default:
              issues.push(
                makeIssue(PayrollScheduleTimezoneIssueCode.INVALID_LOCAL_TIME, "localDateTime")
              );
          }
        } else {
          issues.push(
            makeIssue(PayrollScheduleTimezoneIssueCode.INVALID_LOCAL_TIME, "localDateTime")
          );
        }
      }
    }
  }

  if (hasDate) {
    const parsedDate = parseScheduleTimestamp(request.date);
    if (!parsedDate.ok) {
      issues.push(makeIssue(PayrollScheduleTimezoneIssueCode.INVALID_DATE, "date"));
    } else if (!hasLocalDateTime) {
      explicitExecutionTimestamp = parsedDate.timestamp;
    }
  }

  if (requestUsable && request.cutoffTimestamp !== undefined && request.cutoffTimestamp !== null) {
    const parsedCutoff = parseScheduleTimestamp(request.cutoffTimestamp);
    if (!parsedCutoff.ok) {
      issues.push(makeIssue(PayrollScheduleTimezoneIssueCode.INVALID_CUTOFF, "cutoffTimestamp"));
    } else if (
      explicitExecutionTimestamp !== undefined &&
      parsedCutoff.timestamp >= explicitExecutionTimestamp
    ) {
      issues.push(
        makeIssue(
          PayrollScheduleTimezoneIssueCode.CUTOFF_NOT_BEFORE_EXECUTION,
          "cutoffTimestamp"
        )
      );
    }
  }

  let frequency: PayrollScheduleFrequency = defaultFrequency ?? "monthly";
  if (requestUsable && request.frequency !== undefined) {
    if (isScheduleFrequency(request.frequency)) {
      frequency = request.frequency;
    } else {
      issues.push(makeIssue(PayrollScheduleTimezoneIssueCode.INVALID_FREQUENCY, "frequency"));
    }
  }

  let leadTimeHours = defaultLeadTimeHours ?? 24;
  if (requestUsable && request.leadTimeHours !== undefined) {
    if (isLeadTimeHours(request.leadTimeHours)) {
      leadTimeHours = request.leadTimeHours;
    } else {
      issues.push(makeIssue(PayrollScheduleTimezoneIssueCode.INVALID_LEAD_TIME, "leadTimeHours"));
    }
  }

  if (
    requestUsable &&
    request.periodLabel !== undefined &&
    typeof request.periodLabel !== "string"
  ) {
    issues.push(makeIssue(PayrollScheduleTimezoneIssueCode.INVALID_PERIOD_LABEL, "periodLabel"));
  }

  const normalized = safeOptions.strict === true
    ? issues.map((entry) =>
        entry.severity === "warning"
          ? { ...entry, severity: "error" as const, critical: true }
          : entry
      )
    : [...issues];

  let normalizedSchedule: NormalizedPayrollSchedule | undefined;
  if (!normalized.some((entry) => entry.severity === "error")) {
    try {
      normalizedSchedule = normalizePayrollScheduleWithTimezone(
        {
          ...request,
          frequency,
          leadTimeHours,
        },
        {
          defaultTimezone: timezone,
          defaultFrequency: frequency,
          defaultLeadTimeHours: leadTimeHours,
          referenceTimestamp: validatedAt,
          ...(ambiguousTime !== undefined ? { ambiguousTime } : {}),
          ...(nonexistentTime !== undefined ? { nonexistentTime } : {}),
        }
      );
    } catch (error) {
      if (error instanceof PayrollTimezoneBoundaryError) {
        switch (error.details.reason) {
          case "ambiguous_local_time":
            normalized.push(
              makeIssue(PayrollScheduleTimezoneIssueCode.AMBIGUOUS_LOCAL_TIME, "localDateTime")
            );
            break;
          case "nonexistent_local_time":
            normalized.push(
              makeIssue(PayrollScheduleTimezoneIssueCode.NONEXISTENT_LOCAL_TIME, "localDateTime")
            );
            break;
          case "invalid_timezone":
            normalized.push(
              makeIssue(PayrollScheduleTimezoneIssueCode.INVALID_TIMEZONE, "timezone")
            );
            break;
          default:
            normalized.push(
              makeIssue(PayrollScheduleTimezoneIssueCode.INVALID_LOCAL_TIME, "localDateTime")
            );
        }
      } else {
        normalized.push(makeIssue(PayrollScheduleTimezoneIssueCode.INVALID_INPUT, "input"));
      }
    }
  }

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
        ? `Payroll schedule timezone validation failed: ${errors.length} error(s) found.`
        : warnings.length > 0
          ? `Payroll schedule timezone is valid with ${warnings.length} warning(s).`
          : "Payroll schedule timezone is valid.",
    validatedAt,
    ...(resolution !== undefined ? { resolution } : {}),
    ...(normalizedSchedule !== undefined ? { normalizedSchedule } : {}),
  });
}

/**
 * Returns true when the payroll schedule timezone request passes validation.
 */
export function isPayrollScheduleTimezoneValid(
  input: PayrollScheduleTimezoneInput | null | undefined,
  options: PayrollScheduleTimezoneValidationOptions = {}
): boolean {
  return validatePayrollScheduleTimezone(input, options).isValid;
}

/**
 * Validates a payroll schedule timezone request and throws on failure.
 *
 * @returns The validation result when valid.
 * @throws {PayrollScheduleTimezoneValidationError} when validation fails,
 *   carrying every issue.
 */
export function assertValidPayrollScheduleTimezone(
  input: PayrollScheduleTimezoneInput | null | undefined,
  options: PayrollScheduleTimezoneValidationOptions = {}
): PayrollScheduleTimezoneValidationResult {
  const result = validatePayrollScheduleTimezone(input, options);
  if (!result.isValid) {
    throw new PayrollScheduleTimezoneValidationError(result.issues);
  }
  return result;
}
