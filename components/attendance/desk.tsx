"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { CameraScanner } from "@/components/attendance/camera-scanner";
import { playScanSound } from "@/components/attendance/sounds";
import { useLocalValue } from "@/components/attendance/use-local-value";
import { useScanner } from "@/components/attendance/use-scanner";
import { initials, StudentAvatar } from "@/components/students/student-avatar";
import {
  deskLeave,
  deskScan,
  setAttendance,
  setLeft,
  type DeskClassOption,
  type DeskOutcome,
  type LeaveOutcome,
} from "@/lib/actions/attendance";
import { classesOnDay, deskQueueId, markKey } from "@/lib/attendance-desk";
import type { DeskMark, DeskPage, DeskSession, DeskStudent, SessionMark } from "@/lib/attendance";
import { formatDate, formatTime } from "@/lib/dates";
import { addToQueue, queueKey, readQueue, writeQueue, type QueuedScan } from "@/lib/scan-queue";
import { parseCardPayload } from "@/lib/student-card";
import { t } from "@/lib/t";

type PanelStudent = { fullName: string; code: string | null; photoUrl: string | null; feesOverdue: boolean };

type LastScan =
  | { kind: "idle" }
  | {
      kind: DeskOutcome["status"] | LeaveOutcome["status"] | "not_card" | "offline" | "error";
      student: PanelStudent | null;
      courseName: string | null;
      at: string;
      message?: string;
      // Changes on every scan so the panel flashes even for the same student.
      id: number;
    };

// A scan the desk could not place: staff pick the class.
type Choice = {
  studentId: string;
  fullName: string;
  code: string | null;
  options: DeskClassOption[];
  token: string;
  source: "scanner" | "camera";
  scannedAt: string;
};

const REPEAT_MS = { scanner: 3000, camera: 5000 };
const SEARCH_LIMIT = 8;

function storage() {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

// One screen for every class: scan any student's card and the desk puts them
// in the class they are here for.
export function Desk({ desk }: { desk: DeskPage }) {
  // A plain string, memoized so React Compiler knows it does not change.
  const queueId = useMemo(() => deskQueueId(desk.today), [desk.today]);
  const students = useMemo(() => new Map(desk.students.map((student) => [student.id, student])), [desk.students]);
  const classNames = useMemo(() => new Map(desk.classes.map((course) => [course.id, course.name])), [desk.classes]);
  const [sessions, setSessions] = useState(() => new Map(desk.sessions.map((session) => [session.courseId, session])));
  const [marks, setMarks] = useState(
    () => new Map(desk.marks.map((mark) => [markKey(mark.sessionId, mark.studentId), mark])),
  );
  const [choices, setChoices] = useState<Choice[]>([]);
  const [last, setLast] = useState<LastScan>({ kind: "idle" });
  const [queueText] = useLocalValue(queueKey(queueId));
  const queue = useMemo(() => (queueText ? readQueue({ getItem: () => queueText }, queueId) : []), [queueText, queueId]);
  const [mutedText, setMutedText] = useLocalValue("td-scan-muted");
  const muted = mutedText === "1";
  // Arriving (the default) or Leaving: at the end of the day, staff switch to
  // Leaving and scan cards as students go home. Remembered on this device.
  const [modeText, setModeText] = useLocalValue("td-scan-mode:desk");
  const leaving = modeText === "leave";
  const [camera, setCamera] = useState(false);
  const [focused, setFocused] = useState(true);
  const [filter, setFilter] = useState("");
  const [rowError, setRowError] = useState<string | null>(null);
  const recent = useRef(new Map<string, number>());
  const scanCount = useRef(0);
  const flushing = useRef(false);
  const frame = useRef<HTMLDivElement>(null);

  // Keyboard scanners type into the focused window only.
  useEffect(() => {
    const update = () => setFocused(document.hasFocus());
    update();
    window.addEventListener("focus", update);
    window.addEventListener("blur", update);
    return () => {
      window.removeEventListener("focus", update);
      window.removeEventListener("blur", update);
    };
  }, []);

  const sound = useCallback(
    (kind: "ok" | "repeat" | "problem") => {
      if (!muted) {
        playScanSound(kind);
      }
    },
    [muted],
  );

  const panelStudent = useCallback(
    (outcome: { studentId: string | null; fullName: string | null; code: string | null }): PanelStudent | null => {
      const known = outcome.studentId ? students.get(outcome.studentId) : undefined;
      if (known) {
        return { fullName: known.fullName, code: known.code, photoUrl: known.photoUrl, feesOverdue: known.feesOverdue };
      }
      return outcome.fullName ? { fullName: outcome.fullName, code: outcome.code, photoUrl: null, feesOverdue: false } : null;
    },
    [students],
  );

  const show = useCallback(
    (kind: Exclude<LastScan["kind"], "idle">, student: PanelStudent | null, courseName: string | null = null, message?: string) => {
      scanCount.current += 1;
      setLast({ kind, student, courseName, at: new Date().toISOString(), message, id: scanCount.current });
    },
    [],
  );

  const applyOutcome = useCallback(
    (
      outcome: DeskOutcome,
      token: string | null,
      scannedAt: string,
      source: SessionMark["source"],
      quiet = false,
    ) => {
      const { studentId, sessionId, courseId } = outcome;
      if ((outcome.status === "marked" || outcome.status === "already") && studentId && sessionId && courseId) {
        setSessions((current) =>
          current.has(courseId) ? current : new Map(current).set(courseId, { id: sessionId, courseId, open: true }),
        );
        setMarks((current) => {
          const key = markKey(sessionId, studentId);
          if (current.has(key)) {
            return current;
          }
          return new Map(current).set(key, {
            studentId,
            sessionId,
            courseId,
            scannedAt,
            source,
            leftAt: null,
          });
        });
      }
      if (studentId && outcome.status !== "choose") {
        setChoices((current) => current.filter((choice) => choice.studentId !== studentId));
      }
      if (outcome.status === "choose" && studentId && token && source !== "manual") {
        const choice: Choice = {
          studentId,
          fullName: outcome.fullName ?? "",
          code: outcome.code,
          options: outcome.options,
          token,
          source,
          scannedAt,
        };
        setChoices((current) => [choice, ...current.filter((item) => item.studentId !== studentId)]);
      }
      if (quiet) {
        return;
      }
      show(outcome.status, panelStudent(outcome), outcome.courseName);
      sound(outcome.status === "marked" ? "ok" : outcome.status === "already" || outcome.status === "choose" ? "repeat" : "problem");
    },
    [panelStudent, show, sound],
  );

  const applyLeaveOutcome = useCallback(
    (outcome: LeaveOutcome, leftAt: string, quiet = false) => {
      if (outcome.status === "left" && outcome.studentId) {
        const leftSessions = new Set(outcome.sessionIds);
        const studentId = outcome.studentId;
        setMarks((current) => {
          const next = new Map(current);
          for (const [key, mark] of current) {
            if (mark.studentId === studentId && leftSessions.has(mark.sessionId) && !mark.leftAt) {
              next.set(key, { ...mark, leftAt });
            }
          }
          return next;
        });
      }
      if (quiet) {
        return;
      }
      show(outcome.status, panelStudent(outcome));
      sound(outcome.status === "left" ? "ok" : outcome.status === "already_left" ? "repeat" : "problem");
    },
    [panelStudent, show, sound],
  );

  // Writing fires the storage event useLocalValue listens to, so the banner
  // updates by itself.
  const saveQueue = useCallback(
    (next: QueuedScan[]) => {
      writeQueue(storage(), queueId, next);
      window.dispatchEvent(new CustomEvent("td-local-value", { detail: queueKey(queueId) }));
    },
    [queueId],
  );

  const handleScan = useCallback(
    async (text: string, source: "scanner" | "camera") => {
      setFilter("");
      const token = parseCardPayload(text);
      if (!token) {
        show("not_card", null);
        sound("problem");
        return;
      }
      const mode = leaving ? ("leave" as const) : undefined;
      const now = Date.now();
      const key = `${mode ?? "arrive"}:${token}`;
      const seen = recent.current.get(key);
      if (seen && now - seen < REPEAT_MS[source]) {
        return;
      }
      recent.current.set(key, now);
      const scannedAt = new Date(now).toISOString();

      try {
        if (mode === "leave") {
          const result = await deskLeave({ scanned: text, source, scannedAt });
          if (!result.ok) {
            show("error", null, null, result.error);
            sound("problem");
            return;
          }
          applyLeaveOutcome(result.data, scannedAt);
        } else {
          const result = await deskScan({ scanned: text, source, scannedAt });
          if (!result.ok) {
            show("error", null, null, result.error);
            sound("problem");
            return;
          }
          applyOutcome(result.data, text, scannedAt, source);
        }
      } catch {
        // No connection: keep the scan on this device and send it later.
        saveQueue(addToQueue(readQueue(storage(), queueId), { token: text, scannedAt, source, mode }));
        show("offline", null);
        sound("repeat");
      }
    },
    [applyLeaveOutcome, applyOutcome, leaving, queueId, saveQueue, show, sound],
  );

  const flush = useCallback(async () => {
    if (flushing.current) {
      return;
    }
    const pending = readQueue(storage(), queueId);
    if (pending.length === 0) {
      return;
    }
    flushing.current = true;
    let remaining = pending;
    for (const scan of pending) {
      try {
        if (scan.mode === "leave") {
          const result = await deskLeave({ scanned: scan.token, source: scan.source, scannedAt: scan.scannedAt });
          if (result.ok) {
            applyLeaveOutcome(result.data, scan.scannedAt, true);
          }
        } else {
          const result = await deskScan({ scanned: scan.token, source: scan.source, scannedAt: scan.scannedAt });
          if (result.ok) {
            // A scan that needs a class waits in "Which class?".
            applyOutcome(result.data, scan.token, scan.scannedAt, scan.source, true);
          }
        }
      } catch {
        break;
      }
      remaining = remaining.filter((item) => item !== scan);
      saveQueue(remaining);
    }
    flushing.current = false;
  }, [applyLeaveOutcome, applyOutcome, queueId, saveQueue]);

  useEffect(() => {
    if (queue.length === 0) {
      return;
    }
    const retry = () => void flush();
    window.addEventListener("online", retry);
    const timer = setInterval(retry, 15_000);
    retry();
    return () => {
      window.removeEventListener("online", retry);
      clearInterval(timer);
    };
  }, [flush, queue.length]);

  useScanner(
    useCallback((text: string) => void handleScan(text, "scanner"), [handleScan]),
    true,
  );

  // Answering "Which class?" for a scanned card.
  async function choose(choice: Choice, courseId: string) {
    setRowError(null);
    const result = await deskScan({
      scanned: choice.token,
      source: choice.source,
      scannedAt: choice.scannedAt,
      courseId,
    }).catch(() => null);
    if (!result?.ok) {
      setRowError(result?.error ?? t("No connection. That change was not saved. Try again when you are back online."));
      return;
    }
    applyOutcome(result.data, choice.token, choice.scannedAt, choice.source);
  }

  // Marking a student here by hand, in one of their classes.
  async function markByHand(student: DeskStudent, courseId: string) {
    setRowError(null);
    const scannedAt = new Date().toISOString();
    const result = await deskScan({ studentId: student.id, source: "manual", scannedAt, courseId }).catch(() => null);
    if (!result?.ok) {
      setRowError(result?.error ?? t("No connection. That change was not saved. Try again when you are back online."));
      return;
    }
    setFilter("");
    applyOutcome(result.data, null, scannedAt, "manual");
  }

  async function undo(mark: DeskMark) {
    setRowError(null);
    const key = markKey(mark.sessionId, mark.studentId);
    setMarks((current) => {
      const next = new Map(current);
      next.delete(key);
      return next;
    });
    const result = await setAttendance({ sessionId: mark.sessionId, studentId: mark.studentId, present: false }).catch(
      () => null,
    );
    if (!result?.ok) {
      setRowError(result?.error ?? t("No connection. That change was not saved. Try again when you are back online."));
      setMarks((current) => new Map(current).set(key, mark));
    }
  }

  async function markLeft(mark: DeskMark, left: boolean) {
    setRowError(null);
    const key = markKey(mark.sessionId, mark.studentId);
    setMarks((current) => new Map(current).set(key, { ...mark, leftAt: left ? new Date().toISOString() : null }));
    const result = await setLeft({ sessionId: mark.sessionId, studentId: mark.studentId, left }).catch(() => null);
    if (!result?.ok) {
      setRowError(result?.error ?? t("No connection. That change was not saved. Try again when you are back online."));
      setMarks((current) => new Map(current).set(key, mark));
    }
  }

  function fullScreen() {
    if (document.fullscreenElement) {
      void document.exitFullscreen();
    } else {
      void frame.current?.requestFullscreen?.().catch(() => undefined);
    }
  }

  const allMarks = [...marks.values()].sort((a, b) => b.scannedAt.localeCompare(a.scannedAt));
  const hereToday = new Set(allMarks.map((mark) => mark.studentId));
  const goneHome = new Set(
    [...hereToday].filter((id) => allMarks.filter((mark) => mark.studentId === id).every((mark) => mark.leftAt)),
  );
  const presentBySession = new Map<string, number>();
  for (const mark of allMarks) {
    presentBySession.set(mark.sessionId, (presentBySession.get(mark.sessionId) ?? 0) + 1);
  }
  const todaysClasses = classesOnDay(desk.classes, desk.today, new Set(sessions.keys()));
  const words = filter.trim().toLowerCase();
  const found = words
    ? desk.students
        .filter((student) => `${student.fullName} ${student.code}`.toLowerCase().includes(words))
        .slice(0, SEARCH_LIMIT)
    : [];

  return (
    <div ref={frame} className="flex flex-col gap-6 bg-paper [&:fullscreen]:overflow-y-auto [&:fullscreen]:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1>{t("Attendance")}</h1>
          <p className="text-slate">
            {`${t("Today")}, ${formatDate(desk.today)} · `}
            <span className="tabular font-medium text-ink">{hereToday.size}</span>
            {` ${t("here")}`}
            {goneHome.size > 0 ? ` · ${goneHome.size} ${t("gone home")}` : ""}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <div role="group" aria-label={t("Scanning")} className="inline-flex h-11 rounded-lg border border-line bg-surface p-1">
            <button type="button" aria-pressed={!leaving} className={segmentClassName(!leaving)} onClick={() => setModeText(null)}>
              {t("Arriving")}
            </button>
            <button type="button" aria-pressed={leaving} className={segmentClassName(leaving)} onClick={() => setModeText("leave")}>
              {t("Leaving")}
            </button>
          </div>
          <button type="button" className={toolClassName} onClick={() => setCamera((value) => !value)}>
            {camera ? t("Stop camera") : t("Use camera")}
          </button>
          <button type="button" className={toolClassName} onClick={() => setMutedText(muted ? null : "1")} aria-pressed={muted}>
            {muted ? t("Sound off") : t("Sound on")}
          </button>
          <button type="button" className={`${toolClassName} hidden md:inline-flex`} onClick={fullScreen}>
            {t("Full screen")}
          </button>
        </div>
      </div>

      <div className={`grid gap-4 ${camera ? "md:grid-cols-[minmax(0,1fr)_320px]" : ""}`}>
        <ScanPanel last={last} focused={focused} leaving={leaving} />
        {/* Always in the page, so each scan's result is read out reliably. */}
        <p role="status" className="sr-only">
          {scanAnnouncement(last)}
        </p>
        {camera ? <CameraScanner onScan={(text) => void handleScan(text, "camera")} /> : null}
      </div>

      {queue.length > 0 ? (
        <p className="rounded-lg bg-[var(--status-due-bg)] px-4 py-3 text-sm text-ink">
          {queue.length === 1
            ? t("1 scan is waiting for the internet. It will be sent automatically.")
            : `${queue.length} ${t("scans are waiting for the internet. They will be sent automatically.")}`}
        </p>
      ) : null}

      {choices.length > 0 ? (
        <section>
          <h2>{t("Which class?")}</h2>
          <p className="mt-1 text-sm text-slate">
            {t("These students are in more than one class that could be on now. Choose the one they came for.")}
          </p>
          <ul className="mt-2">
            {choices.map((choice) => (
              <li key={choice.studentId} className="flex min-h-16 flex-wrap items-center gap-3 border-b border-line py-2">
                <StudentAvatar name={choice.fullName} photoUrl={students.get(choice.studentId)?.photoUrl ?? null} size="sm" />
                <span className="min-w-0 flex-1">
                  <span className="block break-words text-ink">{choice.fullName}</span>
                  <span className="text-sm text-slate">{`${t("Scanned")} ${formatTime(choice.scannedAt)}`}</span>
                </span>
                <span className="flex flex-wrap gap-2">
                  {choice.options.map((option) => (
                    <button
                      key={option.id}
                      type="button"
                      className={rowButtonClassName}
                      aria-label={`${option.name}, ${choice.fullName}`}
                      onClick={() => void choose(choice, option.id)}
                    >
                      {option.name}
                    </button>
                  ))}
                  <button
                    type="button"
                    className="h-11 shrink-0 px-2 text-sm text-slate"
                    aria-label={`${t("Skip")}, ${choice.fullName}`}
                    onClick={() => setChoices((current) => current.filter((item) => item !== choice))}
                  >
                    {t("Skip")}
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section>
        <h2>{t("Classes today")}</h2>
        {todaysClasses.length === 0 ? (
          <p className="mt-2 text-slate">
            {desk.classes.length === 0
              ? t("You have no classes to take attendance for yet.")
              : t("No classes are timetabled for today. Scanned students still go to their class.")}
          </p>
        ) : (
          <ul className="mt-2">
            {todaysClasses.map((course) => {
              const session = sessions.get(course.id);
              const body = (
                <>
                  <span className="min-w-0">
                    <span className="block truncate text-ink">{course.name}</span>
                    <span className="text-sm text-slate">{classStatus(course.scheduleText, session)}</span>
                  </span>
                  <span className="tabular shrink-0 text-sm text-slate">
                    {`${session ? (presentBySession.get(session.id) ?? 0) : 0} / ${course.enrolled} ${t("here")}`}
                  </span>
                </>
              );
              return (
                <li key={course.id} className="border-b border-line">
                  {session ? (
                    <Link href={`/attendance/${session.id}`} className="row pressable justify-between gap-3">
                      {body}
                    </Link>
                  ) : (
                    <div className="row justify-between gap-3">{body}</div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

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
        {words ? (
          found.length === 0 ? (
            <p className="text-slate">{t("No student in your classes matches.")}</p>
          ) : (
            <ul>
              {found.map((student) => (
                <li key={student.id} className="flex min-h-16 flex-wrap items-center gap-3 border-b border-line py-2">
                  <StudentAvatar name={student.fullName} photoUrl={student.photoUrl} size="sm" />
                  <span className="min-w-0 flex-1">
                    <span className="block break-words text-ink">{student.fullName}</span>
                    <span className="tabular text-sm text-slate">{student.code}</span>
                  </span>
                  <span className="flex flex-wrap gap-2">
                    {student.courseIds.map((courseId) => {
                      const session = sessions.get(courseId);
                      const already = session ? marks.has(markKey(session.id, student.id)) : false;
                      const name = classNames.get(courseId) ?? "";
                      return already ? (
                        <span key={courseId} className="inline-flex h-11 items-center px-2 text-sm text-slate">
                          {`${name} · ${t("here")}`}
                        </span>
                      ) : (
                        <button
                          key={courseId}
                          type="button"
                          className={rowButtonClassName}
                          aria-label={`${t("Mark here in")} ${name}, ${student.fullName}`}
                          onClick={() => void markByHand(student, courseId)}
                        >
                          {student.courseIds.length === 1 ? t("Mark here") : name}
                        </button>
                      );
                    })}
                  </span>
                </li>
              ))}
            </ul>
          )
        ) : null}
      </div>

      <section>
        <h2>{`${t("Here today")} (${hereToday.size})`}</h2>
        {allMarks.length === 0 ? (
          <p className="mt-2 text-slate">{t("Scanned students show here, with the class they went to.")}</p>
        ) : (
          <ul className="mt-2">
            {allMarks.map((mark) => {
              const student = students.get(mark.studentId);
              const name = student?.fullName ?? "";
              return (
                <li
                  key={markKey(mark.sessionId, mark.studentId)}
                  className="flex min-h-16 items-center gap-3 border-b border-line py-2"
                >
                  <StudentAvatar name={name} photoUrl={student?.photoUrl ?? null} size="sm" />
                  <span className="min-w-0 flex-1">
                    <span className="block break-words text-ink">{name}</span>
                    <span className="text-sm text-slate">
                      {`${classNames.get(mark.courseId) ?? ""} · ${formatTime(mark.scannedAt)} · ${sourceLabel(mark.source)}`}
                      {mark.leftAt ? ` · ${t("left")} ${formatTime(mark.leftAt)}` : ""}
                    </span>
                  </span>
                  {leaving ? (
                    <button
                      type="button"
                      className={mark.leftAt ? "h-11 shrink-0 px-2 text-sm text-slate" : rowButtonClassName}
                      aria-label={`${mark.leftAt ? t("Undo left") : t("Mark left")}, ${name}`}
                      onClick={() => void markLeft(mark, !mark.leftAt)}
                    >
                      {mark.leftAt ? t("Undo left") : t("Mark left")}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="h-11 shrink-0 px-2 text-sm text-slate"
                      aria-label={`${t("Undo")}, ${name}`}
                      onClick={() => void undo(mark)}
                    >
                      {t("Undo")}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}

function classStatus(scheduleText: string | null, session: DeskSession | undefined) {
  const time = scheduleText?.split(" ")[1] ?? "";
  const state = !session ? t("Nobody scanned yet") : session.open ? t("Taking attendance") : t("Finished");
  return time ? `${time} · ${state}` : state;
}

function segmentClassName(active: boolean) {
  return `inline-flex h-full items-center rounded-md px-3 text-sm font-medium ${active ? "bg-forest text-white" : "text-forest"}`;
}

const toolClassName =
  "press inline-flex h-11 items-center justify-center rounded-lg border border-line bg-surface px-4 text-sm font-medium text-forest";

const rowButtonClassName =
  "h-11 shrink-0 rounded-lg border border-line bg-surface px-3 text-sm font-medium text-forest";

function sourceLabel(source: SessionMark["source"]) {
  return source === "manual" ? t("by hand") : source === "camera" ? t("camera") : t("card");
}

const PANEL: Record<Exclude<LastScan["kind"], "idle">, { title: string; tone: "ok" | "info" | "warn" | "bad" }> = {
  marked: { title: "Here", tone: "ok" },
  already: { title: "Already marked", tone: "info" },
  choose: { title: "Which class?", tone: "warn" },
  not_enrolled: { title: "Not in any of your classes", tone: "warn" },
  archived: { title: "This student has left", tone: "bad" },
  unknown_card: { title: "Card not recognised", tone: "bad" },
  not_card: { title: "Not a TuitionDesk card", tone: "bad" },
  closed: { title: "Attendance is finished for this class", tone: "warn" },
  left: { title: "Gone home", tone: "ok" },
  already_left: { title: "Already marked as gone home", tone: "info" },
  not_here: { title: "Not marked here today", tone: "warn" },
  offline: { title: "Saved on this device", tone: "warn" },
  error: { title: "Not saved", tone: "bad" },
};

const TONE_CLASS = {
  ok: "border-forest bg-mint-soft",
  info: "border-line bg-surface",
  warn: "border-amber bg-[var(--status-due-bg)]",
  bad: "border-[var(--status-overdue-fg)] bg-[var(--status-overdue-bg)]",
};

function ScanPanel({ last, focused, leaving }: { last: LastScan; focused: boolean; leaving: boolean }) {
  if (last.kind === "idle") {
    return (
      <div
        className={`flex min-h-56 flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed p-6 text-center ${leaving ? "border-amber bg-[var(--status-due-bg)]" : "border-line bg-surface"}`}
      >
        <p className="text-xl font-semibold text-forest">{leaving ? t("Scanning students out") : t("Ready to scan")}</p>
        <p className="max-w-sm text-slate">
          {!focused
            ? t("Click anywhere on this page first. The QR reader types into the window you last clicked.")
            : leaving
              ? t("Scan each card as the student goes home.")
              : t("Scan any student's card. They are put in the class they are here for.")}
        </p>
      </div>
    );
  }

  const panel = PANEL[last.kind];
  const detail = scanDetail(last);

  return (
    <div
      key={last.id}
      className={`flex min-h-56 items-center gap-5 rounded-2xl border-2 p-5 motion-safe:animate-in motion-safe:fade-in motion-safe:zoom-in-95 ${TONE_CLASS[panel.tone]}`}
    >
      {last.student?.photoUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={last.student.photoUrl} alt="" className="size-32 shrink-0 rounded-2xl object-cover outline outline-1 -outline-offset-1 outline-black/10 md:size-40" />
      ) : last.student ? (
        <span className="flex size-32 shrink-0 items-center justify-center rounded-2xl bg-surface text-4xl font-semibold text-forest md:size-40">
          {initials(last.student.fullName)}
        </span>
      ) : null}
      <div className="flex min-w-0 flex-col gap-1">
        <p className="text-sm font-medium uppercase tracking-wide text-slate">{t(panel.title)}</p>
        {last.student ? (
          <p className="break-words text-2xl font-semibold leading-tight text-ink md:text-3xl">{last.student.fullName}</p>
        ) : null}
        {last.courseName ? <p className="break-words text-lg font-medium text-forest">{last.courseName}</p> : null}
        {last.student?.code ? <p className="tabular text-slate">{last.student.code}</p> : null}
        {detail ? <p className="text-ink">{detail}</p> : null}
        {last.student?.feesOverdue ? (
          <p className="mt-1 inline-flex w-fit rounded-md bg-[var(--status-overdue-bg)] px-2 py-1 text-sm font-medium text-[var(--status-overdue-fg)]">
            {t("Tuition overdue")}
          </p>
        ) : null}
      </div>
    </div>
  );
}

function scanDetail(last: Exclude<LastScan, { kind: "idle" }>) {
  switch (last.kind) {
    case "marked":
      return `${t("Marked at")} ${formatTime(last.at)}`;
    case "left":
      return `${t("Left at")} ${formatTime(last.at)}`;
    case "choose":
      return t("They are in more than one class that could be on now. Choose one below.");
    case "closed":
      return t("Open the class again from Classes today to add them.");
    case "not_here":
      return t("They were not scanned in today. Switch to Arriving to mark them here first.");
    case "unknown_card":
      return t("This card may have been replaced by a new one. Check the student's page.");
    case "not_enrolled":
      return t("Add them to a class first.");
    case "offline":
      return t("No internet. The scan will be sent when the connection is back.");
    case "error":
      return last.message ?? "";
    default:
      return "";
  }
}

function scanAnnouncement(last: LastScan) {
  if (last.kind === "idle") {
    return "";
  }
  return [
    t(PANEL[last.kind].title),
    last.student?.fullName,
    last.courseName,
    scanDetail(last),
    last.student?.feesOverdue ? t("Tuition overdue") : "",
  ]
    .filter(Boolean)
    .join(". ");
}
