-- TuitionDesk — the Overview page's figures in one call.
-- The page used to read every active student, enrolment and payment row and
-- add them up in the app, over three rounds of requests. This returns only
-- the totals, from one round trip.
-- * Runs as the caller (security invoker), so row security still applies: a
--   teacher counts only the sessions of the classes they teach.
-- * Fee figures come from course_fees() and overdue_tuition_minor(), which
--   check fees.view themselves. p_include_fees only skips the work for people
--   who would get nothing back; the fee figures are null when it is false.
-- * Same rules as the old app code: last month's fees are expected for
--   enrolments that started before this month, less what was paid for that
--   month; enrolments on archived courses expect nothing.
-- Run this in the Supabase SQL editor after 031_performance.sql. Safe to re-run.

create or replace function public.dashboard_summary(
  p_today date,
  p_include_fees boolean
)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  with
  institute as (
    select (select public.current_institute_id()) as id
  ),
  months as (
    select
      date_trunc('month', p_today)::date as this_month,
      (date_trunc('month', p_today) - interval '1 month')::date as last_month
  ),
  active_students as (
    select s.id
    from public.students s
    join institute i on s.institute_id = i.id
    where s.status = 'active'
  ),
  live_courses as (
    select c.id
    from public.courses c
    join institute i on c.institute_id = i.id
    where c.archived_at is null
  ),
  open_enrollments as (
    select e.student_id, e.course_id, e.start_date
    from public.enrollments e
    join institute i on e.institute_id = i.id
    where e.end_date is null
  ),
  fees as (
    select f.course_id, f.monthly_fee_minor
    from public.course_fees(
      case
        when p_include_fees then array(select id from live_courses)
        else '{}'::uuid[]
      end
    ) f
  ),
  last_month_paid as (
    select p.student_id, p.course_id, sum(p.amount_minor) as amount
    from public.tuition_payments p
    join institute i on p.institute_id = i.id
    cross join months m
    where p_include_fees
      and p.voided_at is null
      and p.period_month = m.last_month
    group by p.student_id, p.course_id
  ),
  today_sessions as (
    select cs.id
    from public.class_sessions cs
    join institute i on cs.institute_id = i.id
    where cs.held_on = p_today
  )
  select jsonb_build_object(
    'students', (select count(*) from active_students),
    'courses', (select count(*) from live_courses),
    'without_course', (
      select count(*)
      from active_students s
      where not exists (
        select 1 from open_enrollments e where e.student_id = s.id
      )
    ),
    'expected_fees_minor', case when p_include_fees then (
      select coalesce(sum(greatest(coalesce(f.monthly_fee_minor, 0) - coalesce(paid.amount, 0), 0)), 0)
      from open_enrollments e
      join active_students s on s.id = e.student_id
      cross join months m
      left join fees f on f.course_id = e.course_id
      left join last_month_paid paid
        on paid.student_id = e.student_id
        and paid.course_id = e.course_id
      where e.start_date < m.this_month
    ) end,
    'overdue_minor', case when p_include_fees
      then public.overdue_tuition_minor(p_today)
    end,
    'collected_this_month_minor', case when p_include_fees then (
      select coalesce(sum(p.amount_minor), 0)
      from public.tuition_payments p
      join institute i on p.institute_id = i.id
      cross join months m
      where p.voided_at is null
        and p.paid_on >= m.this_month
    ) end,
    'today_sessions', (select count(*) from today_sessions),
    'today_present', (
      select count(distinct a.student_id)
      from public.attendance a
      where a.session_id in (select id from today_sessions)
        and a.voided_at is null
    )
  );
$$;

revoke all on function public.dashboard_summary(date, boolean) from public, anon;
grant execute on function public.dashboard_summary(date, boolean) to authenticated;
