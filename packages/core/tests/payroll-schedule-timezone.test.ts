import {
  normalizePayrollSchedule,
  isValidTimezone,
  ScheduleValidationError,
} from "../src/schedules/scheduleNormalizer";
import {
  assertPayrollTimezoneBoundary,
  PayrollTimezoneBoundaryError,
  type PayrollTimezoneWindow,
} from "../src/payroll/errors";
import {
  PAYROLL_TIMEZONE,
  InvalidPeriodError,
  assertValidTimeZone,
  formatPeriodWithOptions,
  getRemainingMsInPeriod,
  isTimestampInPeriod,
  resolvePeriodForTimestamp,
} from "../src/payroll/periodLabel";

describe("Payroll schedule timezone handling (#1187)", () => {
  describe("normalizePayrollSchedule timezone normalization", () => {
    it("keeps valid IANA timezone identifiers and trims whitespace", () => {
      for (const timezone of ["UTC", "America/New_York", "Europe/London", "Asia/Kathmandu"]) {
        const schedule = normalizePayrollSchedule({
          date: "2026-06-15T12:00:00.000Z",
          timezone: `  ${timezone}  `,
          periodLabel: "2026-06",
        });
        expect(schedule.timezone).toBe(timezone);
      }
    });

    it("defaults to UTC when no timezone is provided", () => {
      const schedule = normalizePayrollSchedule({
        date: "2026-06-15T12:00:00.000Z",
        periodLabel: "2026-06",
      });
      expect(schedule.timezone).toBe("UTC");
    });

    it("uses the configured defaultTimezone when input timezone is absent or blank", () => {
      for (const timezone of [undefined, "", "   "]) {
        const schedule = normalizePayrollSchedule(
          { date: "2026-06-15T12:00:00.000Z", timezone, periodLabel: "2026-06" },
          { defaultTimezone: "Asia/Tokyo" }
        );
        expect(schedule.timezone).toBe("Asia/Tokyo");
      }
    });

    it("rejects invalid timezone identifiers with a typed error", () => {
      for (const timezone of ["Mars/Olympus", "Invalid/Fake_Zone_123", "random_text", "UTC+99"]) {
        try {
          normalizePayrollSchedule({ timezone, date: "2026-06-15T12:00:00.000Z" });
          throw new Error(`Expected timezone '${timezone}' to be rejected`);
        } catch (error) {
          expect(error).toBeInstanceOf(ScheduleValidationError);
          const typed = error as ScheduleValidationError;
          expect(typed.field).toBe("timezone");
          expect(typed.code).toBe("INVALID_SCHEDULE_INPUT");
        }
      }
    });

    it("reports valid and invalid timezones consistently through isValidTimezone", () => {
      expect(isValidTimezone("UTC")).toBe(true);
      expect(isValidTimezone("  America/New_York  ")).toBe(true);
      expect(isValidTimezone("Asia/Kathmandu")).toBe(true);
      expect(isValidTimezone("Mars/Olympus")).toBe(false);
      expect(isValidTimezone("")).toBe(false);
      expect(isValidTimezone("   ")).toBe(false);
    });
  });

  describe("normalizePayrollSchedule timestamp and offset handling", () => {
    it("normalizes equivalent ISO offset timestamps to the same execution instant", () => {
      const expected = Date.parse("2026-09-15T04:00:00.000Z");
      const inputs = [
        "2026-09-15T04:00:00.000Z",
        "2026-09-15T00:00:00.000-04:00",
        "2026-09-15T09:45:00.000+05:45",
      ];

      for (const date of inputs) {
        const schedule = normalizePayrollSchedule({
          date,
          timezone: "UTC",
          periodLabel: "2026-09",
        });
        expect(schedule.executionTimestamp).toBe(expected);
        // Fixed 24-hour lead time is independent of the input offset.
        expect(schedule.cutoffTimestamp).toBe(expected - 24 * 60 * 60 * 1000);
      }
    });

    it("derives the canonical period from the UTC calendar at offset boundaries", () => {
      // 23:30 on Sep 30 in UTC-4 is already Oct 1 in UTC.
      const endOfMonthMinusFour = normalizePayrollSchedule({
        date: "2026-09-30T23:30:00.000-04:00",
        timezone: "America/New_York",
      });
      expect(endOfMonthMinusFour.executionTimestamp).toBe(Date.parse("2026-10-01T03:30:00.000Z"));
      expect(endOfMonthMinusFour.period).toBe("2026-10");
      expect(endOfMonthMinusFour.displayLabel).toBe("October 2026");

      // 00:30 on Oct 1 in UTC+5:45 is still Sep 30 in UTC.
      const startOfMonthPlusFiveFortyFive = normalizePayrollSchedule({
        date: "2026-10-01T00:30:00.000+05:45",
        timezone: "Asia/Kathmandu",
      });
      expect(startOfMonthPlusFiveFortyFive.executionTimestamp).toBe(
        Date.parse("2026-09-30T18:45:00.000Z")
      );
      expect(startOfMonthPlusFiveFortyFive.period).toBe("2026-09");
      expect(startOfMonthPlusFiveFortyFive.displayLabel).toBe("September 2026");
    });

    it("handles spring-forward and fall-back DST instants deterministically", () => {
      // 2026-03-08: America/New_York springs forward at 07:00 UTC.
      const springForward = normalizePayrollSchedule({
        date: "2026-03-08T07:30:00.000Z",
        timezone: "America/New_York",
        leadTimeHours: 24,
      });
      expect(springForward.executionTimestamp).toBe(Date.parse("2026-03-08T07:30:00.000Z"));
      expect(springForward.cutoffTimestamp).toBe(Date.parse("2026-03-07T07:30:00.000Z"));
      expect(springForward.period).toBe("2026-03");

      // 2026-11-01: America/New_York falls back at 06:00 UTC.
      const fallBack = normalizePayrollSchedule({
        date: "2026-11-01T05:30:00.000Z",
        timezone: "America/New_York",
        leadTimeHours: 24,
      });
      expect(fallBack.executionTimestamp).toBe(Date.parse("2026-11-01T05:30:00.000Z"));
      expect(fallBack.cutoffTimestamp).toBe(Date.parse("2026-10-31T05:30:00.000Z"));
      expect(fallBack.period).toBe("2026-11");
    });

    it("computes cutoff from elapsed milliseconds, not local wall-clock hours, across DST", () => {
      const schedule = normalizePayrollSchedule(
        {
          date: "2026-03-09T12:00:00.000Z",
          timezone: "America/New_York",
          leadTimeHours: 24,
        },
        { referenceTimestamp: Date.parse("2026-03-08T00:00:00.000Z") }
      );

      // Execution is 08:00 EDT; cutoff is 07:00 EST the previous day.
      expect(schedule.executionTimestamp).toBe(Date.parse("2026-03-09T12:00:00.000Z"));
      expect(schedule.cutoffTimestamp).toBe(Date.parse("2026-03-08T12:00:00.000Z"));
      expect(schedule.isCutoffPassed).toBe(false);
      expect(schedule.timeUntilCutoffMs).toBe(12 * 60 * 60 * 1000);
    });

    it("computes weekly cycle bounds in UTC across DST", () => {
      // 2026-11-01 is a Sunday; the weekly cycle starts on Monday 2026-10-26 UTC.
      const schedule = normalizePayrollSchedule({
        date: "2026-11-01T12:00:00.000Z",
        timezone: "America/New_York",
        frequency: "weekly",
      });

      expect(schedule.cycleStartDate).toBe("2026-10-26T00:00:00.000Z");
      expect(schedule.cycleEndDate).toBe("2026-11-01T23:59:59.999Z");
    });
  });

  describe("assertPayrollTimezoneBoundary", () => {
    const summerNoon = Date.parse("2026-06-15T12:00:00.000Z");
    const winterNoon = Date.parse("2026-01-15T12:00:00.000Z");

    it("accepts a valid UTC window with zero offset", () => {
      const result = assertPayrollTimezoneBoundary({
        timezone: "UTC",
        startTime: summerNoon,
        endTime: summerNoon + 60 * 60 * 1000,
      });

      expect(result).toEqual({
        timezone: "UTC",
        offsetMinutes: 0,
        endOffsetMinutes: 0,
        crossesBoundary: false,
      });
    });

    it("reports fractional offsets for Asia/Kathmandu", () => {
      const result = assertPayrollTimezoneBoundary({
        timezone: "Asia/Kathmandu",
        startTime: summerNoon,
        endTime: summerNoon + 60 * 60 * 1000,
      });

      expect(result.offsetMinutes).toBe(5 * 60 + 45);
      expect(result.endOffsetMinutes).toBe(5 * 60 + 45);
      expect(result.crossesBoundary).toBe(false);
    });

    it("reports standard and daylight offsets for America/New_York", () => {
      const winter = assertPayrollTimezoneBoundary({
        timezone: "America/New_York",
        startTime: winterNoon,
        endTime: winterNoon + 60 * 60 * 1000,
      });
      const summer = assertPayrollTimezoneBoundary({
        timezone: "America/New_York",
        startTime: summerNoon,
        endTime: summerNoon + 60 * 60 * 1000,
      });

      expect(winter.offsetMinutes).toBe(-300);
      expect(winter.crossesBoundary).toBe(false);
      expect(summer.offsetMinutes).toBe(-240);
      expect(summer.crossesBoundary).toBe(false);
    });

    it("trims the timezone identifier before validating", () => {
      const result = assertPayrollTimezoneBoundary({
        timezone: "  Europe/London  ",
        startTime: summerNoon,
        endTime: summerNoon + 60 * 60 * 1000,
      });
      expect(result.timezone).toBe("Europe/London");
      expect(result.offsetMinutes).toBe(60);
    });

    it("rejects a window that crosses the spring-forward DST boundary", () => {
      // 01:00 EST to 04:00 EDT on 2026-03-08; the offset changes at 07:00 UTC.
      try {
        assertPayrollTimezoneBoundary({
          timezone: "America/New_York",
          startTime: Date.parse("2026-03-08T06:00:00.000Z"),
          endTime: Date.parse("2026-03-08T08:00:00.000Z"),
        });
        throw new Error("Expected the DST-crossing window to be rejected");
      } catch (error) {
        expect(error).toBeInstanceOf(PayrollTimezoneBoundaryError);
        const typed = error as PayrollTimezoneBoundaryError;
        expect(typed.code).toBe("PAYROLL_TIMEZONE_BOUNDARY");
        expect(typed.details.reason).toBe("boundary_crossing");
        expect(typed.details.timezone).toBe("America/New_York");
        expect(typed.details.offsetMinutes).toBe(-300);
        expect(typed.message).toContain("crosses a timezone boundary");
      }
    });

    it("rejects a window that crosses the fall-back DST boundary", () => {
      expect(() =>
        assertPayrollTimezoneBoundary({
          timezone: "America/New_York",
          startTime: Date.parse("2026-11-01T05:00:00.000Z"),
          endTime: Date.parse("2026-11-01T07:00:00.000Z"),
        })
      ).toThrow(
        expect.objectContaining({
          details: expect.objectContaining({ reason: "boundary_crossing" }),
        })
      );
    });

    it("treats a window ending exactly at the transition as not crossing", () => {
      const result = assertPayrollTimezoneBoundary({
        timezone: "America/New_York",
        startTime: Date.parse("2026-03-08T06:00:00.000Z"),
        endTime: Date.parse("2026-03-08T07:00:00.000Z"),
      });

      expect(result.crossesBoundary).toBe(false);
      expect(result.offsetMinutes).toBe(-300);
      expect(result.endOffsetMinutes).toBe(-300);
    });

    it("treats a window starting exactly at the transition as not crossing", () => {
      const result = assertPayrollTimezoneBoundary({
        timezone: "America/New_York",
        startTime: Date.parse("2026-03-08T07:00:00.000Z"),
        endTime: Date.parse("2026-03-08T08:00:00.000Z"),
      });

      expect(result.crossesBoundary).toBe(false);
      expect(result.offsetMinutes).toBe(-240);
      expect(result.endOffsetMinutes).toBe(-240);
    });

    it("rejects invalid timezone identifiers", () => {
      for (const timezone of ["Mars/Olympus", "Invalid/Fake_Zone_123", "", "   "]) {
        try {
          assertPayrollTimezoneBoundary({
            timezone,
            startTime: summerNoon,
            endTime: summerNoon + 1000,
          });
          throw new Error(`Expected timezone '${timezone}' to be rejected`);
        } catch (error) {
          expect(error).toBeInstanceOf(PayrollTimezoneBoundaryError);
          expect((error as PayrollTimezoneBoundaryError).details.reason).toBe("invalid_timezone");
        }
      }
    });

    it("rejects invalid windows", () => {
      const cases: PayrollTimezoneWindow[] = [
        { timezone: "UTC", startTime: summerNoon, endTime: summerNoon },
        { timezone: "UTC", startTime: summerNoon, endTime: summerNoon - 1 },
        { timezone: "UTC", startTime: summerNoon + 0.5, endTime: summerNoon + 1000 },
        { timezone: "UTC", startTime: summerNoon, endTime: Number.NaN },
      ];

      for (const window of cases) {
        try {
          assertPayrollTimezoneBoundary(window);
          throw new Error("Expected the window to be rejected");
        } catch (error) {
          expect(error).toBeInstanceOf(PayrollTimezoneBoundaryError);
          expect((error as PayrollTimezoneBoundaryError).details.reason).toBe("invalid_window");
        }
      }

      expect(() =>
        assertPayrollTimezoneBoundary(null as unknown as PayrollTimezoneWindow)
      ).toThrow(expect.objectContaining({ details: expect.objectContaining({ reason: "invalid_window" }) }));
    });
  });

  describe("period label timezone helpers", () => {
    it("keeps payroll period boundaries defined in UTC", () => {
      expect(PAYROLL_TIMEZONE).toBe("UTC");

      // 23:30 on Sep 30 in UTC-4 is Oct 1 in UTC.
      expect(resolvePeriodForTimestamp(Date.parse("2026-09-30T23:30:00.000-04:00"))).toBe(
        "2026-10"
      );
      // 00:30 on Oct 1 in UTC+5:45 is still Sep 30 in UTC.
      expect(resolvePeriodForTimestamp(Date.parse("2026-10-01T00:30:00.000+05:45"))).toBe(
        "2026-09"
      );
    });

    it("applies UTC period boundaries regardless of the display timezone", () => {
      const lastMoment = Date.parse("2026-09-30T23:59:59.999Z");
      const nextMonth = Date.parse("2026-10-01T00:00:00.000Z");

      expect(isTimestampInPeriod(lastMoment, "2026-09")).toBe(true);
      expect(isTimestampInPeriod(nextMonth, "2026-09")).toBe(false);
      expect(isTimestampInPeriod(nextMonth, "2026-10")).toBe(true);
      expect(getRemainingMsInPeriod(lastMoment, "2026-09")).toBe(1);
      expect(getRemainingMsInPeriod(nextMonth, "2026-09")).toBe(0);
    });

    it("validates display timezones and rejects invalid ones", () => {
      expect(() => assertValidTimeZone("UTC")).not.toThrow();
      expect(() => assertValidTimeZone("America/New_York")).not.toThrow();
      expect(() => assertValidTimeZone("Asia/Kathmandu")).not.toThrow();

      for (const timeZone of ["Mars/Olympus", "", "   "]) {
        expect(() => assertValidTimeZone(timeZone)).toThrow(InvalidPeriodError);
        expect(() =>
          formatPeriodWithOptions("2026-09", { style: "full", timeZone })
        ).toThrow(InvalidPeriodError);
      }
    });

    it("formats period labels with a valid display timezone without shifting the period", () => {
      expect(
        formatPeriodWithOptions("2026-09", {
          style: "full",
          timeZone: "America/New_York",
        })
      ).toBe("September 2026");
      expect(
        formatPeriodWithOptions("2026-09", {
          style: "compact",
          timeZone: "Asia/Kathmandu",
        })
      ).toBe("2026-09");
      expect(
        formatPeriodWithOptions("2026-09", {
          includePrefix: true,
          timeZone: "Europe/London",
        })
      ).toBe("Period 2026-09");
    });
  });
});
