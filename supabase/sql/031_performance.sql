-- TuitionDesk — faster row security and indexes for the common lookups.
--
-- 1. Row security: policies call current_institute_id(), current_role(),
--    auth.uid() and has_permission('…') directly, so Postgres may run each
--    one (itself a query on profiles and memberships) once per row it checks.
--    Wrapped as (select …) the planner runs them once per query instead.
--    The same rows are visible either way; only the evaluation changes.
--    The block below rewrites every live policy in place with ALTER POLICY,
--    so the latest definition of each one is kept, whichever file set it.
--    Calls that take a row value, like teacher_teaches_course(course_id),
--    differ per row and are left alone.
--
--    New policies should use the wrapped form from the start, e.g.
--      using (institute_id = (select public.current_institute_id()))
--    Re-running an older file recreates its policies unwrapped; run this file
--    again afterwards.
--
-- 2. Indexes matching the filters the app uses on every page.
--
-- Run this in the Supabase SQL editor after 030_student_start_date.sql.
-- Safe to re-run. If any policy fails to rewrite, nothing is changed.

create or replace function pg_temp.wrap_rls(expr text)
returns text
language sql
immutable
as $$
  -- pg_get_expr writes calls as public.fn() / public."current_role"() when
  -- the search path is empty, and already-wrapped calls as
  -- "( SELECT public.fn() AS fn)"; the lookbehind skips those.
  select regexp_replace(
    regexp_replace(
      regexp_replace(
        regexp_replace(
          expr,
          '(?<!SELECT )public\.current_institute_id\(\)',
          '(SELECT public.current_institute_id())',
          'g'
        ),
        '(?<!SELECT )public\."?current_role"?\(\)',
        '(SELECT public."current_role"())',
        'g'
      ),
      '(?<!SELECT )auth\.uid\(\)',
      '(SELECT auth.uid())',
      'g'
    ),
    '(?<!SELECT )public\.has_permission\((''[^'']*''::text)\)',
    '(SELECT public.has_permission(\1))',
    'g'
  );
$$;

do $$
declare
  old_path text := current_setting('search_path');
  p record;
  new_qual text;
  new_check text;
  statement text;
  changed int := 0;
begin
  -- An empty search path makes pg_policies print every name schema-qualified,
  -- which the patterns above rely on.
  perform set_config('search_path', 'pg_catalog', true);

  for p in
    select schemaname, tablename, policyname, qual, with_check
    from pg_policies
    where schemaname in ('public', 'storage')
  loop
    new_qual := pg_temp.wrap_rls(p.qual);
    new_check := pg_temp.wrap_rls(p.with_check);
    if new_qual is not distinct from p.qual
      and new_check is not distinct from p.with_check then
      continue;
    end if;

    statement := format('alter policy %I on %I.%I', p.policyname, p.schemaname, p.tablename);
    if new_qual is not null then
      statement := statement || format(' using (%s)', new_qual);
    end if;
    if new_check is not null then
      statement := statement || format(' with check (%s)', new_check);
    end if;

    begin
      execute statement;
      changed := changed + 1;
    exception when insufficient_privilege then
      raise notice 'Skipped %.% policy % (not the table owner)',
        p.schemaname, p.tablename, p.policyname;
    end;
  end loop;

  perform set_config('search_path', old_path, true);
  raise notice 'Rewrote % policies', changed;
end;
$$;

-- Indexes. Existing unique constraints already cover
-- enrollments (course_id, student_id) for open enrolments,
-- attendance (session_id, student_id), class_sessions (course_id, held_on)
-- and guardian_links (guardian_profile_id, student_id).

-- Session lookup: a user's memberships by profile.
create index if not exists memberships_profile
  on public.memberships (profile_id);

-- Student lists: institute + status, sorted by name.
create index if not exists students_institute_status_name
  on public.students (institute_id, status, full_name);

-- Course lists and pickers: current courses, sorted by name.
create index if not exists courses_institute_current_name
  on public.courses (institute_id, name)
  where archived_at is null;

-- A teacher's own courses (row security and the attendance screen).
create index if not exists courses_teacher
  on public.courses (teacher_profile_id)
  where teacher_profile_id is not null;

-- Open enrolments by institute and by student; full history by student.
create index if not exists enrollments_institute_open
  on public.enrollments (institute_id, student_id)
  where end_date is null;
create index if not exists enrollments_student
  on public.enrollments (student_id, start_date);

-- Payments: the payments page and dashboard (by institute, newest first),
-- last month's arrears (by period), and per-student history.
create index if not exists tuition_payments_institute_paid
  on public.tuition_payments (institute_id, paid_on desc)
  where voided_at is null;
create index if not exists tuition_payments_institute_period
  on public.tuition_payments (institute_id, period_month)
  where voided_at is null;
create index if not exists tuition_payments_student
  on public.tuition_payments (student_id, course_id, period_month)
  where voided_at is null;

-- Course files, newest first.
create index if not exists course_files_course
  on public.course_files (course_id, created_at desc);

-- Fresh planner statistics for the new indexes.
analyze public.memberships, public.students, public.courses,
  public.enrollments, public.tuition_payments, public.course_files;

-- Check: policies that still call a helper per row. Expect no rows.
-- (Schema-qualified printing again, so the patterns can match.)
set search_path = pg_catalog;
select schemaname, tablename, policyname
from pg_policies
where schemaname in ('public', 'storage')
  and (
    pg_temp.wrap_rls(qual) is distinct from qual
    or pg_temp.wrap_rls(with_check) is distinct from with_check
  );
reset search_path;
