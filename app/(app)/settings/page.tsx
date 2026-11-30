import Link from "next/link";
import { Suspense } from "react";
import { redirect } from "next/navigation";
import {
  InstituteForm,
  LogoForm,
  DueDaysForm,
} from "@/components/settings/institute-forms";
import {
  SettingsNav,
  settingsSection,
  settingsSections,
  type SettingsSection,
} from "@/components/settings/settings-nav";
import { ReceiptSettingsForm } from "@/components/settings/receipt-settings";
import { SmsSettingsForm } from "@/components/settings/sms-settings";
import { formatDate, formatTime, colomboDate } from "@/lib/dates";
import { smsConfigured } from "@/lib/sms/send";
import { loadDueDays } from "@/lib/due-days";
import { createClient } from "@/lib/supabase/server";
import { getStaff } from "@/lib/supabase/session";
import { t } from "@/lib/t";
import { can } from "@/lib/permissions";
import { FormSkeleton } from "@/components/ui/skeleton";

export default function SettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ section?: string }>;
}) {
  return (
    <Suspense fallback={<FormSkeleton />}>
      <Settings searchParams={searchParams} />
    </Suspense>
  );
}

async function Settings({
  searchParams,
}: {
  searchParams: Promise<{ section?: string }>;
}) {
  const staff = await getStaff();
  if (!staff) {
    redirect("/sign-in");
  }

  const section = settingsSection((await searchParams).section);
  const admin = can(staff, "institute.manage");
  const sections = admin ? settingsSections : settingsSections.slice(0, 1);

  return (
    <div>
      <h1>{t("Settings")}</h1>
      <div className="mt-6 flex flex-col gap-8 md:flex-row md:items-start">
        <SettingsNav active={admin ? section : "class"} sections={sections} />
        <div className="min-w-0 flex-1">
          {admin ? (
            <AdminPanel section={section} institute={staff.institute} />
          ) : (
            <ClassSummary institute={staff.institute} />
          )}
        </div>
      </div>
    </div>
  );
}

function AdminPanel({
  section,
  institute,
}: {
  section: SettingsSection;
  institute: {
    id: string;
    name: string;
    phone: string | null;
    address: string | null;
    timezone: string;
  };
}) {
  if (section === "days") {
    return <DueDays instituteId={institute.id} />;
  }
  if (section === "receipts") {
    return <ReceiptSettings instituteId={institute.id} />;
  }
  if (section === "sms") {
    return <SmsSettings instituteId={institute.id} />;
  }
  if (section === "logo") {
    return <LogoForm />;
  }
  if (section === "teachers") {
    return (
      <div className="max-w-md">
        <h2>{t("Staff and logins")}</h2>
        <p className="mt-2 text-slate">
          {t("Add teachers and other staff, give them a login, and choose the courses they teach from the Staff page.")}
        </p>
        <Link
          href="/staff"
          className="press mt-4 inline-flex h-11 items-center justify-center rounded-lg bg-forest px-4 text-sm font-medium text-white"
        >
          {t("Open Staff")}
        </Link>
      </div>
    );
  }
  return <InstituteForm institute={institute} />;
}

async function ReceiptSettings({ instituteId }: { instituteId: string }) {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("institutes")
    .select("receipt_paper_mm, receipt_footer")
    .eq("id", instituteId)
    .maybeSingle();
  if (error || !data) {
    return (
      <p className="max-w-md text-slate">
        {error?.code === "42703"
          ? t("Receipts are not set up yet. Run 021_receipts.sql in Supabase, then refresh.")
          : t("Receipt settings could not be loaded. Refresh the page to try again.")}
      </p>
    );
  }
  return (
    <ReceiptSettingsForm
      defaults={{ paperMm: data.receipt_paper_mm === 58 ? "58" : "80", footer: data.receipt_footer ?? "" }}
    />
  );
}

const SMS_KIND_LABEL: Record<string, string> = {
  arrival: t("Arrived"),
  leaving: t("Gone home"),
  payment: t("Payment"),
  fee_due: t("Fee due soon"),
  fee_overdue: t("Fee overdue"),
};

const SMS_STATUS_LABEL: Record<string, string> = {
  queued: t("Waiting"),
  sending: t("Sending"),
  sent: t("Sent"),
  failed: t("Not sent"),
  skipped: t("Skipped"),
};

const SMS_ERROR_LABEL: Record<string, string> = {
  no_parent_phone: t("No guardian phone on the student's details"),
  too_late: t("Not sent in time, so it was dropped"),
  no_sender_id: t("No sender name is set up"),
};

async function SmsSettings({ instituteId }: { instituteId: string }) {
  const supabase = await createClient();
  const [settingsResult, logResult] = await Promise.all([
    supabase
      .from("institutes")
      .select("sms_sender_id, sms_arrival, sms_leaving, sms_payment, sms_fee_reminders")
      .eq("id", instituteId)
      .maybeSingle(),
    supabase
      .from("sms_messages")
      .select("id, kind, status, recipient, error, payload, created_at")
      .eq("institute_id", instituteId)
      .order("created_at", { ascending: false })
      .limit(30),
  ]);
  const settings = settingsResult.data;
  if (settingsResult.error || !settings) {
    return (
      <p className="max-w-md text-slate">
        {settingsResult.error?.code === "42703"
          ? t("Text messages are not set up yet. Run 033_sms.sql in Supabase, then refresh.")
          : t("Text message settings could not be loaded. Refresh the page to try again.")}
      </p>
    );
  }
  const log = logResult.data ?? [];

  return (
    <div className="flex flex-col gap-8">
      <div>
        <h2 className="text-lg">{t("Text messages")}</h2>
        <p className="mt-1 max-w-md text-sm text-slate">
          {t("Texts go to the guardian phone on each student's details. Each text costs a small amount, so switch on only what parents need.")}
        </p>
        {smsConfigured() ? null : (
          <p className="mt-3 max-w-md rounded-lg bg-[var(--status-due-bg)] px-4 py-3 text-sm text-ink">
            {t("Text messages are not connected on this server yet. Texts you switch on wait and go out once they are.")}
          </p>
        )}
      </div>
      <SmsSettingsForm
        defaults={{
          senderId: settings.sms_sender_id ?? "",
          arrival: settings.sms_arrival,
          leaving: settings.sms_leaving,
          payment: settings.sms_payment,
          feeReminders: settings.sms_fee_reminders,
        }}
      />
      <section className="max-w-2xl">
        <h3 className="font-medium text-ink">{t("Recent texts")}</h3>
        {log.length === 0 ? (
          <p className="mt-2 text-sm text-slate">{t("No texts yet.")}</p>
        ) : (
          <ul className="mt-2">
            {log.map((message) => {
              const payload =
                message.payload && typeof message.payload === "object" && !Array.isArray(message.payload)
                  ? message.payload
                  : {};
              const student = typeof payload.student === "string" ? payload.student : "";
              return (
                <li key={message.id} className="flex flex-col gap-0.5 border-b border-line py-3 text-sm">
                  <span className="flex flex-wrap justify-between gap-x-3">
                    <span className="text-ink">
                      {SMS_KIND_LABEL[message.kind] ?? message.kind}
                      {student ? ` · ${student}` : ""}
                    </span>
                    <span className={message.status === "failed" ? "text-destructive" : "text-slate"}>
                      {SMS_STATUS_LABEL[message.status] ?? message.status}
                    </span>
                  </span>
                  <span className="text-slate">
                    {`${formatDate(colomboDate(message.created_at))}, ${formatTime(message.created_at)}`}
                    {message.recipient ? ` · +${message.recipient}` : ""}
                  </span>
                  {message.error && message.status !== "sent" ? (
                    <span className="text-slate">{SMS_ERROR_LABEL[message.error] ?? message.error}</span>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}

async function DueDays({ instituteId }: { instituteId: string }) {
  const dueDays = await loadDueDays(instituteId);
  if (dueDays.status !== "ready") {
    return (
      <div className="max-w-md">
        <h2 className="text-lg">{t("Fee due dates")}</h2>
        <p className="mt-2 text-slate">
          {dueDays.status === "missing"
            ? t(
                "Due dates are not set up yet. Run the due dates SQL in Supabase, then refresh.",
              )
            : t("Due dates could not be loaded.")}
        </p>
      </div>
    );
  }
  return <DueDaysForm days={dueDays.days} />;
}

function ClassSummary({
  institute,
}: {
  institute: {
    name: string;
    phone: string | null;
    address: string | null;
  };
}) {
  return (
    <dl className="flex max-w-md flex-col gap-3 text-sm">
      <div>
        <dt className="text-slate">{t("Class name")}</dt>
        <dd>{institute.name}</dd>
      </div>
      <div>
        <dt className="text-slate">{t("Phone")}</dt>
        <dd>{institute.phone ?? t("Not set")}</dd>
      </div>
      <div>
        <dt className="text-slate">{t("Address")}</dt>
        <dd>{institute.address ?? t("Not set")}</dd>
      </div>
      <p className="text-slate">{t("Only the class owner can change these details.")}</p>
    </dl>
  );
}
