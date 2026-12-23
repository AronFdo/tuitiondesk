import Link from "next/link";
import { Suspense } from "react";
import { redirect } from "next/navigation";
import { Desk } from "@/components/attendance/desk";
import { StartAttendance } from "@/components/attendance/start-attendance";
import { loadAttendanceHome, loadDesk, type SessionSummary } from "@/lib/attendance";
import { formatDate } from "@/lib/dates";
import { t } from "@/lib/t";
import { ListSkeleton } from "@/components/ui/skeleton";

export default function AttendancePage() {
  return (
    <Suspense fallback={<ListSkeleton avatar={false} rows={5} />}>
      <AttendanceHome />
    </Suspense>
  );
}

async function AttendanceHome() {
  const [home, desk] = await Promise.all([loadAttendanceHome(), loadDesk()]);
  if (home.status === "signed-out" || desk.status === "signed-out") {
    redirect("/sign-in");
  }
  if (home.status === "error" || desk.status === "error") {
    const missing = (home.status === "error" && home.missing) || (desk.status === "error" && desk.missing);
    return (
      <div>
        <h1>{t("Attendance")}</h1>
        <p className="mt-2 max-w-md text-slate">
          {missing
            ? t("Attendance is not set up yet. Run 019_attendance.sql and 036_attendance_desk.sql in Supabase, then refresh.")
            : t("Attendance could not be loaded. Refresh the page to try again.")}
        </p>
      </div>
    );
  }

  // Today's classes are on the desk; this list is the days before.
  const earlier = home.sessions.filter((session) => session.heldOn !== home.today);

  return (
    <div className="flex flex-col gap-10">
      <Desk desk={desk.desk} />

      <section className="flex flex-col gap-3">
        <h2>{t("Earlier days")}</h2>
        {earlier.length === 0 ? (
          <p className="text-slate">{t("No attendance taken before today.")}</p>
        ) : (
          <SessionList sessions={earlier} today={home.today} />
        )}
      </section>

      <section className="flex flex-col gap-3">
        <div>
          <h2>{t("Fill in a register")}</h2>
          <p className="mt-1 max-w-xl text-sm text-slate">
            {t("For a day when cards were not scanned: open one class's register and mark students by hand.")}
          </p>
        </div>
        <StartAttendance courses={home.courses} today={home.today} />
      </section>
    </div>
  );
}

function SessionList({
  sessions,
  today,
}: {
  sessions: SessionSummary[];
  today: string;
}) {
  return (
    <ul>
      {sessions.map((session) => (
        <li key={session.id} className="border-b border-line">
          <Link href={`/attendance/${session.id}`} className="row pressable justify-between gap-3">
            <span className="min-w-0">
              <span className="block truncate text-ink">{session.courseName}</span>
              <span className="text-sm text-slate">
                {session.heldOn === today ? t("Today") : formatDate(session.heldOn)}
              </span>
            </span>
            <span className="tabular shrink-0 text-sm text-slate">
              {`${session.present} / ${session.enrolled} ${t("here")}`}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
