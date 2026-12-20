import {
  convertInstantToPayrollLocalDateTime,
  getPayrollTimezoneOffsetMinutes,
  isValidPayrollLocalDateTime,
  isValidPayrollTimezone,
  normalizePayrollScheduleWithTimezone,
  normalizePayrollTimezone,
  resolvePayrollLocalDateTime,
} from "../src/schedules/payrollScheduleTimezone";
import { PayrollTimezoneBoundaryError } from "../src/payroll/errors";

describe("Payroll schedule timezone handling (#1184)", () => {
  describe("timezone identifier helpers", () => {
    it("recognizes valid IANA timezones and ignores surrounding whitespace", () => {
      expect(isValidPayrollTimezone("UTC")).toBe(true);
      expect(isValidPayrollTimezone("  America/New_York  ")).toBe(true);
      expect(isValidPayrollTimezone("Asia/Kathmandu")).toBe(true);
      expect(normalizePayrollTimezone("  Europe/London  ")).toBe("Europe/London");
    });

    it("rejects malformed or unknown timezone identifiers with a typed error", () => {
      for (const timezone of ["Mars/Olympus", "", "   ", "UTC+99", null, 42]) {
        expect(isValidPayrollTimezone(timezone)).toBe(false);
      }

      expect(() => normalizePayrollTimezone("Mars/Olympus")).toThrow(PayrollTimezoneBoundaryError);
      try {
        normalizePayrollTimezone("Mars/Olympus");
      } catch (error) {
        expect((error as PayrollTimezoneBoundaryError).details.reason).toBe("invalid_timezone");
      }
    });
  });

  describe("offset and instant conversion", () => {
    it("returns UTC offsets including fractional offsets", () => {
      const summerNoon = Date.parse("2026-06-15T12:00:00.000Z");
      const winterNoon = Date.parse("2026-01-15T12:00:00.000Z");

      expect(getPayrollTimezoneOffsetMinutes("UTC", summerNoon)).toBe(0);
      expect(getPayrollTimezoneOffsetMinutes("America/New_York", summerNoon)).toBe(-240);
      expect(getPayrollTimezoneOffsetMinutes("America/New_York", winterNoon)).toBe(-300);
      expect(getPayrollTimezoneOffsetMinutes("Asia/Kathmandu", summerNoon)).toBe(345);
    });

    it("converts UTC instants into local wall-clock date times", () => {
      const local = convertInstantToPayrollLocalDateTime(
        Date.parse("2026-03-08T07:30:00.000Z"),
        "America/New_York"
      );

      expect(local).toEqual({
        year: 2026,
        month: 3,
        day: 8,
        hour: 3,
        minute: 30,
        second: 0,
        millisecond: 0,
      });
    });

    it("rejects non-integer timestamps", () => {
      expect(() => getPayrollTimezoneOffsetMinutes("UTC", 1.5)).toThrow(
        PayrollTimezoneBoundaryError
      );
      expect(() =>
        convertInstantToPayrollLocalDateTime(Number.NaN, "UTC")
      ).toThrow(PayrollTimezoneBoundaryError);
    });
  });

  describe("resolvePayrollLocalDateTime", () => {
    it("resolves a standard local time to its UTC instant", () => {
      const resolution = resolvePayrollLocalDateTime(
        { year: 2026, month: 9, day: 15, hour: 9, minute: 30 },
        "America/New_York"
      );

      expect(resolution.timestamp).toBe(Date.parse("2026-09-15T13:30:00.000Z"));
      expect(resolution.offsetMinutes).toBe(-240);
      expect(resolution.ambiguous).toBe(false);
      expect(resolution.shiftedForward).toBe(false);
      expect(resolution.localDateTime).toEqual({
        year: 2026,
        month: 9,
        day: 15,
        hour: 9,
        minute: 30,
        second: 0,
        millisecond: 0,
      });
    });

    it("supports fractional-offset timezones", () => {
      const resolution = resolvePayrollLocalDateTime(
        { year: 2026, month: 6, day: 15, hour: 12, minute: 0 },
        "Asia/Kathmandu"
      );
      expect(resolution.timestamp).toBe(Date.parse("2026-06-15T06:15:00.000Z"));
      expect(resolution.offsetMinutes).toBe(345);
    });

    it("rejects nonexistent spring-forward local times by default", () => {
      try {
        resolvePayrollLocalDateTime(
          { year: 2026, month: 3, day: 8, hour: 2, minute: 30 },
          "America/New_York"
        );
        throw new Error("Expected nonexistent local time to be rejected");
      } catch (error) {
        expect(error).toBeInstanceOf(PayrollTimezoneBoundaryError);
        const typed = error as PayrollTimezoneBoundaryError;
        expect(typed.details.reason).toBe("nonexistent_local_time");
        expect(typed.details.timezone).toBe("America/New_York");
      }
    });

    it("shifts nonexistent spring-forward times forward when configured", () => {
      const resolution = resolvePayrollLocalDateTime(
        { year: 2026, month: 3, day: 8, hour: 2, minute: 30 },
        "America/New_York",
        { nonexistentTime: "shift_forward" }
      );

      expect(resolution.timestamp).toBe(Date.parse("2026-03-08T07:30:00.000Z"));
      expect(resolution.shiftedForward).toBe(true);
      expect(resolution.localDateTime.hour).toBe(3);
      expect(resolution.offsetMinutes).toBe(-240);
    });

    it("rejects ambiguous fall-back local times by default", () => {
      try {
        resolvePayrollLocalDateTime(
          { year: 2026, month: 11, day: 1, hour: 1, minute: 30 },
          "America/New_York"
        );
        throw new Error("Expected ambiguous local time to be rejected");
      } catch (error) {
        expect(error).toBeInstanceOf(PayrollTimezoneBoundaryError);
        const typed = error as PayrollTimezoneBoundaryError;
        expect(typed.details.reason).toBe("ambiguous_local_time");
        expect(typed.details.timezone).toBe("America/New_York");
      }
    });

    it("resolves ambiguous fall-back times to the earlier or later occurrence", () => {
      const earlier = resolvePayrollLocalDateTime(
        { year: 2026, month: 11, day: 1, hour: 1, minute: 30 },
        "America/New_York",
        { ambiguousTime: "earlier" }
      );
      const later = resolvePayrollLocalDateTime(
        { year: 2026, month: 11, day: 1, hour: 1, minute: 30 },
        "America/New_York",
        { ambiguousTime: "later" }
      );

      expect(earlier.timestamp).toBe(Date.parse("2026-11-01T05:30:00.000Z"));
      expect(earlier.offsetMinutes).toBe(-240);
      expect(earlier.ambiguous).toBe(true);
      expect(earlier.disambiguation).toBe("earlier");

      expect(later.timestamp).toBe(Date.parse("2026-11-01T06:30:00.000Z"));
      expect(later.offsetMinutes).toBe(-300);
      expect(later.ambiguous).toBe(true);
      expect(later.disambiguation).toBe("later");
    });

    it("validates local date-time components and options", () => {
      expect(
        isValidPayrollLocalDateTime({ year: 2026, month: 2, day: 28, hour: 12, minute: 0 })
      ).toBe(true);
      expect(
        isValidPayrollLocalDateTime({ year: 2026, month: 2, day: 30, hour: 12, minute: 0 })
      ).toBe(false);
      expect(
        isValidPayrollLocalDateTime({ year: 2026, month: 13, day: 1, hour: 12, minute: 0 })
      ).toBe(false);

      for (const localDateTime of [
        { year: 2026, month: 2, day: 30, hour: 12, minute: 0 },
        { year: 2026, month: 1, day: 1, hour: 24, minute: 0 },
        { year: 2026, month: 1, day: 1, hour: 12, minute: 60 },
      ]) {
        expect(() => resolvePayrollLocalDateTime(localDateTime, "UTC")).toThrow(
          PayrollTimezoneBoundaryError
        );
      }

      expect(() =>
        resolvePayrollLocalDateTime(
          { year: 2026, month: 1, day: 1, hour: 12, minute: 0 },
          "UTC",
          { ambiguousTime: "invalid" as unknown as "reject" }
        )
      ).toThrow(PayrollTimezoneBoundaryError);
    });
  });

  describe("normalizePayrollScheduleWithTimezone", () => {
    it("resolves local wall-clock execution times before normalization", () => {
      const schedule = normalizePayrollScheduleWithTimezone({
        localDateTime: { year: 2026, month: 9, day: 15, hour: 9, minute: 30 },
        timezone: "America/New_York",
        periodLabel: "2026-09",
      });

      expect(schedule.executionTimestamp).toBe(Date.parse("2026-09-15T13:30:00.000Z"));
      expect(schedule.timezone).toBe("America/New_York");
      expect(schedule.period).toBe("2026-09");
      expect(schedule.cutoffTimestamp).toBe(Date.parse("2026-09-14T13:30:00.000Z"));
    });

    it("uses the configured default timezone for local execution times", () => {
      const schedule = normalizePayrollScheduleWithTimezone(
        {
          localDateTime: { year: 2026, month: 9, day: 15, hour: 9, minute: 30 },
          periodLabel: "2026-09",
        },
        { defaultTimezone: "Asia/Tokyo" }
      );

      expect(schedule.timezone).toBe("Asia/Tokyo");
      expect(schedule.executionTimestamp).toBe(Date.parse("2026-09-15T00:30:00.000Z"));
    });

    it("falls back to UTC when both the schedule and default timezones are blank", () => {
      const schedule = normalizePayrollScheduleWithTimezone(
        {
          localDateTime: { year: 2026, month: 9, day: 15, hour: 9, minute: 30 },
          timezone: "   ",
          periodLabel: "2026-09",
        },
        { defaultTimezone: "  " }
      );

      expect(schedule.timezone).toBe("UTC");
      expect(schedule.executionTimestamp).toBe(Date.parse("2026-09-15T09:30:00.000Z"));
    });

    it("preserves explicit date inputs when no local time is provided", () => {
      const schedule = normalizePayrollScheduleWithTimezone({
        date: "2026-09-15T00:00:00.000Z",
        timezone: "UTC",
      });
      expect(schedule.executionTimestamp).toBe(Date.parse("2026-09-15T00:00:00.000Z"));
      expect(schedule.period).toBe("2026-09");
    });
  });
});
