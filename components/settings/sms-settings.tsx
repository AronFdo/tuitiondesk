"use client";

import { useState } from "react";
import { useForm } from "react-hook-form";
import { TextField } from "@/components/form/text-field";
import { Button } from "@/components/ui/button";
import { updateSmsSettings, type SmsSettingsInput } from "@/lib/actions/sms";
import { t } from "@/lib/t";

const KINDS: { name: Exclude<keyof SmsSettingsInput, "senderId">; label: string; hint: string }[] = [
  {
    name: "arrival",
    label: t("Arrived at class"),
    hint: t("When a student's card is scanned in, or they are marked here by hand."),
  },
  {
    name: "leaving",
    label: t("Gone home"),
    hint: t("When a card is scanned in Leaving mode at the end of class."),
  },
  {
    name: "payment",
    label: t("Payment received"),
    hint: t("When a tuition payment is recorded, with the receipt number."),
  },
  {
    name: "feeReminders",
    label: t("Fee reminders"),
    hint: t("3 days before a month's fee is due, and once more 3 days after if it is still unpaid."),
  },
];

export function SmsSettingsForm({ defaults }: { defaults: SmsSettingsInput }) {
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const form = useForm<SmsSettingsInput>({ defaultValues: defaults });

  return (
    <form
      className="flex max-w-md flex-col gap-4"
      onSubmit={form.handleSubmit(async (values) => {
        setError(null);
        setNotice(null);
        setPending(true);
        const result = await updateSmsSettings(values).catch(() => null);
        setPending(false);
        if (!result?.ok) {
          setError(result?.error ?? t("No connection. Those settings were not saved. Try again when you are back online."));
          return;
        }
        setNotice(t("Text message settings saved"));
      })}
    >
      <fieldset className="flex flex-col gap-3">
        <legend className="text-sm font-medium text-ink">{t("Send a text to the guardian's phone when")}</legend>
        {KINDS.map((kind) => (
          <label key={kind.name} className="flex min-h-11 items-start gap-3">
            <input type="checkbox" className="mt-0.5 size-5 shrink-0 accent-forest" {...form.register(kind.name)} />
            <span>
              <span className="block text-ink">{kind.label}</span>
              <span className="block text-sm text-slate">{kind.hint}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <TextField
        label={t("Sender name (optional)")}
        hint={t("Shown as who the text is from. It must be approved for the TuitionDesk Text.lk account first. Leave empty to use the default.")}
        maxLength={11}
        autoComplete="off"
        {...form.register("senderId")}
      />
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <p role="status" className="text-sm text-slate">
        {notice}
      </p>
      <Button type="submit" className="h-11" disabled={pending}>
        {pending ? t("Saving…") : t("Save text message settings")}
      </Button>
    </form>
  );
}
