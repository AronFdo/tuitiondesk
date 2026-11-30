import { after } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { sendTextlk } from "@/lib/sms/textlk";
import { smsBody, type SmsKind } from "@/lib/sms/templates";

// Sends what is queued in sms_messages (supabase/sql/033). Runs with the
// service role: messages are queued by database triggers in each person's
// own transaction, and this only delivers them.
//
// Server settings (.env.local, and the host's environment):
//   TEXTLK_API_TOKEN   Text.lk API token (dashboard > Developers).
//   TEXTLK_SENDER_ID   Approved sender ID used when an institute has none.
//   SMS_DRY_RUN=1      Log messages instead of sending them (for testing).
// Without a token (and no dry run) nothing is sent and messages wait.

const MAX_ATTEMPTS = 3;
// Arrival and leaving news is stale after this; it is dropped, not sent late.
const LIVE_FOR_MS = 2 * 60 * 60 * 1000;
const CONCURRENCY = 5;

type Config =
  | { mode: "live"; token: string; defaultSender: string | null }
  | { mode: "dry-run"; defaultSender: string | null }
  | { mode: "off" };

function smsConfig(): Config {
  const defaultSender = process.env.TEXTLK_SENDER_ID?.trim() || null;
  if (process.env.SMS_DRY_RUN === "1") {
    return { mode: "dry-run", defaultSender };
  }
  const token = process.env.TEXTLK_API_TOKEN?.trim();
  return token ? { mode: "live", token, defaultSender } : { mode: "off" };
}

export function smsConfigured() {
  return smsConfig().mode !== "off";
}

export type SendSummary = { sent: number; retrying: number; failed: number };

export async function sendQueuedSms({
  batch = 25,
  budgetMs = 20_000,
}: { batch?: number; budgetMs?: number } = {}): Promise<SendSummary> {
  const summary: SendSummary = { sent: 0, retrying: 0, failed: 0 };
  const config = smsConfig();
  if (config.mode === "off") {
    return summary;
  }
  const admin = createAdminClient();
  if (!admin.ok) {
    console.error("sendQueuedSms", admin.error);
    return summary;
  }
  const supabase = admin.client;
  const stopAt = Date.now() + budgetMs;

  while (Date.now() < stopAt) {
    const { data: rows, error } = await supabase.rpc("claim_sms", { p_limit: batch });
    if (error) {
      // Before 033_sms.sql has run, there is nothing to send.
      if (error.code !== "PGRST202") {
        console.error("claim_sms", error.code, error.message);
      }
      return summary;
    }
    const claimed = rows ?? [];
    for (let index = 0; index < claimed.length; index += CONCURRENCY) {
      const outcomes = await Promise.all(
        claimed.slice(index, index + CONCURRENCY).map((row) => deliver(supabase, config, row)),
      );
      for (const outcome of outcomes) {
        summary[outcome] += 1;
      }
    }
    if (claimed.length < batch) {
      break;
    }
  }
  return summary;
}

type Claimed = {
  id: string;
  kind: SmsKind;
  recipient: string | null;
  payload: unknown;
  attempts: number;
  created_at: string;
  sender_id: string | null;
};

type Admin = Extract<ReturnType<typeof createAdminClient>, { ok: true }>["client"];

async function deliver(
  supabase: Admin,
  config: Exclude<Config, { mode: "off" }>,
  row: Claimed,
): Promise<keyof SendSummary> {
  const finish = async (fields: {
    status: "sent" | "failed" | "queued";
    body?: string | null;
    provider_uid?: string | null;
    error?: string | null;
    next_attempt_at?: string;
    sent_at?: string | null;
  }) => {
    const { error } = await supabase
      .from("sms_messages")
      .update({ ...fields, updated_at: new Date().toISOString() })
      .eq("id", row.id);
    if (error) {
      console.error("sms_messages update", row.id, error.message);
    }
  };

  const live = row.kind === "arrival" || row.kind === "leaving";
  if (live && Date.now() - Date.parse(row.created_at) > LIVE_FOR_MS) {
    await finish({ status: "failed", error: "too_late" });
    return "failed";
  }
  const payload = row.payload && typeof row.payload === "object" && !Array.isArray(row.payload)
    ? (row.payload as Record<string, unknown>)
    : {};
  const body = smsBody(row.kind, payload);
  if (!body || !row.recipient) {
    await finish({ status: "failed", error: body ? "no_recipient" : "bad_payload" });
    return "failed";
  }
  const senderId = row.sender_id ?? config.defaultSender;
  if (!senderId) {
    await finish({ status: "failed", body, error: "no_sender_id" });
    return "failed";
  }

  if (config.mode === "dry-run") {
    console.info(`[sms dry run] to ${row.recipient} from ${senderId}: ${body}`);
    await finish({ status: "sent", body, provider_uid: "dry-run", error: null, sent_at: new Date().toISOString() });
    return "sent";
  }

  const result = await sendTextlk({ token: config.token, senderId, recipient: row.recipient, message: body });
  if (result.ok) {
    await finish({ status: "sent", body, provider_uid: result.uid, error: null, sent_at: new Date().toISOString() });
    return "sent";
  }
  if (row.attempts >= MAX_ATTEMPTS) {
    await finish({ status: "failed", body, error: result.error });
    return "failed";
  }
  // Back off 2, 4, 8 minutes. The next scan, payment or daily run picks it up.
  const wait = 2 ** row.attempts * 60_000;
  await finish({
    status: "queued",
    body,
    error: result.error,
    next_attempt_at: new Date(Date.now() + wait).toISOString(),
  });
  return "retrying";
}

// Call from a server action that may have queued messages: they are sent
// after the response goes out, so scanning and saving stay fast.
export function sendSmsSoon() {
  if (!smsConfigured()) {
    return;
  }
  after(async () => {
    try {
      await sendQueuedSms({ budgetMs: 10_000 });
    } catch (error) {
      console.error("sendSmsSoon", error);
    }
  });
}
