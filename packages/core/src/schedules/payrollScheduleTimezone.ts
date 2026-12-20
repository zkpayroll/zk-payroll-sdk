/**
 * Payroll Schedule Timezone Handling (#1184)
 *
 * Timezone-aware helpers for converting between payroll schedule wall-clock
 * times and UTC instants. Payroll period boundaries remain canonical UTC
 * boundaries; these helpers describe and resolve schedule inputs expressed in
 * an IANA timezone, including daylight-saving transitions.
 *
 * DST safety:
 * - Local times that do not exist because of a spring-forward gap are rejected
 *   by default (`nonexistentTime: "reject"`), or shifted forward when
 *   `nonexistentTime: "shift_forward"` is requested.
 * - Local times that occur twice because of a fall-back overlap are rejected by
 *   default (`ambiguousTime: "reject"`), or resolved to `"earlier"`/`"later"`.
 *
 * Privacy: timezone results and errors contain only timezone identifiers,
 * timestamps, offsets, and schedule metadata. They never include employee,
 * recipient, salary, proof, or payroll draft data.
 *
 * @module
 */

import { PayrollTimezoneBoundaryError } from "../payroll/errors";
import {
  isValidTimezone,
  normalizePayrollSchedule,
  type NormalizedPayrollSchedule,
  type RawPayrollScheduleInput,
  type ScheduleNormalizerOptions,
} from "./scheduleNormalizer";

const DAY_MS = 24 * 60 * 60 * 1000;
const TIMEZONE_PATTERN = /^[A-Za-z_+-]+(?:\/[A-Za-z_.+-]+)*$/;

/** A local wall-clock date and time in a named IANA timezone. */
export interface PayrollLocalDateTime {
  year: number;
  /** Month of year (1-12). */
  month: number;
  /** Day of month (1-31, validated against the month). */
  day: number;
  /** Hour of day (0-23). */
  hour: number;
  /** Minute of hour (0-59). */
  minute: number;
  /** Second of minute (0-59). Defaults to 0. */
  second?: number;
  /** Millisecond of second (0-999). Defaults to 0. */
  millisecond?: number;
}

type CompleteLocalDateTime = Required<PayrollLocalDateTime>;

/** How to resolve a local time that occurs twice during a fall-back overlap. */
export type PayrollLocalTimeDisambiguation = "earlier" | "later" | "reject";

/** How to resolve a local time that does not exist during a spring-forward gap. */
export type PayrollNonexistentTimePolicy = "shift_forward" | "reject";

/** Options controlling DST resolution for a local wall-clock time. */
export interface ResolvePayrollLocalDateTimeOptions {
  /** Ambiguous fall-back times: reject (default), or choose earlier/later. */
  ambiguousTime?: PayrollLocalTimeDisambiguation;
  /** Nonexistent spring-forward times: reject (default), or shift forward. */
  nonexistentTime?: PayrollNonexistentTimePolicy;
}

/** Result of resolving a local wall-clock time in an IANA timezone. */
export interface PayrollLocalDateTimeResolution {
  /** Resolved UTC instant in Unix milliseconds. */
  timestamp: number;
  /** Normalized IANA timezone identifier. */
  timezone: string;
  /** UTC offset in minutes at the resolved instant. */
  offsetMinutes: number;
  /** Local wall-clock time at the resolved instant. */
  localDateTime: PayrollLocalDateTime;
  /** True when the requested local time occurred twice. */
  ambiguous: boolean;
  /** True when a nonexistent local time was shifted forward. */
  shiftedForward: boolean;
  /** Which occurrence was selected for an ambiguous local time. */
  disambiguation?: "earlier" | "later";
}

/** Raw schedule input that may specify a local wall-clock time. */
export interface PayrollScheduleTimezoneInput extends RawPayrollScheduleInput {
  /**
   * Optional local wall-clock execution time in `timezone`. When provided it
   * takes precedence over `date`.
   */
  localDateTime?: PayrollLocalDateTime;
}

/** Options for `normalizePayrollScheduleWithTimezone`. */
export interface PayrollScheduleTimezoneOptions extends ScheduleNormalizerOptions {
  /** Ambiguous fall-back times: reject (default), or choose earlier/later. */
  ambiguousTime?: PayrollLocalTimeDisambiguation;
  /** Nonexistent spring-forward times: reject (default), or shift forward. */
  nonexistentTime?: PayrollNonexistentTimePolicy;
}

function invalidWindowError(
  message: string,
  timezone: string,
  details: { startTime?: number; endTime?: number } = {}
): PayrollTimezoneBoundaryError {
  return new PayrollTimezoneBoundaryError(
    message,
    { timezone },
    { timezone, ...details, reason: "invalid_window" }
  );
}

function invalidTimezoneError(timezone: unknown): PayrollTimezoneBoundaryError {
  return new PayrollTimezoneBoundaryError(
    'Invalid or unsupported payroll timezone. Provide a valid IANA identifier such as "America/New_York".',
    { timezone: typeof timezone === "string" ? timezone.trim() : undefined },
    {
      timezone: typeof timezone === "string" ? timezone.trim() : undefined,
      reason: "invalid_timezone",
    }
  );
}

/**
 * Returns true when `timezone` is a non-empty, recognized IANA timezone
 * identifier. Surrounding whitespace is ignored.
 */
export function isValidPayrollTimezone(timezone: unknown): timezone is string {
  if (typeof timezone !== "string") {
    return false;
  }
  const trimmed = timezone.trim();
  if (trimmed.length === 0 || trimmed.length > 255 || !TIMEZONE_PATTERN.test(trimmed)) {
    return false;
  }
  return isValidTimezone(trimmed);
}

/**
 * Returns the trimmed IANA timezone identifier or throws
 * `PayrollTimezoneBoundaryError` with reason `invalid_timezone`.
 */
export function normalizePayrollTimezone(timezone: string): string {
  if (!isValidPayrollTimezone(timezone)) {
    throw invalidTimezoneError(timezone);
  }
  return timezone.trim();
}

function assertIntegerTimestamp(value: number, timezone: string): number {
  if (!Number.isInteger(value) || !Number.isFinite(value)) {
    throw invalidWindowError(
      "Payroll timestamp must be a finite integer Unix millisecond value.",
      timezone,
      { startTime: value }
    );
  }
  return value;
}

function normalizeLocalDateTimeParts(
  value: PayrollLocalDateTime,
  timezone: string
): CompleteLocalDateTime {
  if (!value || typeof value !== "object") {
    throw invalidWindowError("Payroll local date time must be an object.", timezone);
  }

  const year = value.year;
  const month = value.month;
  const day = value.day;
  const hour = value.hour;
  const minute = value.minute;
  const second = value.second ?? 0;
  const millisecond = value.millisecond ?? 0;

  const integers = [year, month, day, hour, minute, second, millisecond];
  if (!integers.every((part) => typeof part === "number" && Number.isInteger(part))) {
    throw invalidWindowError(
      "Payroll local date time fields must be finite integer values.",
      timezone
    );
  }

  if (year < 1970 || year > 2999) {
    throw invalidWindowError(
      "Payroll local date time year must be between 1970 and 2999.",
      timezone
    );
  }
  if (month < 1 || month > 12) {
    throw invalidWindowError("Payroll local date time month must be between 1 and 12.", timezone);
  }

  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day < 1 || day > daysInMonth) {
    throw invalidWindowError(
      "Payroll local date time day is not valid for the selected month.",
      timezone
    );
  }
  if (hour < 0 || hour > 23) {
    throw invalidWindowError("Payroll local date time hour must be between 0 and 23.", timezone);
  }
  if (minute < 0 || minute > 59) {
    throw invalidWindowError(
      "Payroll local date time minute must be between 0 and 59.",
      timezone
    );
  }
  if (second < 0 || second > 59) {
    throw invalidWindowError(
      "Payroll local date time second must be between 0 and 59.",
      timezone
    );
  }
  if (millisecond < 0 || millisecond > 999) {
    throw invalidWindowError(
      "Payroll local date time millisecond must be between 0 and 999.",
      timezone
    );
  }

  return { year, month, day, hour, minute, second, millisecond };
}

/** Returns true when `value` is a valid local wall-clock date and time. */
export function isValidPayrollLocalDateTime(value: unknown): value is PayrollLocalDateTime {
  if (!value || typeof value !== "object") {
    return false;
  }
  try {
    normalizeLocalDateTimeParts(value as PayrollLocalDateTime, "UTC");
    return true;
  } catch {
    return false;
  }
}

function toWallClockMs(parts: CompleteLocalDateTime): number {
  return Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
    parts.millisecond
  );
}

function getZonedParts(
  timestamp: number,
  timezone: string
): Pick<CompleteLocalDateTime, "year" | "month" | "day" | "hour" | "minute" | "second"> {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const parts = formatter.formatToParts(new Date(timestamp));
  const get = (type: Intl.DateTimeFormatPartTypes): number => {
    const part = parts.find((entry) => entry.type === type);
    return part ? Number(part.value) : 0;
  };
  const hour = get("hour");
  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour: hour === 24 ? 0 : hour,
    minute: get("minute"),
    second: get("second"),
  };
}

function localDateTimesEqual(a: CompleteLocalDateTime, b: CompleteLocalDateTime): boolean {
  return (
    a.year === b.year &&
    a.month === b.month &&
    a.day === b.day &&
    a.hour === b.hour &&
    a.minute === b.minute &&
    a.second === b.second &&
    a.millisecond === b.millisecond
  );
}

/**
 * Returns the UTC offset in minutes for `timezone` at `timestamp`.
 * Positive values are east of UTC (for example `Asia/Kathmandu` returns 345).
 */
export function getPayrollTimezoneOffsetMinutes(timezone: string, timestamp: number): number {
  const tz = normalizePayrollTimezone(timezone);
  assertIntegerTimestamp(timestamp, tz);

  const zoned = getZonedParts(timestamp, tz);
  const asUtc = Date.UTC(
    zoned.year,
    zoned.month - 1,
    zoned.day,
    zoned.hour,
    zoned.minute,
    zoned.second,
    0
  );
  const date = new Date(timestamp);
  const truncated = timestamp - date.getUTCMilliseconds();
  return Math.round((asUtc - truncated) / 60000);
}

/**
 * Converts a UTC instant in Unix milliseconds into the local wall-clock date
 * and time observed in `timezone`.
 */
export function convertInstantToPayrollLocalDateTime(
  timestamp: number,
  timezone: string
): PayrollLocalDateTime {
  const tz = normalizePayrollTimezone(timezone);
  assertIntegerTimestamp(timestamp, tz);
  const zoned = getZonedParts(timestamp, tz);
  return {
    ...zoned,
    millisecond: new Date(timestamp).getUTCMilliseconds(),
  };
}

/**
 * Resolves a local wall-clock date and time in an IANA timezone to a UTC
 * instant. Handles daylight-saving gaps and overlaps explicitly.
 *
 * - By default, ambiguous fall-back times and nonexistent spring-forward times
 *   throw `PayrollTimezoneBoundaryError` with reason `ambiguous_local_time` or
 *   `nonexistent_local_time`.
 * - Set `ambiguousTime: "earlier" | "later"` to select an occurrence, or
 *   `nonexistentTime: "shift_forward"` to move the time forward past the gap.
 */
export function resolvePayrollLocalDateTime(
  localDateTime: PayrollLocalDateTime,
  timezone: string,
  options: ResolvePayrollLocalDateTimeOptions = {}
): PayrollLocalDateTimeResolution {
  const tz = normalizePayrollTimezone(timezone);
  const local = normalizeLocalDateTimeParts(localDateTime, tz);

  const ambiguousPolicy = options.ambiguousTime ?? "reject";
  if (
    ambiguousPolicy !== "earlier" &&
    ambiguousPolicy !== "later" &&
    ambiguousPolicy !== "reject"
  ) {
    throw invalidWindowError(
      'Ambiguous local time policy must be "earlier", "later", or "reject".',
      tz
    );
  }

  const nonexistentPolicy = options.nonexistentTime ?? "reject";
  if (nonexistentPolicy !== "shift_forward" && nonexistentPolicy !== "reject") {
    throw invalidWindowError(
      'Nonexistent local time policy must be "shift_forward" or "reject".',
      tz
    );
  }

  const wallMs = toWallClockMs(local);
  const offsets = new Set<number>();
  for (const delta of [-2 * DAY_MS, -DAY_MS, 0, DAY_MS, 2 * DAY_MS]) {
    offsets.add(getPayrollTimezoneOffsetMinutes(tz, wallMs + delta));
  }

  const candidateTimestamps = new Set<number>();
  for (const offset of offsets) {
    candidateTimestamps.add(wallMs - offset * 60000);
  }

  const validTimestampFor = (candidate: number): CompleteLocalDateTime | undefined => {
    const zoned = convertInstantToPayrollLocalDateTime(candidate, tz);
    const complete: CompleteLocalDateTime = {
      year: zoned.year,
      month: zoned.month,
      day: zoned.day,
      hour: zoned.hour,
      minute: zoned.minute,
      second: zoned.second ?? 0,
      millisecond: zoned.millisecond ?? 0,
    };
    return localDateTimesEqual(complete, local) ? complete : undefined;
  };

  const validCandidates = [...candidateTimestamps]
    .filter((candidate) => validTimestampFor(candidate) !== undefined)
    .sort((a, b) => a - b);

  const buildResolution = (
    timestamp: number,
    ambiguous: boolean,
    shiftedForward: boolean,
    disambiguation?: "earlier" | "later"
  ): PayrollLocalDateTimeResolution =>
    Object.freeze({
      timestamp,
      timezone: tz,
      offsetMinutes: getPayrollTimezoneOffsetMinutes(tz, timestamp),
      localDateTime: convertInstantToPayrollLocalDateTime(timestamp, tz),
      ambiguous,
      shiftedForward,
      ...(disambiguation !== undefined ? { disambiguation } : {}),
    });

  if (validCandidates.length > 1) {
    if (ambiguousPolicy === "reject") {
      throw new PayrollTimezoneBoundaryError(
        `Local time is ambiguous in timezone "${tz}" because of a daylight-saving fall-back. Choose an earlier or later offset.`,
        { timezone: tz },
        { timezone: tz, startTime: wallMs, reason: "ambiguous_local_time" }
      );
    }
    const timestamp =
      ambiguousPolicy === "earlier"
        ? validCandidates[0]
        : validCandidates[validCandidates.length - 1];
    return buildResolution(timestamp, true, false, ambiguousPolicy);
  }

  if (validCandidates.length === 1) {
    return buildResolution(validCandidates[0], false, false);
  }

  if (nonexistentPolicy === "reject") {
    throw new PayrollTimezoneBoundaryError(
      `Local time does not exist in timezone "${tz}" because of a daylight-saving spring-forward gap.`,
      { timezone: tz },
      { timezone: tz, startTime: wallMs, reason: "nonexistent_local_time" }
    );
  }

  const shiftedCandidates: Array<{ timestamp: number; localWallMs: number }> = [];
  for (const candidate of candidateTimestamps) {
    const actual = convertInstantToPayrollLocalDateTime(candidate, tz);
    const localWallMs = toWallClockMs({
      year: actual.year,
      month: actual.month,
      day: actual.day,
      hour: actual.hour,
      minute: actual.minute,
      second: actual.second ?? 0,
      millisecond: actual.millisecond ?? 0,
    });
    if (localWallMs >= wallMs) {
      shiftedCandidates.push({ timestamp: candidate, localWallMs });
    }
  }
  shiftedCandidates.sort((a, b) => a.timestamp - b.timestamp);

  if (shiftedCandidates.length === 0) {
    throw new PayrollTimezoneBoundaryError(
      `Local time does not exist in timezone "${tz}" and could not be shifted forward.`,
      { timezone: tz },
      { timezone: tz, startTime: wallMs, reason: "nonexistent_local_time" }
    );
  }

  return buildResolution(shiftedCandidates[0].timestamp, false, true);
}

/**
 * Normalizes a payroll schedule whose execution time may be supplied as a
 * local wall-clock time in its timezone. When `input.localDateTime` is present,
 * it is resolved to a UTC instant first (with explicit DST handling) and then
 * normalized using `normalizePayrollSchedule`.
 *
 * Payroll period labels and cycle bounds remain canonical UTC values.
 */
export function normalizePayrollScheduleWithTimezone(
  input: PayrollScheduleTimezoneInput = {},
  options: PayrollScheduleTimezoneOptions = {}
): NormalizedPayrollSchedule {
  const { ambiguousTime, nonexistentTime, ...scheduleOptions } = options;
  const { localDateTime, ...rawInput } = input;

  let date = rawInput.date;
  let effectiveOptions: ScheduleNormalizerOptions = scheduleOptions;
  if (localDateTime !== undefined && localDateTime !== null) {
    const hasExplicitTimezone =
      typeof rawInput.timezone === "string" && rawInput.timezone.trim() !== "";
    const timezone = hasExplicitTimezone
      ? (rawInput.timezone as string).trim()
      : typeof scheduleOptions.defaultTimezone === "string" &&
          scheduleOptions.defaultTimezone.trim() !== ""
        ? scheduleOptions.defaultTimezone.trim()
        : "UTC";
    const resolution = resolvePayrollLocalDateTime(localDateTime, timezone, {
      ambiguousTime,
      nonexistentTime,
    });
    date = resolution.timestamp;
    if (!hasExplicitTimezone) {
      effectiveOptions = { ...scheduleOptions, defaultTimezone: timezone };
    }
  }

  return normalizePayrollSchedule({ ...rawInput, date }, effectiveOptions);
}
