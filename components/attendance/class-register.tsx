"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { StudentAvatar } from "@/components/students/student-avatar";
import { ConfirmDialog } from "@/components/ui/form-dialog";
import { closeSession, setAttendance } from "@/lib/actions/attendance";
import type { RosterStudent, SessionMark, SessionPage } from "@/lib/attendance";
import { formatDate, formatTime } from "@/lib/dates";
import { t } from "@/lib/t";

// One class's register while attendance is open. Cards are scanned at the
// desk; here staff check the class, mark a student by hand, and finish.
export function ClassRegister({ page, today }: { page: SessionPage; today: string }) {
  const router = useRouter();
  const sessionId = page.session.id;
  const [marks, setMarks] = useState(() => new Map(page.marks.map((mark) => [mark.studentId, mark])));
  const [filter, setFilter] = useState("");
  const [rowError, setRowError] = useState<string | null>(null);
  const [closing, setClosing] = useState(false);
  const [closeError, setCloseError] = useState<string | null>(null);
  const [closePending, setClosePending] = useState(false);

  async function mark(student: RosterStudent, present: boolean) {
    setRowError(null);
    const previous = marks.get(student.id);
    setMarks((current) => {
      const next = new Map(current);
      if (present) {
        next.set(student.id, { studentId: student.id, scannedAt: new Date().toISOString(), source: "manual", leftAt: null });
      } else {
        next.delete(student.id);
      }
      return next;
    });
    const result = await setAttendance({ sessionId, studentId: student.id, present }).catch(() => null);
    if (!result?.ok) {
      setRowError(result?.error ?? t("No connection. That change was not saved. Try again when you are back online."));
      setMarks((current) => {
        const next = new Map(current);
        if (previous) {
          next.set(student.id, previous);
        } else {
          next.delete(student.id);
        }
        return next;
      });
    }
  }

  async function confirmClose() {
    setClosePending(true);
    setCloseError(null);
    const result = await closeSession({ sessionId }).catch(() => null);
    setClosePending(false);
    if (!result?.ok) {
      setCloseError(result?.error ?? t("No connection. Try again."));
      return;
    }
    setClosing(false);
    router.refresh();
  }

  const present = page.roster.filter((student) => marks.has(student.id));
  const absent = page.roster.filter((student) => !marks.has(student.id));
  const leftCount = present.filter((student) => marks.get(student.id)?.leftAt).length;
  const words = filter.trim().toLowerCase();
  const matches = (student: RosterStudent) =>
    !words || `${student.fullName} ${student.code}`.toLowerCase().includes(words);
  const isToday = page.session.heldOn === today;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="break-words">{page.course.name}</h1>
          <p className="text-slate">
            {`${isToday ? t("Today") : formatDate(page.session.heldOn)} · `}
            <span className="tabular font-medium text-ink">{present.length}</span>
            {` / ${page.roster.length} ${t("here")}`}
            {leftCount > 0 ? ` · ${leftCount} ${t("gone home")}` : ""}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {isToday ? (
            <Link
              href="/attendance"
              className="press inline-flex h-11 items-center justify-center rounded-lg border border-line bg-surface px-4 text-sm font-medium text-forest"
            >
              {t("Scan cards at the desk")}
            </Link>
          ) : null}
          <button
            type="button"
            className="press inline-flex h-11 items-center justify-center rounded-lg bg-forest px-4 text-sm font-medium text-white"
            onClick={() => {
              setCloseError(null);
              setClosing(true);
            }}
          >
            {t("Finish")}
          </button>
        </div>
      </div>

      <div className="flex flex-col gap-3">
        <input
          type="search"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          placeholder={t("Find a student to mark by hand")}
          aria-label={t("Find a student")}
          className="h-11 w-full rounded-md border border-line-strong bg-surface px-3 text-base text-ink focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest md:max-w-sm"
        />
        {rowError ? <p role="alert" className="text-sm text-destructive">{rowError}</p> : null}
      </div>

      <div className="grid gap-8 md:grid-cols-2">
        <section>
          <h2>{`${t("Not here yet")} (${absent.length})`}</h2>
          {absent.length === 0 ? (
            <p className="mt-2 text-slate">{page.roster.length === 0 ? t("No students on this course yet.") : t("Everyone is here.")}</p>
          ) : (
            <ul className="mt-2">
              {absent.filter(matches).map((student) => (
                <li key={student.id} className="flex min-h-16 items-center gap-3 border-b border-line py-2">
                  <StudentAvatar name={student.fullName} photoUrl={student.photoUrl} size="sm" />
                  <span className="min-w-0 flex-1">
                    <span className="block break-words text-ink">{student.fullName}</span>
                    <span className="tabular text-sm text-slate">{student.code}</span>
                  </span>
                  <button
                    type="button"
                    className="h-11 shrink-0 rounded-lg border border-line bg-surface px-3 text-sm font-medium text-forest"
                    aria-label={`${t("Mark here")}, ${student.fullName}`}
                    onClick={() => void mark(student, true)}
                  >
                    {t("Mark here")}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section>
          <h2>{`${t("Here")} (${present.length})`}</h2>
          {present.length === 0 ? (
            <p className="mt-2 text-slate">{t("Students scanned at the desk show here.")}</p>
          ) : (
            <ul className="mt-2">
              {present
                .filter(matches)
                .sort((a, b) => (marks.get(b.id)?.scannedAt ?? "").localeCompare(marks.get(a.id)?.scannedAt ?? ""))
                .map((student) => {
                  const markRow = marks.get(student.id);
                  return (
                    <li key={student.id} className="flex min-h-16 items-center gap-3 border-b border-line py-2">
                      <StudentAvatar name={student.fullName} photoUrl={student.photoUrl} size="sm" />
                      <span className="min-w-0 flex-1">
                        <span className="block break-words text-ink">{student.fullName}</span>
                        <span className="text-sm text-slate">
                          {markRow ? `${formatTime(markRow.scannedAt)} · ${sourceLabel(markRow.source)}` : ""}
                          {markRow?.leftAt ? ` · ${t("left")} ${formatTime(markRow.leftAt)}` : ""}
                        </span>
                      </span>
                      <button
                        type="button"
                        className="h-11 shrink-0 px-2 text-sm text-slate"
                        aria-label={`${t("Undo")}, ${student.fullName}`}
                        onClick={() => void mark(student, false)}
                      >
                        {t("Undo")}
                      </button>
                    </li>
                  );
                })}
            </ul>
          )}
        </section>
      </div>

      <ConfirmDialog
        open={closing}
        title={t("Finish attendance?")}
        body={
          absent.length === 0
            ? t("Everyone is marked here.")
            : `${absent.length} ${absent.length === 1 ? t("student is") : t("students are")} ${t("marked absent. You can open it again later if someone comes late.")}`
        }
        pending={closePending}
        error={closeError}
        tone="primary"
        confirmLabel={t("Finish")}
        pendingLabel={t("Finishing…")}
        onOpenChange={(open) => {
          if (!open && !closePending) {
            setClosing(false);
          }
        }}
        onConfirm={() => void confirmClose()}
      />
    </div>
  );
}

function sourceLabel(source: SessionMark["source"]) {
  return source === "manual" ? t("by hand") : source === "camera" ? t("camera") : t("card");
}
