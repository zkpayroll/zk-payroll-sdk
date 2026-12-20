# Payroll Schedule Timezone Handling (#1184, #1185, #1186)

Payroll cycles and period identifiers are defined on canonical UTC boundaries,
but operators configure schedules in local IANA timezones. The SDK resolves
local wall-clock schedule times to UTC instants with explicit daylight-saving
handling, validates timezone-aware schedule inputs, and keeps display timezone
metadata separate from canonical period boundaries.

## Canonical boundaries vs. display timezones

- Payroll periods are always `UTC` (`PAYROLL_TIMEZONE === "UTC"`). Period
  identifiers such as `2026-09` resolve from the UTC calendar; a local display
  offset never changes which UTC period a timestamp belongs to. For example,
  `2026-09-30T23:30:00-04:00` is `2026-10-01T03:30:00Z` and therefore resolves
  to period `2026-10`.
- `normalizePayrollSchedule()` normalizes timezone identifiers, trims
  whitespace, defaults to `UTC`, and computes execution/cutoff timestamps from
  elapsed milliseconds. Cutoff lead time is not affected by DST wall-clock
  shifts, and cycle bounds are computed in UTC.
- `formatPeriodWithOptions(period, { timeZone })` validates an optional display
  timezone with `assertValidTimeZone()` and reports it as display context only;
  it never shifts the canonical period.
- `assertPayrollTimezoneBoundary({ timezone, startTime, endTime })` validates a
  window and rejects windows whose UTC offset changes across a timezone
  transition. Windows that end or start exactly at the transition are accepted.
  It returns the normalized timezone, start/end offsets in minutes, and whether
  the window crosses a boundary.

```typescript
import {
  PAYROLL_TIMEZONE,
  formatPeriodWithOptions,
  isTimestampInPeriod,
  resolvePeriodForTimestamp,
} from "@zk-payroll/core";

PAYROLL_TIMEZONE; // "UTC"
resolvePeriodForTimestamp(Date.parse("2026-09-30T23:30:00.000-04:00")); // "2026-10"
isTimestampInPeriod(Date.parse("2026-10-01T00:00:00.000Z"), "2026-09"); // false
formatPeriodWithOptions("2026-09", { style: "full", timeZone: "America/New_York" });
// "September 2026"
```

## Resolving local wall-clock times

Use the timezone helpers when a schedule is expressed as a local time such as
"09:30 in America/New_York" rather than an ISO offset timestamp.

```typescript
import {
  convertInstantToPayrollLocalDateTime,
  getPayrollTimezoneOffsetMinutes,
  isValidPayrollTimezone,
  normalizePayrollScheduleWithTimezone,
  resolvePayrollLocalDateTime,
} from "@zk-payroll/core";

isValidPayrollTimezone("  America/New_York  "); // true
getPayrollTimezoneOffsetMinutes("Asia/Kathmandu", Date.parse("2026-06-15T12:00:00.000Z")); // 345
getPayrollTimezoneOffsetMinutes("America/New_York", Date.parse("2026-01-15T12:00:00.000Z")); // -300

const resolved = resolvePayrollLocalDateTime(
  { year: 2026, month: 9, day: 15, hour: 9, minute: 30 },
  "America/New_York"
);
resolved.timestamp; // 2026-09-15T13:30:00.000Z
resolved.offsetMinutes; // -240
resolved.ambiguous; // false
resolved.shiftedForward; // false

convertInstantToPayrollLocalDateTime(resolved.timestamp, "America/New_York");
// { year: 2026, month: 9, day: 15, hour: 9, minute: 30, second: 0, millisecond: 0 }

const schedule = normalizePayrollScheduleWithTimezone({
  localDateTime: { year: 2026, month: 9, day: 15, hour: 9, minute: 30 },
  timezone: "America/New_York",
  periodLabel: "2026-09",
});
```

`normalizePayrollScheduleWithTimezone()` accepts all `RawPayrollScheduleInput`
fields plus `localDateTime`. When `localDateTime` is present it takes
precedence over `date`; the timezone is resolved from `input.timezone`, then
`defaultTimezone`, then `UTC`. The result is the same canonical
`NormalizedPayrollSchedule` returned by `normalizePayrollSchedule()`.

`isValidPayrollTimezone()` accepts recognized IANA identifiers (trimmed) and
rejects malformed, blank, or unknown identifiers. `normalizePayrollTimezone()`
returns the trimmed identifier or throws `PayrollTimezoneBoundaryError` with
`details.reason === "invalid_timezone"`.

## Daylight-saving transitions

Local wall-clock times are not always uniquely or validly mapped to UTC
instants. Resolution policies are explicit and default to rejecting unsafe
times.

| Transition | Example (`America/New_York`, 2026) | Default behavior | Opt-in behavior |
| --- | --- | --- | --- |
| Spring-forward gap | `2026-03-08 02:30` does not exist | Throws `PayrollTimezoneBoundaryError` with `reason: "nonexistent_local_time"` | `nonexistentTime: "shift_forward"` resolves to `03:30` EDT (`2026-03-08T07:30:00.000Z`) with `shiftedForward: true` |
| Fall-back overlap | `2026-11-01 01:30` occurs twice | Throws `PayrollTimezoneBoundaryError` with `reason: "ambiguous_local_time"` | `ambiguousTime: "earlier"` selects `05:30Z` (EDT, `-240`); `"later"` selects `06:30Z` (EST, `-300`); result has `ambiguous: true` and `disambiguation` |

```typescript
const shifted = resolvePayrollLocalDateTime(
  { year: 2026, month: 3, day: 8, hour: 2, minute: 30 },
  "America/New_York",
  { nonexistentTime: "shift_forward" }
);
shifted.shiftedForward; // true
shifted.localDateTime; // 03:30 EDT

const earlier = resolvePayrollLocalDateTime(
  { year: 2026, month: 11, day: 1, hour: 1, minute: 30 },
  "America/New_York",
  { ambiguousTime: "earlier" }
);
earlier.timestamp; // 2026-11-01T05:30:00.000Z
```

## Validation

`validatePayrollScheduleTimezone()` validates a timezone-aware schedule request
and its options without throwing. It accumulates every issue and returns a
sorted, frozen result:

```typescript
import {
  PayrollScheduleTimezoneIssueCode,
  assertValidPayrollScheduleTimezone,
  validatePayrollScheduleTimezone,
} from "@zk-payroll/core";

const result = validatePayrollScheduleTimezone(
  {
    localDateTime: { year: 2026, month: 9, day: 15, hour: 9, minute: 30 },
    timezone: "America/New_York",
    periodLabel: "2026-09",
  },
  { referenceTimestamp: Date.parse("2026-09-01T00:00:00.000Z") }
);

if (!result.isValid) {
  for (const issue of result.issues) {
    console.error(issue.field, issue.code, issue.message);
  }
}

assertValidPayrollScheduleTimezone({
  date: "2026-09-15T00:00:00.000Z",
  timezone: "UTC",
});
```

### Rules

- `timezone` (or `defaultTimezone`) must be a valid IANA identifier. Blank input
  timezone falls back to `defaultTimezone`, then `UTC`.
- `localDateTime` components must form a valid calendar date and clock time
  (year `1970`-`2999`, month `1`-`12`, day valid for the month, hour `0`-`23`,
  minute/second `0`-`59`, millisecond `0`-`999`).
- Ambiguous fall-back times and nonexistent spring-forward times are errors
  under the default rejection policies. When resolved deterministically with
  `ambiguousTime: "earlier" | "later"` or `nonexistentTime: "shift_forward"`,
  they are reported as warnings and the resolution is returned in
  `result.resolution`.
- `date` must be a valid ISO date string, finite epoch-millisecond number, or
  valid `Date`. Providing both `date` and `localDateTime` emits a warning;
  `localDateTime` takes precedence.
- `cutoffTimestamp`, when provided, must be a valid timestamp strictly before
  the explicit execution timestamp.
- `frequency` must be one of `monthly`, `semi_monthly`, `bi_weekly`, `weekly`,
  `quarterly`, or `custom`.
- `leadTimeHours` must be a non-negative finite number.
- `periodLabel`, when provided, must be a string.
- Validation options (`referenceTimestamp`, `defaultTimezone`,
  `defaultFrequency`, `defaultLeadTimeHours`, `ambiguousTime`,
  `nonexistentTime`, `strict`) must have valid values.
- Under `strict: true`, every warning becomes an error (`critical: true`).
- On success, `result.normalizedSchedule` contains the canonical UTC schedule.
  `result.validatedAt` is the reference timestamp used (defaults to
  `Date.now()`).

### Issue codes

`PayrollScheduleTimezoneIssueCode` exposes stable codes; messages come from a
static map so no caller-supplied values are echoed.

| Code | Meaning |
| --- | --- |
| `PAYROLL_SCHEDULE_TIMEZONE_INPUT_INVALID` | Request input is not an object |
| `PAYROLL_SCHEDULE_TIMEZONE_INVALID` | Timezone is not a recognized IANA identifier |
| `PAYROLL_SCHEDULE_DATE_INVALID` | `date` cannot be parsed |
| `PAYROLL_SCHEDULE_LOCAL_TIME_INVALID` | `localDateTime` has invalid components |
| `PAYROLL_SCHEDULE_LOCAL_TIME_AMBIGUOUS` | Fall-back overlap (error by default, warning when resolved) |
| `PAYROLL_SCHEDULE_LOCAL_TIME_NONEXISTENT` | Spring-forward gap (error by default, warning when shifted) |
| `PAYROLL_SCHEDULE_CUTOFF_INVALID` | `cutoffTimestamp` cannot be parsed |
| `PAYROLL_SCHEDULE_CUTOFF_NOT_BEFORE_EXECUTION` | Cutoff is not before execution |
| `PAYROLL_SCHEDULE_FREQUENCY_INVALID` | Unsupported frequency |
| `PAYROLL_SCHEDULE_LEAD_TIME_INVALID` | Invalid lead time hours |
| `PAYROLL_SCHEDULE_PERIOD_LABEL_INVALID` | Period label is not a string |
| `PAYROLL_SCHEDULE_TIMEZONE_OPTION_INVALID` | Invalid validation/normalization option |
| `PAYROLL_SCHEDULE_DATE_AND_LOCAL_TIME_BOTH_PROVIDED` | Both date inputs supplied (warning) |

`isPayrollScheduleTimezoneValid()` returns the boolean verdict.
`assertValidPayrollScheduleTimezone()` throws
`PayrollScheduleTimezoneValidationError` (extending `ZkPayrollError`) with the
typed `issues` list and the first error code. Use
`isPayrollScheduleTimezoneValidationError()` to narrow the thrown value.

## Errors

- Invalid timezone identifiers and local-time resolution failures throw
  `PayrollTimezoneBoundaryError` with `code: "PAYROLL_TIMEZONE_BOUNDARY"` and
  `details.reason` set to `"invalid_timezone"`, `"invalid_window"`,
  `"ambiguous_local_time"`, or `"nonexistent_local_time"`.
- Existing `assertPayrollTimezoneBoundary()` uses the same error type with
  reason `"boundary_crossing"` when a window spans an offset change.
- Validation failures throw `PayrollScheduleTimezoneValidationError` with
  `issues` frozen in place.

## Privacy

Schedule timezone results, issues, summaries, and error contexts contain only
timezone identifiers, offsets, timestamps, local wall-clock components, field
names, and stable codes. They never include employee identifiers, recipient
addresses, salary amounts, proof inputs, or free-text payroll notes, even when
the rejected request contains them.
