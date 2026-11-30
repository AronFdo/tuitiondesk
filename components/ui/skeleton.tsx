import { t } from "@/lib/t";

// Placeholders shaped like the page that is loading, so content lands where
// the eye already is instead of replacing a line of "Loading…" text. Screen
// readers hear "Loading…" once; the shapes themselves are hidden from them.
// The pulse is skipped for people who ask for reduced motion.

function Bar({ className = "" }: { className?: string }) {
  return <span className={`block rounded-md bg-line/70 motion-safe:animate-pulse ${className}`} />;
}

function Loading({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return (
    <div role="status" className={className}>
      <span className="sr-only">{t("Loading…")}</span>
      <div aria-hidden="true">{children}</div>
    </div>
  );
}

function Rows({ count, avatar }: { count: number; avatar: boolean }) {
  return (
    <ul>
      {Array.from({ length: count }, (_, index) => (
        <li key={index} className="flex min-h-14 items-center gap-3 border-b border-line py-3">
          {avatar ? <Bar className="size-10 shrink-0 rounded-full" /> : null}
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            {/* Varied widths read as text rather than a grid of boxes. */}
            <Bar className={`h-4 ${["w-40", "w-56", "w-32", "w-48"][index % 4]} max-w-full`} />
            <Bar className={`h-3 ${["w-24", "w-32", "w-20", "w-28"][index % 4]}`} />
          </div>
        </li>
      ))}
    </ul>
  );
}

// A heading, an action row and a list: students, courses, staff, payments,
// attendance.
export function ListSkeleton({
  rows = 8,
  avatar = true,
}: {
  rows?: number;
  avatar?: boolean;
}) {
  return (
    <Loading>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-col gap-2">
          <Bar className="h-7 w-36" />
          <Bar className="h-4 w-48" />
        </div>
        <Bar className="h-11 w-32 rounded-lg" />
      </div>
      <Bar className="mt-6 h-11 w-full rounded-lg" />
      <div className="mt-2">
        <Rows count={rows} avatar={avatar} />
      </div>
    </Loading>
  );
}

// Just the rows, for a tab or section loading inside a page that is already up.
export function RowsSkeleton({ rows = 4, avatar = false }: { rows?: number; avatar?: boolean }) {
  return (
    <Loading>
      <Rows count={rows} avatar={avatar} />
    </Loading>
  );
}

// The Overview: greeting, four figures, a short summary list.
export function DashboardSkeleton() {
  return (
    <Loading className="flex flex-col gap-8">
      <Bar className="h-9 w-64 max-w-full" />
      <div className="grid grid-cols-2 gap-x-8 gap-y-6 sm:grid-cols-4">
        {Array.from({ length: 4 }, (_, index) => (
          <div key={index} className="flex flex-col gap-2">
            <Bar className="h-8 w-20" />
            <Bar className="h-3 w-24" />
          </div>
        ))}
      </div>
      <div>
        <Bar className="h-5 w-32" />
        <div className="mt-2">
          <Rows count={3} avatar={false} />
        </div>
      </div>
    </Loading>
  );
}

// One student, course, staff member or class: a header, tabs and rows.
export function DetailSkeleton({ avatar = true }: { avatar?: boolean }) {
  return (
    <Loading>
      <div className="flex items-center gap-4">
        {avatar ? <Bar className="size-16 shrink-0 rounded-full" /> : null}
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <Bar className="h-7 w-56 max-w-full" />
          <Bar className="h-4 w-32" />
        </div>
      </div>
      <div className="mt-6 flex gap-2">
        <Bar className="h-9 w-24 rounded-lg" />
        <Bar className="h-9 w-24 rounded-lg" />
        <Bar className="h-9 w-24 rounded-lg" />
      </div>
      <div className="mt-4">
        <Rows count={5} avatar={false} />
      </div>
    </Loading>
  );
}

// A form: heading and labelled fields.
export function FormSkeleton({ fields = 5 }: { fields?: number }) {
  return (
    <Loading className="max-w-xl">
      <Bar className="h-7 w-44" />
      <div className="mt-6 flex flex-col gap-5">
        {Array.from({ length: fields }, (_, index) => (
          <div key={index} className="flex flex-col gap-2">
            <Bar className="h-4 w-28" />
            <Bar className="h-11 w-full rounded-lg" />
          </div>
        ))}
      </div>
    </Loading>
  );
}

// The staff frame before the session is known: the same green side bar,
// header and tab bar as components/app/app-shell.tsx, so nothing jumps when
// the real frame arrives.
export function ShellSkeleton({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-full md:grid md:grid-cols-[240px_1fr]">
      <aside aria-hidden="true" className="hidden min-h-screen flex-col gap-1 bg-forest px-3 md:flex">
        <div className="flex items-center gap-3 px-1 py-5">
          <span className="size-8 rounded-md bg-white/15" />
          <span className="h-4 w-28 rounded-md bg-white/15" />
        </div>
        {Array.from({ length: 5 }, (_, index) => (
          <span key={index} className="mx-3 my-3.5 h-4 w-24 rounded-md bg-white/10" />
        ))}
      </aside>
      <div>
        <header aria-hidden="true" className="flex h-14 items-center gap-3 bg-forest px-4 md:hidden">
          <span className="size-8 rounded-md bg-white/15" />
          <span className="h-4 w-28 rounded-md bg-white/15" />
        </header>
        <div className="mx-auto w-full max-w-[1120px] px-4 py-6 pb-24 md:px-8 md:pb-8">
          {children}
        </div>
        <div aria-hidden="true" className="chrome-bar fixed inset-x-0 bottom-0 h-16 border-t border-line md:hidden" />
      </div>
    </div>
  );
}
