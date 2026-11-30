import { describe, expect, it } from "vitest";
import { SMS_LIMIT, smsBody } from "../lib/sms/templates";

const base = { institute: "Bright Minds", student: "Nimali", course: "Grade 10 Maths" };

describe("smsBody", () => {
  it("words an arrival with the time in Sri Lanka", () => {
    // 09:35 UTC is 3:05 PM in Colombo.
    expect(smsBody("arrival", { ...base, at: "2026-12-01T09:35:00Z" })).toBe(
      "Bright Minds: Nimali arrived at Grade 10 Maths at 3:05 PM.",
    );
  });

  it("words a leaving", () => {
    expect(smsBody("leaving", { ...base, at: "2026-12-01T11:40:00Z" })).toBe(
      "Bright Minds: Nimali left Grade 10 Maths at 5:10 PM.",
    );
  });

  it("words a payment with the receipt number", () => {
    expect(
      smsBody("payment", { ...base, amount_minor: 250000, period_month: "2026-11-01", receipt_no: 42 }),
    ).toBe("Bright Minds: Received LKR 2,500 for Nimali's Grade 10 Maths fee (Nov 2026). Receipt 42. Thank you.");
  });

  it("words fee reminders before and after the due date", () => {
    const fee = { ...base, amount_minor: 150000, period_month: "2026-11-01", due_on: "2026-12-05" };
    expect(smsBody("fee_due", fee)).toBe(
      "Bright Minds: Reminder: Nimali's Grade 10 Maths fee of LKR 1,500 for Nov 2026 is due on 5 Dec.",
    );
    expect(smsBody("fee_overdue", fee)).toBe(
      "Bright Minds: Nimali's Grade 10 Maths fee of LKR 1,500 for Nov 2026 was due on 5 Dec and is still unpaid.",
    );
  });

  it("keeps the longest names to one plain SMS", () => {
    const long = {
      institute: "The Very Long Name Of A Tuition Institute In Colombo",
      student: "Kumarasinghe Mudiyanselage Nimali",
      course: "Advanced Level Combined Mathematics Revision",
      amount_minor: 1250000,
      period_month: "2026-11-01",
      due_on: "2026-12-05",
      receipt_no: 123456,
      at: "2026-12-01T09:35:00Z",
    };
    for (const kind of ["arrival", "leaving", "payment", "fee_due", "fee_overdue"] as const) {
      const body = smsBody(kind, long);
      expect(body).not.toBeNull();
      expect(body!.length).toBeLessThanOrEqual(SMS_LIMIT);
      // Plain ASCII only: anything else switches the SMS to 70-character Unicode.
      expect(body).toMatch(/^[\x20-\x7E]+$/);
    }
  });

  it("swaps typographic punctuation for plain characters", () => {
    expect(smsBody("arrival", { ...base, student: "O’Neil – Jr", at: "2026-12-01T09:35:00Z" })).toBe(
      "Bright Minds: O'Neil - Jr arrived at Grade 10 Maths at 3:05 PM.",
    );
  });

  it("refuses a payload with a missing part", () => {
    expect(smsBody("arrival", { ...base })).toBeNull();
    expect(smsBody("payment", { ...base, period_month: "2026-11-01" })).toBeNull();
    expect(smsBody("fee_due", { ...base, amount_minor: 100, period_month: "2026-11-01" })).toBeNull();
    expect(smsBody("arrival", { institute: "X", course: "Y", at: "2026-12-01T09:35:00Z" })).toBeNull();
  });
});
