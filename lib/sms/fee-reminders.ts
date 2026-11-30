import { daysBetween, previousMonth } from "@/lib/dates";
import { nextTuitionDate } from "@/lib/dues";

// One enrolment, as fee_reminder_candidates() (supabase/sql/033) returns it.
export type ReminderCandidate = {
  institute_id: string;
  student_id: string;
  course_id: string;
  course_name: string;
  monthly_fee_minor: number;
  tuition_due_day: number;
  start_date: string;
  paid_through: string | null;
};

export type FeeReminder = {
  institute_id: string;
  student_id: string;
  kind: "fee_due" | "fee_overdue";
  dedupe_key: string;
  payload: {
    course: string;
    amount_minor: number;
    period_month: string;
    due_on: string;
  };
};

// A reminder goes out in the 3 days before a month's fee is due, and once
// more from 3 days after it was due if it is still unpaid. The windows are
// a few days wide so a missed daily run still sends it; the dedupe key keeps
// it to one of each per month. Months that went overdue more than
// OVERDUE_UNTIL days ago are not chased again, so switching reminders on
// does not text everyone about old debts.
export const DUE_SOON_DAYS = 3;
export const OVERDUE_AFTER_DAYS = 3;
export const OVERDUE_UNTIL_DAYS = 10;

export function feeReminders(candidates: ReminderCandidate[], today: string): FeeReminder[] {
  const reminders: FeeReminder[] = [];
  for (const candidate of candidates) {
    if (!candidate.tuition_due_day || candidate.monthly_fee_minor <= 0) {
      continue;
    }
    // Walk the unpaid months from the oldest, up to the one due next.
    // Tuition is paid in arrears (lib/dues.ts): a month is due the month after.
    let due = nextTuitionDate(candidate.tuition_due_day, candidate.paid_through, candidate.start_date);
    for (let guard = 0; guard < 24 && daysBetween(today, due) <= DUE_SOON_DAYS; guard += 1) {
      const month = `${previousMonth(due)}-01`;
      const daysLeft = daysBetween(today, due);
      const kind =
        daysLeft >= 1 && daysLeft <= DUE_SOON_DAYS
          ? "fee_due"
          : -daysLeft >= OVERDUE_AFTER_DAYS && -daysLeft <= OVERDUE_UNTIL_DAYS
            ? "fee_overdue"
            : null;
      if (kind) {
        reminders.push({
          institute_id: candidate.institute_id,
          student_id: candidate.student_id,
          kind,
          dedupe_key: `${kind}:${candidate.student_id}:${candidate.course_id}:${month}`,
          payload: {
            course: candidate.course_name,
            amount_minor: candidate.monthly_fee_minor,
            period_month: month,
            due_on: due,
          },
        });
      }
      due = nextTuitionDate(candidate.tuition_due_day, month, candidate.start_date);
    }
  }
  return reminders;
}
