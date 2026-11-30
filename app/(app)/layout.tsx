import { Suspense } from "react";
import { redirect } from "next/navigation";
import { AppShell, type ShellNavItem } from "@/components/app/app-shell";
import { logoUrl as instituteLogoUrl } from "@/lib/media";
import { can } from "@/lib/permissions";
import { getParent, getSessionUserId, getStaff } from "@/lib/supabase/session";
import { t } from "@/lib/t";
import { ListSkeleton, ShellSkeleton } from "@/components/ui/skeleton";

export default function AppLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <Suspense fallback={<ShellSkeleton><ListSkeleton /></ShellSkeleton>}>
      <StaffFrame>{children}</StaffFrame>
    </Suspense>
  );
}

async function StaffFrame({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const staff = await getStaff();
  if (!staff) {
    const parent = await getParent();
    if (parent) {
      redirect("/family");
    }
    // Signed in but in no class: sign-in would send them straight back.
    redirect((await getSessionUserId()) ? "/no-access" : "/sign-in");
  }

  const logoUrl = instituteLogoUrl(staff.institute);
  const canViewFees = can(staff, "fees.view");
  const payments: ShellNavItem[] = canViewFees
    ? [{ href: "/payments", label: t("Payments"), icon: "payments" }]
    : [];

  return (
    <AppShell
      instituteName={staff.institute.name}
      logoUrl={logoUrl}
      sideItems={[
        { href: "/dashboard", label: t("Overview"), exact: true },
        { href: "/students", label: t("Students") },
        { href: "/attendance", label: t("Attendance") },
        { href: "/courses", label: t("Courses") },
        ...payments.map(({ href, label }) => ({ href, label })),
        ...(can(staff, "staff.manage") ? [{ href: "/staff", label: t("Staff") }] : []),
      ]}
      bottomItems={[
        { href: "/students", label: t("Students"), icon: "students" },
        { href: "/attendance", label: t("Attendance"), icon: "attendance" },
        { href: "/courses", label: t("Courses"), icon: "courses" },
        ...payments,
      ]}
      settings={{ href: "/settings", label: t("Settings"), mobileLabel: t("More") }}
      homeHref="/dashboard"
    >
      {children}
    </AppShell>
  );
}
