import {
  PAYROLL_SCHEDULE_TIMEZONE_ISSUE_MESSAGES,
  PayrollScheduleTimezoneIssueCode,
  PayrollScheduleTimezoneValidationError,
  assertValidPayrollScheduleTimezone,
  isPayrollScheduleTimezoneValid,
  validatePayrollScheduleTimezone,
  type PayrollScheduleTimezoneValidationOptions,
} from "../src/schedules/payrollScheduleTimezoneValidation";
import type { PayrollScheduleTimezoneInput } from "../src/schedules/payrollScheduleTimezone";
import { ZkPayrollError } from "../src/core/errors";

const REFERENCE_TIME = Date.parse("2026-09-01T00:00:00.000Z");

function codes(
  issues: readonly { code: string }[]
): string[] {
  return issues.map((issue) => issue.code);
}

describe("Payroll schedule timezone validation (#1185)", () => {
  it("accepts a valid local wall-clock schedule and returns the normalized schedule", () => {
    const result = validatePayrollScheduleTimezone(
      {
        localDateTime: { year: 2026, month: 9, day: 15, hour: 9, minute: 30 },
        timezone: "America/New_York",
        periodLabel: "2026-09",
      },
      { referenceTimestamp: REFERENCE_TIME }
    );

    expect(result.isValid).toBe(true);
    expect(result.errorCount).toBe(0);
    expect(result.warningCount).toBe(0);
    expect(result.issues).toEqual([]);
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.summary).toBe("Payroll schedule timezone is valid.");
    expect(result.validatedAt).toBe(REFERENCE_TIME);
    expect(result.resolution?.timestamp).toBe(Date.parse("2026-09-15T13:30:00.000Z"));
    expect(result.normalizedSchedule?.executionTimestamp).toBe(
      Date.parse("2026-09-15T13:30:00.000Z")
    );
    expect(result.normalizedSchedule?.timezone).toBe("America/New_York");
    expect(result.normalizedSchedule?.period).toBe("2026-09");
  });

  it("accepts a valid explicit date schedule", () => {
    const result = validatePayrollScheduleTimezone(
      {
        date: "2026-09-15T00:00:00.000Z",
        timezone: "UTC",
        cutoffTimestamp: "2026-09-14T00:00:00.000Z",
      },
      { referenceTimestamp: REFERENCE_TIME }
    );

    expect(result.isValid).toBe(true);
    expect(result.normalizedSchedule?.executionTimestamp).toBe(
      Date.parse("2026-09-15T00:00:00.000Z")
    );
    expect(result.normalizedSchedule?.cutoffTimestamp).toBe(
      Date.parse("2026-09-14T00:00:00.000Z")
    );
  });

  it("rejects an invalid timezone without echoing the rejected value", () => {
    const result = validatePayrollScheduleTimezone(
      {
        date: "2026-09-15T00:00:00.000Z",
        timezone: "Mars/Olympus",
      },
      { referenceTimestamp: REFERENCE_TIME }
    );

    expect(result.isValid).toBe(false);
    expect(codes(result.issues)).toContain(PayrollScheduleTimezoneIssueCode.INVALID_TIMEZONE);
    expect(result.issues[0]).toEqual(
      expect.objectContaining({
        field: "timezone",
        severity: "error",
        critical: true,
      })
    );
    expect(result.errors.join(" ")).not.toContain("Mars/Olympus");
    expect(result.normalizedSchedule).toBeUndefined();
  });

  it("reports invalid date and cutoff inputs and cutoff ordering", () => {
    const invalidDateAndCutoff = validatePayrollScheduleTimezone(
      {
        date: "not-a-date",
        cutoffTimestamp: "also-not-a-date",
        timezone: "UTC",
      },
      { referenceTimestamp: REFERENCE_TIME }
    );
    expect(invalidDateAndCutoff.isValid).toBe(false);
    expect(codes(invalidDateAndCutoff.issues)).toEqual(
      expect.arrayContaining([
        PayrollScheduleTimezoneIssueCode.INVALID_DATE,
        PayrollScheduleTimezoneIssueCode.INVALID_CUTOFF,
      ])
    );

    const lateCutoff = validatePayrollScheduleTimezone(
      {
        date: "2026-09-15T00:00:00.000Z",
        cutoffTimestamp: "2026-09-15T00:00:00.000Z",
        timezone: "UTC",
      },
      { referenceTimestamp: REFERENCE_TIME }
    );
    expect(lateCutoff.isValid).toBe(false);
    expect(codes(lateCutoff.issues)).toEqual([
      PayrollScheduleTimezoneIssueCode.CUTOFF_NOT_BEFORE_EXECUTION,
    ]);
  });

  it("reports invalid local date-time components", () => {
    const result = validatePayrollScheduleTimezone(
      {
        localDateTime: { year: 2026, month: 2, day: 30, hour: 12, minute: 0 },
        timezone: "UTC",
      },
      { referenceTimestamp: REFERENCE_TIME }
    );

    expect(result.isValid).toBe(false);
    expect(codes(result.issues)).toContain(PayrollScheduleTimezoneIssueCode.INVALID_LOCAL_TIME);
  });

  it("rejects ambiguous fall-back times by default and warns when resolved deterministically", () => {
    const request: PayrollScheduleTimezoneInput = {
      localDateTime: { year: 2026, month: 11, day: 1, hour: 1, minute: 30 },
      timezone: "America/New_York",
    };
    const options = { referenceTimestamp: REFERENCE_TIME };

    const rejected = validatePayrollScheduleTimezone(request, options);
    expect(rejected.isValid).toBe(false);
    expect(codes(rejected.issues)).toContain(
      PayrollScheduleTimezoneIssueCode.AMBIGUOUS_LOCAL_TIME
    );
    expect(rejected.normalizedSchedule).toBeUndefined();

    const resolvedEarlier = validatePayrollScheduleTimezone(request, {
      ...options,
      ambiguousTime: "earlier",
    });
    expect(resolvedEarlier.isValid).toBe(true);
    expect(resolvedEarlier.warningCount).toBe(1);
    expect(resolvedEarlier.issues[0]).toEqual(
      expect.objectContaining({
        code: PayrollScheduleTimezoneIssueCode.AMBIGUOUS_LOCAL_TIME,
        severity: "warning",
        critical: false,
      })
    );
    expect(resolvedEarlier.resolution?.ambiguous).toBe(true);
    expect(resolvedEarlier.resolution?.disambiguation).toBe("earlier");
    expect(resolvedEarlier.resolution?.timestamp).toBe(
      Date.parse("2026-11-01T05:30:00.000Z")
    );
    expect(resolvedEarlier.normalizedSchedule).toBeDefined();

    const strict = validatePayrollScheduleTimezone(request, {
      ...options,
      ambiguousTime: "earlier",
      strict: true,
    });
    expect(strict.isValid).toBe(false);
    expect(strict.errorCount).toBe(1);
    expect(strict.warningCount).toBe(0);
    expect(strict.issues[0]).toEqual(
      expect.objectContaining({
        code: PayrollScheduleTimezoneIssueCode.AMBIGUOUS_LOCAL_TIME,
        severity: "error",
        critical: true,
      })
    );
  });

  it("rejects nonexistent spring-forward times by default and warns when shifted forward", () => {
    const request: PayrollScheduleTimezoneInput = {
      localDateTime: { year: 2026, month: 3, day: 8, hour: 2, minute: 30 },
      timezone: "America/New_York",
    };
    const options = { referenceTimestamp: REFERENCE_TIME };

    const rejected = validatePayrollScheduleTimezone(request, options);
    expect(rejected.isValid).toBe(false);
    expect(codes(rejected.issues)).toEqual([
      PayrollScheduleTimezoneIssueCode.NONEXISTENT_LOCAL_TIME,
    ]);

    const shifted = validatePayrollScheduleTimezone(request, {
      ...options,
      nonexistentTime: "shift_forward",
    });
    expect(shifted.isValid).toBe(true);
    expect(shifted.warningCount).toBe(1);
    expect(codes(shifted.issues)).toEqual([
      PayrollScheduleTimezoneIssueCode.NONEXISTENT_LOCAL_TIME,
    ]);
    expect(shifted.issues[0].severity).toBe("warning");
    expect(shifted.resolution?.shiftedForward).toBe(true);
    expect(shifted.resolution?.timestamp).toBe(Date.parse("2026-03-08T07:30:00.000Z"));
    expect(shifted.normalizedSchedule?.executionTimestamp).toBe(
      Date.parse("2026-03-08T07:30:00.000Z")
    );
  });

  it("uses an explicit valid timezone even when the default timezone option is invalid", () => {
    const result = validatePayrollScheduleTimezone(
      {
        localDateTime: { year: 2026, month: 9, day: 15, hour: 9, minute: 30 },
        timezone: "America/New_York",
      },
      { referenceTimestamp: REFERENCE_TIME, defaultTimezone: "Mars/Olympus" }
    );

    expect(result.isValid).toBe(false);
    expect(codes(result.issues)).toEqual([PayrollScheduleTimezoneIssueCode.INVALID_TIMEZONE]);
    expect(result.issues[0].field).toBe("defaultTimezone");
    expect(result.resolution?.timestamp).toBe(Date.parse("2026-09-15T13:30:00.000Z"));
    expect(result.normalizedSchedule).toBeUndefined();
  });

  it("warns when both date and localDateTime are provided", () => {
    const result = validatePayrollScheduleTimezone(
      {
        date: "2026-09-15T00:00:00.000Z",
        localDateTime: { year: 2026, month: 9, day: 15, hour: 9, minute: 30 },
        timezone: "America/New_York",
      },
      { referenceTimestamp: REFERENCE_TIME }
    );

    expect(result.isValid).toBe(true);
    expect(result.warningCount).toBe(1);
    expect(codes(result.issues)).toContain(
      PayrollScheduleTimezoneIssueCode.DATE_AND_LOCAL_TIME_BOTH_PROVIDED
    );
  });

  it("accumulates invalid field and option issues in one result", () => {
    const result = validatePayrollScheduleTimezone(
      {
        timezone: "UTC",
        frequency: "sometimes",
        leadTimeHours: -1,
        periodLabel: 42,
      } as unknown as PayrollScheduleTimezoneInput,
      {
        referenceTimestamp: Number.NaN,
        defaultTimezone: "Mars/Olympus",
        defaultFrequency: "sometimes",
        defaultLeadTimeHours: -1,
        ambiguousTime: "invalid",
        nonexistentTime: "invalid",
        strict: "yes",
      } as unknown as PayrollScheduleTimezoneValidationOptions
    );

    expect(result.isValid).toBe(false);
    expect(codes(result.issues)).toEqual(
      expect.arrayContaining([
        PayrollScheduleTimezoneIssueCode.INVALID_OPTION,
        PayrollScheduleTimezoneIssueCode.INVALID_TIMEZONE,
        PayrollScheduleTimezoneIssueCode.INVALID_FREQUENCY,
        PayrollScheduleTimezoneIssueCode.INVALID_LEAD_TIME,
        PayrollScheduleTimezoneIssueCode.INVALID_PERIOD_LABEL,
      ])
    );
    expect(result.errorCount).toBeGreaterThanOrEqual(7);
    expect(result.normalizedSchedule).toBeUndefined();
  });

  it("rejects non-object input", () => {
    const result = validatePayrollScheduleTimezone(
      "not-an-object" as unknown as PayrollScheduleTimezoneInput,
      { referenceTimestamp: REFERENCE_TIME }
    );
    expect(result.isValid).toBe(false);
    expect(codes(result.issues)).toEqual([PayrollScheduleTimezoneIssueCode.INVALID_INPUT]);
  });

  it("returns frozen results and issues", () => {
    const result = validatePayrollScheduleTimezone(
      { date: "2026-09-15T00:00:00.000Z", timezone: "UTC" },
      { referenceTimestamp: REFERENCE_TIME }
    );
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.issues)).toBe(true);
  });

  it("exposes boolean and assertion helpers with privacy-safe errors", () => {
    const valid = { date: "2026-09-15T00:00:00.000Z", timezone: "UTC" };
    const options = { referenceTimestamp: REFERENCE_TIME };

    expect(isPayrollScheduleTimezoneValid(valid, options)).toBe(true);
    expect(isPayrollScheduleTimezoneValid({ timezone: "Mars/Olympus" }, options)).toBe(false);
    expect(assertValidPayrollScheduleTimezone(valid, options).isValid).toBe(true);

    try {
      assertValidPayrollScheduleTimezone(
        {
          localDateTime: { year: 2026, month: 9, day: 15, hour: 9, minute: 30 },
          timezone: "Mars/Olympus",
          periodLabel: "Confidential Payroll",
        },
        options
      );
      throw new Error("Expected assertValidPayrollScheduleTimezone to throw");
    } catch (error) {
      expect(error).toBeInstanceOf(PayrollScheduleTimezoneValidationError);
      expect(error).toBeInstanceOf(ZkPayrollError);
      const typed = error as PayrollScheduleTimezoneValidationError;
      expect(typed.issues.length).toBeGreaterThan(0);
      expect(typed.code).toBe(PayrollScheduleTimezoneIssueCode.INVALID_TIMEZONE);
      const serialized = `${typed.message} ${JSON.stringify(typed.issues)}`;
      expect(serialized).not.toContain("Mars/Olympus");
      expect(serialized).not.toContain("Confidential Payroll");
    }
  });

  it("keeps every issue message free of caller-supplied values", () => {
    for (const message of Object.values(PAYROLL_SCHEDULE_TIMEZONE_ISSUE_MESSAGES)) {
      expect(message).not.toContain("Mars/Olympus");
      expect(message).not.toContain("GRECIPIENT");
      expect(message).not.toContain("salary");
    }
  });
});
