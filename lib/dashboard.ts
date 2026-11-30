import { colomboToday, previousMonth } from "@/lib/dates";
import { can } from "@/lib/permissions";
import { createClient } from "@/lib/supabase/server";
import type { Json } from "@/lib/supabase/database.types";
import { getStaff, type StaffContext } from "@/lib/supabase/session";

export type ClassSummary = {
  staff: StaffContext;
  students: number;
  courses: number;
  withoutCourse: number;
  // Last month's tuition still unpaid (paid in arrears). null for teachers.
  expectedFeesMinor: number | null;
  expectedMonth: string;
  // Students marked here in today's classes, and how many classes took
  // attendance.
  today: { present: number; sessions: number } | null;
  // null for teachers.
  overdueMinor: number | null;
  collectedThisMonthMinor: number | null;
};

type Figures = Omit<ClassSummary, "staff" | "expectedMonth">;

function missingFunction(error: { code?: string; message: string }) {
  return (
    error.code === "PGRST202" ||
    error.code === "PGRST205" ||
    error.code === "42P01" ||
    error.code === "42883" ||
    error.message.includes("schema cache")
  );
}

function count(value: Json | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

// Reads the object dashboard_summary() returns (supabase/sql/032). Anything
// that is not a number reads as unknown, never as zero.
export function parseDashboardSummary(data: Json): Figures | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return null;
  }
  const students = count(data.students);
  const courses = count(data.courses);
  const withoutCourse = count(data.without_course);
  if (students === null || courses === null || withoutCourse === null) {
    return null;
  }
  const present = count(data.today_present);
  const sessions = count(data.today_sessions);
  return {
    students,
    courses,
    withoutCourse,
    expectedFeesMinor: count(data.expected_fees_minor),
    today: present === null || sessions === null ? null : { present, sessions },
    overdueMinor: count(data.overdue_minor),
    collectedThisMonthMinor: count(data.collected_this_month_minor),
  };
}

export async function loadDashboard(): Promise<
  | { status: "signed-out" }
  | { status: "missing"; staff: StaffContext }
  | { status: "error"; staff: StaffContext }
  | { status: "ready"; summary: ClassSummary }
> {
  const staff = await getStaff();
  if (!staff) {
    return { status: "signed-out" };
  }

  const today = colomboToday();
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("dashboard_summary", {
    p_today: today,
    p_include_fees: can(staff, "fees.view"),
  });
  if (error) {
    if (!missingFunction(error)) {
      console.error("loadDashboard", error.message);
    }
    return { status: missingFunction(error) ? "missing" : "error", staff };
  }

  const figures = parseDashboardSummary(data);
  if (!figures) {
    return { status: "error", staff };
  }
  return {
    status: "ready",
    summary: {
      staff,
      expectedMonth: `${previousMonth(today)}-01`,
      ...figures,
    },
  };
}
