-- TuitionDesk — one attendance desk for the whole institute. Several classes
-- run at the same time, so staff no longer pick a class before scanning:
-- every card goes to one screen, and the database places the student in the
-- right class and opens that class's day on its own.
--
-- Placing a scan, among the student's current classes that this person runs:
-- 1. Staff chose the class (a hand mark, or answering "Which class?").
-- 2. Exactly one of them has attendance open today: that one.
-- 3. Of those (or, when none is open, of all of them), the ones timetabled
--    for today. One: that one. Several: the earliest still going (a class
--    counts as going until an hour after it starts), else the latest to
--    start. Two starting at the same time: ask.
-- 4. None timetabled today: one with no class time set, if there is exactly
--    one.
-- 5. Still more than one: if the student is already marked in one of them
--    that day, it is a second scan of that one.
-- 6. Otherwise ask staff which class, so a visit on a day without class
--    never opens a day nobody taught.
--
-- Run this in the Supabase SQL editor after 035_optional_start_date.sql. Safe to re-run.

-- "Saturday 8.00am" (lib/schedule.ts) to its day, and to minutes after midnight.
create or replace function public.schedule_day(p_text text)
returns text
language sql
immutable
as $$
  select (regexp_match(
    coalesce(p_text, ''),
    '^(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday) (\d{1,2})\.(\d{2})(am|pm)$'
  ))[1];
$$;

create or replace function public.schedule_start_minutes(p_text text)
returns integer
language sql
immutable
as $$
  select ((m[2]::int % 12) + case when m[4] = 'pm' then 12 else 0 end) * 60 + m[3]::int
  from (
    select regexp_match(
      coalesce(p_text, ''),
      '^(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday) (\d{1,2})\.(\d{2})(am|pm)$'
    ) as m
  ) parsed
  where m is not null;
$$;

-- One arrival: a scanned card (p_token), or a name ticked by hand
-- (p_student_id, source 'manual'). Returns, for the desk:
-- {status: marked | already | choose | unknown_card | not_enrolled | archived | closed,
--  student_id, full_name, student_code,
--  session_id, course_id, course_name   (marked, already, closed),
--  options: [{id, name, schedule}]      (choose)}
create or replace function public.desk_scan(
  p_token text,
  p_student_id uuid,
  p_source text,
  p_scanned_at timestamptz,
  p_course_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  institute uuid := public.current_institute_id();
  scan_time timestamptz := least(coalesce(p_scanned_at, now()), now() + interval '5 minutes');
  local_time timestamp := scan_time at time zone 'Asia/Colombo';
  scan_day date := local_time::date;
  weekday text := (array['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'])
    [extract(dow from local_time)::int + 1];
  now_minutes integer := extract(hour from local_time)::int * 60 + extract(minute from local_time)::int;
  student record;
  pool uuid[];
  running uuid[];
  narrowed uuid[];
  todays uuid[];
  unscheduled uuid[];
  choices uuid[];
  picked uuid;
  picked_start integer;
  sess public.class_sessions%rowtype;
  picked_name text;
  marked_id uuid;
  who jsonb;
begin
  if institute is null then
    raise exception 'not allowed';
  end if;
  if p_source not in ('scanner', 'camera', 'manual') then
    raise exception 'bad source';
  end if;
  if (p_token is null) = (p_student_id is null) then
    raise exception 'bad student';
  end if;
  if p_student_id is not null and p_source <> 'manual' then
    raise exception 'bad source';
  end if;
  if scan_day < (now() at time zone 'Asia/Colombo')::date - 7 then
    raise exception 'bad date';
  end if;

  if p_token is not null then
    select id, full_name, student_code, status into student
    from public.students
    where qr_token = lower(btrim(p_token)) and institute_id = institute;
  else
    select id, full_name, student_code, status into student
    from public.students
    where id = p_student_id and institute_id = institute;
  end if;
  if student.id is null then
    return jsonb_build_object('status', 'unknown_card');
  end if;
  who := jsonb_build_object(
    'student_id', student.id, 'full_name', student.full_name, 'student_code', student.student_code
  );
  if student.status <> 'active' then
    return who || jsonb_build_object('status', 'archived');
  end if;

  -- The student's current classes that this person runs.
  select array_agg(course.id) into pool
  from public.enrollments enrollment
  join public.courses course on course.id = enrollment.course_id
  where enrollment.student_id = student.id
    and enrollment.end_date is null
    and course.institute_id = institute
    and course.archived_at is null
    and public.can_run_course(course.id);
  if pool is null then
    return who || jsonb_build_object('status', 'not_enrolled');
  end if;

  if p_course_id is not null then
    if not (p_course_id = any (pool)) then
      return who || jsonb_build_object('status', 'not_enrolled');
    end if;
    picked := p_course_id;
  else
    select array_agg(course_id) into running
    from public.class_sessions
    where course_id = any (pool) and held_on = scan_day and closed_at is null;

    if cardinality(running) = 1 then
      picked := running[1];
    else
      narrowed := coalesce(running, pool);
      choices := narrowed;

      select array_agg(id) into todays
      from public.courses
      where id = any (narrowed) and public.schedule_day(schedule_text) = weekday;

      if cardinality(todays) = 1 then
        picked := todays[1];
      elsif cardinality(todays) > 1 then
        select id, public.schedule_start_minutes(schedule_text) into picked, picked_start
        from public.courses
        where id = any (todays)
        order by
          (public.schedule_start_minutes(schedule_text) + 60 < now_minutes),
          case when public.schedule_start_minutes(schedule_text) + 60 >= now_minutes
            then public.schedule_start_minutes(schedule_text) end,
          public.schedule_start_minutes(schedule_text) desc
        limit 1;
        -- Two classes starting at the same time: ask which.
        select array_agg(id) into choices
        from public.courses
        where id = any (todays) and public.schedule_start_minutes(schedule_text) = picked_start;
        if cardinality(choices) > 1 then
          picked := null;
        end if;
      else
        select array_agg(id) into unscheduled
        from public.courses
        where id = any (narrowed) and public.schedule_day(schedule_text) is null;
        if cardinality(unscheduled) = 1 then
          picked := unscheduled[1];
        end if;
      end if;
    end if;

    -- Already marked in one of the classes it could be: a second scan.
    if picked is null then
      select mark.course_id into picked
      from public.attendance mark
      join public.class_sessions sess_day on sess_day.id = mark.session_id
      where sess_day.held_on = scan_day
        and mark.student_id = student.id
        and mark.voided_at is null
        and mark.course_id = any (choices)
      order by mark.scanned_at desc
      limit 1;
    end if;

    if picked is null then
      return who || jsonb_build_object(
        'status', 'choose',
        'options', (
          select coalesce(jsonb_agg(
            jsonb_build_object('id', id, 'name', name, 'schedule', schedule_text) order by name
          ), '[]'::jsonb)
          from public.courses
          where id = any (choices)
        )
      );
    end if;
  end if;

  -- Open the class's day if nobody has yet.
  insert into public.class_sessions (institute_id, course_id, held_on, opened_by)
  values (institute, picked, scan_day, auth.uid())
  on conflict (course_id, held_on) do nothing;

  select * into sess
  from public.class_sessions
  where course_id = picked and held_on = scan_day;
  select name into picked_name from public.courses where id = picked;
  who := who || jsonb_build_object('session_id', sess.id, 'course_id', picked, 'course_name', picked_name);

  if sess.closed_at is not null then
    return who || jsonb_build_object('status', 'closed');
  end if;

  insert into public.attendance (
    institute_id, session_id, course_id, student_id, scanned_at, source, recorded_by
  )
  values (
    institute, sess.id, picked, student.id,
    case when p_source = 'manual' then now() else scan_time end,
    p_source, auth.uid()
  )
  on conflict (session_id, student_id)
  do update set
    scanned_at = excluded.scanned_at,
    source = excluded.source,
    recorded_by = excluded.recorded_by,
    voided_at = null,
    voided_by = null,
    updated_at = now()
  where attendance.voided_at is not null
  returning id into marked_id;

  return who || jsonb_build_object('status', case when marked_id is null then 'already' else 'marked' end);
end;
$$;

-- One card scanned in Leaving mode: the student goes home from every class
-- they are marked here for that day.
-- {status: left | already_left | not_here | unknown_card,
--  student_id, full_name, student_code, session_ids}
create or replace function public.desk_leave(
  p_token text,
  p_source text,
  p_left_at timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  institute uuid := public.current_institute_id();
  left_time timestamptz := least(coalesce(p_left_at, now()), now() + interval '5 minutes');
  scan_day date := (left_time at time zone 'Asia/Colombo')::date;
  student record;
  left_sessions jsonb;
begin
  if institute is null then
    raise exception 'not allowed';
  end if;
  if p_source not in ('scanner', 'camera') then
    raise exception 'bad source';
  end if;

  select id, full_name, student_code into student
  from public.students
  where qr_token = lower(btrim(p_token)) and institute_id = institute;
  if student.id is null then
    return jsonb_build_object('status', 'unknown_card');
  end if;

  with gone as (
    update public.attendance mark
    set left_at = left_time,
        left_recorded_by = auth.uid(),
        updated_at = now()
    from public.class_sessions sess
    where sess.id = mark.session_id
      and sess.held_on = scan_day
      and mark.student_id = student.id
      and mark.voided_at is null
      and mark.left_at is null
      and public.can_run_course(mark.course_id)
    returning mark.session_id
  )
  select jsonb_agg(session_id) into left_sessions from gone;

  return jsonb_build_object(
    'status',
    case
      when left_sessions is not null then 'left'
      when exists (
        select 1
        from public.attendance mark
        join public.class_sessions sess on sess.id = mark.session_id
        where sess.held_on = scan_day
          and mark.student_id = student.id
          and mark.voided_at is null
          and public.can_run_course(mark.course_id)
      ) then 'already_left'
      else 'not_here'
    end,
    'student_id', student.id, 'full_name', student.full_name, 'student_code', student.student_code,
    'session_ids', coalesce(left_sessions, '[]'::jsonb)
  );
end;
$$;

revoke all on function public.desk_scan(text, uuid, text, timestamptz, uuid) from public, anon;
revoke all on function public.desk_leave(text, text, timestamptz) from public, anon;
grant execute on function public.desk_scan(text, uuid, text, timestamptz, uuid) to authenticated;
grant execute on function public.desk_leave(text, text, timestamptz) to authenticated;

-- The desk looks up today's classes for the institute.
create index if not exists class_sessions_day
  on public.class_sessions (held_on, course_id);
