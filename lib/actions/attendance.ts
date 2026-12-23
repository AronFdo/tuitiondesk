"use server";

import { refresh } from "next/cache";
import type { ActionResult } from "@/lib/action-result";
import { colomboToday } from "@/lib/dates";
import { sendSmsSoon } from "@/lib/sms/send";
import { parseCardPayload } from "@/lib/student-card";
import { createClient } from "@/lib/supabase/server";
import { getStaff } from "@/lib/supabase/session";
import { t } from "@/lib/t";

const uuid = /^[0-9a-f-]{36}$/i;
const isoDate = /^\d{4}-\d{2}-\d{2}$/;

async function staffClient() {
  const staff = await getStaff();
  if (!staff) {
    return { ok: false as const, error: t("Sign in to continue.") };
  }
  return { ok: true as const, staff, supabase: await createClient() };
}

function notAllowed(message: string | undefined) {
  return message?.includes("not allowed") ?? false;
}

export async function openSession(input: {
  courseId: string;
  heldOn: string;
}): Promise<ActionResult<{ sessionId: string }>> {
  if (!uuid.test(input.courseId)) {
    return { ok: false, error: t("Choose a class.") };
  }
  if (!isoDate.test(input.heldOn) || input.heldOn > colomboToday()) {
    return { ok: false, error: t("Choose today or a day before.") };
  }
  const session = await staffClient();
  if (!session.ok) {
    return session;
  }
  const { data, error } = await session.supabase.rpc("open_class_session", {
    p_course_id: input.courseId,
    p_held_on: input.heldOn,
  });
  if (error || !data) {
    console.error("openSession", error?.code, error?.message);
    return {
      ok: false,
      error: notAllowed(error?.message)
        ? t("You can take attendance only for the classes you teach.")
        : error?.message.includes("bad date")
          ? t("Choose a day within the last year.")
          : t("Attendance could not be started. Check your connection and try again."),
    };
  }
  // The attendance list now has an open class.
  refresh();
  return { ok: true, data: { sessionId: data } };
}

export type DeskStatus =
  | "marked"
  | "already"
  | "choose"
  | "unknown_card"
  | "not_enrolled"
  | "archived"
  | "closed";

export type DeskClassOption = { id: string; name: string; schedule: string | null };

export type DeskOutcome = {
  status: DeskStatus;
  studentId: string | null;
  fullName: string | null;
  code: string | null;
  // The class the student was placed in (marked, already, closed).
  sessionId: string | null;
  courseId: string | null;
  courseName: string | null;
  // The classes to choose from (choose).
  options: DeskClassOption[];
};

const str = (value: unknown) => (typeof value === "string" ? value : null);

// One arrival at the attendance desk: a scanned card, or a student marked by
// hand. The database places the student in the right class for the time
// (supabase/sql/036), or asks which class when it cannot tell. Fast path: no
// refresh, the desk updates itself.
export async function deskScan(input: {
  scanned?: string;
  studentId?: string;
  source: "scanner" | "camera" | "manual";
  scannedAt: string;
  courseId?: string;
}): Promise<ActionResult<DeskOutcome>> {
  const failed = { ok: false as const, error: t("That scan could not be saved. Check your connection and try again.") };
  const byHand = input.source === "manual";
  if (
    (byHand ? !uuid.test(input.studentId ?? "") : input.source !== "scanner" && input.source !== "camera") ||
    (input.courseId !== undefined && !uuid.test(input.courseId))
  ) {
    return failed;
  }
  const token = byHand ? null : parseCardPayload(input.scanned ?? "");
  if (!byHand && !token) {
    return { ok: true, data: emptyOutcome("unknown_card") };
  }
  const scannedAt = Number.isNaN(Date.parse(input.scannedAt)) ? new Date().toISOString() : input.scannedAt;

  const session = await staffClient();
  if (!session.ok) {
    return session;
  }
  const { data, error } = await session.supabase.rpc("desk_scan", {
    p_token: token,
    p_student_id: byHand ? (input.studentId ?? null) : null,
    p_source: input.source,
    p_scanned_at: scannedAt,
    p_course_id: input.courseId ?? null,
  });
  if (error || !data || typeof data !== "object" || Array.isArray(data)) {
    console.error("deskScan", error?.code, error?.message);
    return {
      ok: false,
      error:
        error?.code === "PGRST202"
          ? t("The attendance desk is not set up yet. Run 036_attendance_desk.sql in Supabase, then try again.")
          : error?.message.includes("bad date")
            ? t("That scan is more than a week old, so it was not saved.")
            : failed.error,
    };
  }
  const result = data as Record<string, unknown>;
  if (result.status === "marked") {
    // An arrival text may have been queued (supabase/sql/033).
    sendSmsSoon();
  }
  const options = Array.isArray(result.options) ? result.options : [];
  return {
    ok: true,
    data: {
      status: result.status as DeskStatus,
      studentId: str(result.student_id),
      fullName: str(result.full_name),
      code: str(result.student_code),
      sessionId: str(result.session_id),
      courseId: str(result.course_id),
      courseName: str(result.course_name),
      options: options.flatMap((option) => {
        const row = option as Record<string, unknown> | null;
        const id = str(row?.id);
        return id ? [{ id, name: str(row?.name) ?? "", schedule: str(row?.schedule) }] : [];
      }),
    },
  };
}

function emptyOutcome(status: DeskStatus): DeskOutcome {
  return {
    status,
    studentId: null,
    fullName: null,
    code: null,
    sessionId: null,
    courseId: null,
    courseName: null,
    options: [],
  };
}

export async function setAttendance(input: {
  sessionId: string;
  studentId: string;
  present: boolean;
}): Promise<ActionResult> {
  if (!uuid.test(input.sessionId) || !uuid.test(input.studentId) || typeof input.present !== "boolean") {
    return { ok: false, error: t("That change could not be saved. Check your connection and try again.") };
  }
  const session = await staffClient();
  if (!session.ok) {
    return session;
  }
  const { error } = await session.supabase.rpc("set_attendance", {
    p_session_id: input.sessionId,
    p_student_id: input.studentId,
    p_present: input.present,
  });
  if (error) {
    console.error("setAttendance", error.code, error.message);
    return { ok: false, error: t("That change could not be saved. Check your connection and try again.") };
  }
  if (input.present) {
    sendSmsSoon();
  }
  return { ok: true, data: undefined };
}

export type LeaveStatus = "left" | "already_left" | "not_here" | "unknown_card";

export type LeaveOutcome = {
  status: LeaveStatus;
  studentId: string | null;
  fullName: string | null;
  code: string | null;
  // The day's classes the student was marked as gone home from.
  sessionIds: string[];
};

// One card scanned in Leaving mode at the desk: the student goes home from
// every class they are marked here for today. No refresh, like deskScan.
export async function deskLeave(input: {
  scanned: string;
  source: "scanner" | "camera";
  scannedAt: string;
}): Promise<ActionResult<LeaveOutcome>> {
  const token = parseCardPayload(input.scanned);
  if (input.source !== "scanner" && input.source !== "camera") {
    return { ok: false, error: t("That scan could not be saved. Check your connection and try again.") };
  }
  if (!token) {
    return { ok: true, data: { status: "unknown_card", studentId: null, fullName: null, code: null, sessionIds: [] } };
  }
  const leftAt = Number.isNaN(Date.parse(input.scannedAt)) ? new Date().toISOString() : input.scannedAt;

  const session = await staffClient();
  if (!session.ok) {
    return session;
  }
  const { data, error } = await session.supabase.rpc("desk_leave", {
    p_token: token,
    p_source: input.source,
    p_left_at: leftAt,
  });
  if (error || !data || typeof data !== "object" || Array.isArray(data)) {
    console.error("deskLeave", error?.code, error?.message);
    return {
      ok: false,
      error:
        error?.code === "PGRST202"
          ? t("The attendance desk is not set up yet. Run 036_attendance_desk.sql in Supabase, then try again.")
          : t("That scan could not be saved. Check your connection and try again."),
    };
  }
  const result = data as Record<string, unknown>;
  if (result.status === "left") {
    sendSmsSoon();
  }
  return {
    ok: true,
    data: {
      status: result.status as LeaveStatus,
      studentId: str(result.student_id),
      fullName: str(result.full_name),
      code: str(result.student_code),
      sessionIds: Array.isArray(result.session_ids)
        ? result.session_ids.filter((id): id is string => typeof id === "string")
        : [],
    },
  };
}

// Marking a student as gone home by hand, or taking that back.
export async function setLeft(input: {
  sessionId: string;
  studentId: string;
  left: boolean;
}): Promise<ActionResult> {
  if (!uuid.test(input.sessionId) || !uuid.test(input.studentId) || typeof input.left !== "boolean") {
    return { ok: false, error: t("That change could not be saved. Check your connection and try again.") };
  }
  const session = await staffClient();
  if (!session.ok) {
    return session;
  }
  const { error } = await session.supabase.rpc("set_left", {
    p_session_id: input.sessionId,
    p_student_id: input.studentId,
    p_left: input.left,
  });
  if (error) {
    console.error("setLeft", error.code, error.message);
    return { ok: false, error: t("That change could not be saved. Check your connection and try again.") };
  }
  if (input.left) {
    sendSmsSoon();
  }
  return { ok: true, data: undefined };
}

export async function closeSession(input: { sessionId: string }): Promise<ActionResult> {
  if (!uuid.test(input.sessionId)) {
    return { ok: false, error: t("That session could not be closed. Check your connection and try again.") };
  }
  const session = await staffClient();
  if (!session.ok) {
    return session;
  }
  const { error } = await session.supabase.rpc("close_class_session", { p_session_id: input.sessionId });
  if (error) {
    console.error("closeSession", error.code, error.message);
    return { ok: false, error: t("That session could not be closed. Check your connection and try again.") };
  }
  refresh();
  return { ok: true, data: undefined };
}
