import { formatMonth, formatShortDate, formatTime } from "@/lib/dates";
import { formatLkr } from "@/lib/money";

export const SMS_KINDS = ["arrival", "leaving", "payment", "fee_due", "fee_overdue"] as const;
export type SmsKind = (typeof SMS_KINDS)[number];

// One SMS is 160 plain (GSM-7) characters; past that it is billed as two.
// Names are clipped so even long ones fit in one message.
export const SMS_LIMIT = 160;

type Payload = Record<string, unknown>;

function text(payload: Payload, key: string): string | null {
  const value = payload[key];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function int(payload: Payload, key: string): number | null {
  const value = payload[key];
  return typeof value === "number" && Number.isInteger(value) ? value : null;
}

// Plain characters only: curly quotes, dashes and the ellipsis are not in
// the GSM-7 alphabet and would halve the message length.
function plain(value: string) {
  return value
    .replace(/[‘’ʼ]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/…/g, "...")
    .replace(/\s+/g, " ")
    .trim();
}

function clip(value: string, max: number) {
  const clean = plain(value);
  return clean.length <= max ? clean : `${clean.slice(0, max - 1).trimEnd()}.`;
}

// The wording parents receive, or null when the payload is missing a part
// (the message is then marked failed instead of sending something garbled).
export function smsBody(kind: SmsKind, payload: Payload): string | null {
  const institute = text(payload, "institute");
  const student = text(payload, "student");
  const course = text(payload, "course");
  if (!institute || !student || !course) {
    return null;
  }
  const from = clip(institute, 30);
  const who = clip(student, 25);
  const what = clip(course, 30);

  if (kind === "arrival" || kind === "leaving") {
    const at = text(payload, "at");
    if (!at || Number.isNaN(Date.parse(at))) {
      return null;
    }
    const time = formatTime(at).toUpperCase();
    return kind === "arrival"
      ? `${from}: ${who} arrived at ${what} at ${time}.`
      : `${from}: ${who} left ${what} at ${time}.`;
  }

  const amount = int(payload, "amount_minor");
  const month = text(payload, "period_month");
  if (amount === null || !month) {
    return null;
  }
  const money = formatLkr(amount);
  const period = formatMonth(month);

  if (kind === "payment") {
    const receipt = int(payload, "receipt_no");
    const receiptText = receipt === null ? "" : ` Receipt ${receipt}.`;
    return `${from}: Received ${money} for ${who}'s ${what} fee (${period}).${receiptText} Thank you.`;
  }

  const dueOn = text(payload, "due_on");
  if (!dueOn) {
    return null;
  }
  const due = formatShortDate(dueOn);
  return kind === "fee_due"
    ? `${from}: Reminder: ${who}'s ${what} fee of ${money} for ${period} is due on ${due}.`
    : `${from}: ${who}'s ${what} fee of ${money} for ${period} was due on ${due} and is still unpaid.`;
}
