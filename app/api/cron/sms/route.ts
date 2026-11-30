import { colomboToday } from "@/lib/dates";
import { feeReminders, type ReminderCandidate } from "@/lib/sms/fee-reminders";
import { sendQueuedSms } from "@/lib/sms/send";
import { createAdminClient } from "@/lib/supabase/admin";

// The daily text message run (vercel.json schedules it for 08:00 in Sri
// Lanka). Queues the day's fee reminders, then sends everything waiting,
// including retries of messages that failed earlier.
//
// Vercel sends "Authorization: Bearer <CRON_SECRET>" when CRON_SECRET is set
// in the project's environment; any other caller is turned away.
export const maxDuration = 60;

const PAGE = 1000;

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const admin = createAdminClient();
  if (!admin.ok) {
    return Response.json({ error: admin.error }, { status: 500 });
  }
  const supabase = admin.client;

  const candidates: ReminderCandidate[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase.rpc("fee_reminder_candidates").range(from, from + PAGE - 1);
    if (error) {
      console.error("fee_reminder_candidates", error.code, error.message);
      return Response.json({ error: "Could not load fee reminders. Has 033_sms.sql been run?" }, { status: 500 });
    }
    candidates.push(...(data ?? []));
    if ((data ?? []).length < PAGE) {
      break;
    }
  }

  const reminders = feeReminders(candidates, colomboToday());
  for (let index = 0; index < reminders.length; index += 500) {
    const { error } = await supabase.rpc("enqueue_sms_batch", { p_items: reminders.slice(index, index + 500) });
    if (error) {
      console.error("enqueue_sms_batch", error.code, error.message);
      return Response.json({ error: "Could not queue fee reminders." }, { status: 500 });
    }
  }

  const sent = await sendQueuedSms({ batch: 50, budgetMs: 45_000 });
  return Response.json({ reminders: reminders.length, ...sent });
}
