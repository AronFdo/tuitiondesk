import { describe, expect, it } from "vitest";
import { parseDashboardSummary } from "../lib/dashboard";

const full = {
  students: 3,
  courses: 2,
  without_course: 1,
  expected_fees_minor: 600,
  overdue_minor: 1600,
  collected_this_month_minor: 400,
  today_sessions: 2,
  today_present: 1,
};

describe("parseDashboardSummary", () => {
  it("reads every figure", () => {
    expect(parseDashboardSummary(full)).toEqual({
      students: 3,
      courses: 2,
      withoutCourse: 1,
      expectedFeesMinor: 600,
      overdueMinor: 1600,
      collectedThisMonthMinor: 400,
      today: { present: 1, sessions: 2 },
    });
  });

  it("keeps fee figures unknown for people who cannot see fees", () => {
    const summary = parseDashboardSummary({
      ...full,
      expected_fees_minor: null,
      overdue_minor: null,
      collected_this_month_minor: null,
    });
    expect(summary?.expectedFeesMinor).toBeNull();
    expect(summary?.overdueMinor).toBeNull();
    expect(summary?.collectedThisMonthMinor).toBeNull();
  });

  it("rejects anything that is not the summary object", () => {
    expect(parseDashboardSummary(null)).toBeNull();
    expect(parseDashboardSummary([1, 2])).toBeNull();
    expect(parseDashboardSummary({ ...full, students: "3" })).toBeNull();
  });
});
