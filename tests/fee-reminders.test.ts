import { describe, expect, it } from "vitest";
import { feeReminders, type ReminderCandidate } from "../lib/sms/fee-reminders";

// Due on the 5th; tuition is paid in arrears, so November's fee is due 5 Dec.
const candidate = (overrides: Partial<ReminderCandidate> = {}): ReminderCandidate => ({
  institute_id: "i1",
  student_id: "s1",
  course_id: "c1",
  course_name: "Maths",
  monthly_fee_minor: 150000,
  tuition_due_day: 5,
  start_date: "2026-09-01",
  paid_through: "2026-10-01",
  ...overrides,
});

const kinds = (today: string, overrides?: Partial<ReminderCandidate>) =>
  feeReminders([candidate(overrides)], today).map((reminder) => `${reminder.kind}:${reminder.payload.period_month}`);

describe("feeReminders", () => {
  it("reminds in the 3 days before the due date", () => {
    expect(kinds("2026-12-01")).toEqual([]);
    expect(kinds("2026-12-02")).toEqual(["fee_due:2026-11-01"]);
    expect(kinds("2026-12-04")).toEqual(["fee_due:2026-11-01"]);
    expect(kinds("2026-12-05")).toEqual([]);
  });

  it("chases once it is 3 days overdue, for a week", () => {
    expect(kinds("2026-12-07")).toEqual([]);
    expect(kinds("2026-12-08")).toEqual(["fee_overdue:2026-11-01"]);
    expect(kinds("2026-12-15")).toEqual(["fee_overdue:2026-11-01"]);
    expect(kinds("2026-12-16")).toEqual([]);
  });

  it("stops once the month is paid", () => {
    expect(kinds("2026-12-08", { paid_through: "2026-11-01" })).toEqual([]);
  });

  it("still reminds about the next month when older months are owed", () => {
    // Paid up to August; every month since is unpaid. On 2 Jan, December's
    // fee is due in 3 days; November's went overdue too long ago to chase.
    expect(kinds("2027-01-02", { paid_through: "2026-08-01" })).toEqual(["fee_due:2026-12-01"]);
  });

  it("starts from the month the student joined", () => {
    expect(kinds("2026-12-02", { start_date: "2026-11-15", paid_through: null })).toEqual(["fee_due:2026-11-01"]);
    expect(kinds("2026-12-02", { start_date: "2026-12-01", paid_through: null })).toEqual([]);
  });

  it("keys each reminder to the student, course and month", () => {
    const [reminder] = feeReminders([candidate()], "2026-12-02");
    expect(reminder).toEqual({
      institute_id: "i1",
      student_id: "s1",
      kind: "fee_due",
      dedupe_key: "fee_due:s1:c1:2026-11-01",
      payload: { course: "Maths", amount_minor: 150000, period_month: "2026-11-01", due_on: "2026-12-05" },
    });
  });

  it("skips courses without a fee or due day", () => {
    expect(kinds("2026-12-02", { monthly_fee_minor: 0 })).toEqual([]);
    expect(kinds("2026-12-02", { tuition_due_day: 0 })).toEqual([]);
  });
});
