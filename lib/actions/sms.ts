"use server";

import { refresh } from "next/cache";
import { z } from "zod";
import type { ActionResult } from "@/lib/action-result";
import { can } from "@/lib/permissions";
import { createClient } from "@/lib/supabase/server";
import { getStaff } from "@/lib/supabase/session";
import { t } from "@/lib/t";

const smsSettingsSchema = z.object({
  senderId: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9 ]{0,11}$/, "Use up to 11 letters, numbers or spaces for the sender name."),
  arrival: z.boolean(),
  leaving: z.boolean(),
  payment: z.boolean(),
  feeReminders: z.boolean(),
});

export type SmsSettingsInput = z.infer<typeof smsSettingsSchema>;

export async function updateSmsSettings(input: SmsSettingsInput): Promise<ActionResult> {
  const parsed = smsSettingsSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: t(parsed.error.issues[0]?.message ?? "Check the form and try again.") };
  }
  const staff = await getStaff();
  if (!staff) {
    return { ok: false, error: t("Sign in to continue.") };
  }
  if (!can(staff, "institute.manage")) {
    return { ok: false, error: t("Only the class owner can do that.") };
  }
  const supabase = await createClient();
  const { error } = await supabase
    .from("institutes")
    .update({
      sms_sender_id: parsed.data.senderId || null,
      sms_arrival: parsed.data.arrival,
      sms_leaving: parsed.data.leaving,
      sms_payment: parsed.data.payment,
      sms_fee_reminders: parsed.data.feeReminders,
    })
    .eq("id", staff.institute.id);
  if (error) {
    console.error("updateSmsSettings", error.code, error.message);
    return {
      ok: false,
      error:
        error.code === "42703" || error.code === "PGRST204"
          ? t("Text messages are not set up yet. Run 033_sms.sql in Supabase, then try again.")
          : t("Those settings could not be saved. Check your connection and try again."),
    };
  }
  refresh();
  return { ok: true, data: undefined };
}
