import { parseSchedule } from "@/lib/schedule";

// The classes on the desk today: those timetabled for today's weekday, and
// any other class that already has attendance today (a class with no time
// set, or one a student was placed in by hand). Earliest first; classes with
// no time last, by name.
export function classesOnDay<C extends { id: string; name: string; scheduleText: string | null }>(
  classes: C[],
  isoDate: string,
  withSession: Set<string>,
): C[] {
  const weekday = weekdayOf(isoDate);
  return classes
    .map((course) => ({ course, ...parseSchedule(course.scheduleText) }))
    .filter(({ course, day }) => day === weekday || withSession.has(course.id))
    .sort((a, b) => {
      if (a.time !== b.time) {
        return a.time === "" ? 1 : b.time === "" ? -1 : a.time.localeCompare(b.time);
      }
      return a.course.name.localeCompare(b.course.name);
    })
    .map(({ course }) => course);
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function weekdayOf(isoDate: string): string {
  const [year, month, day] = isoDate.split("-").map(Number);
  return WEEKDAYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()] ?? "";
}

// Scans waiting offline at the desk, kept per day.
export function deskQueueId(isoDate: string) {
  return `desk:${isoDate}`;
}

export function markKey(sessionId: string, studentId: string) {
  return `${sessionId}:${studentId}`;
}
