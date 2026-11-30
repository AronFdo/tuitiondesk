-- TuitionDesk — text messages to parents through Text.lk.
-- * Four kinds, each switched on per institute in Settings (all off to start):
--   arrival (a card scanned into class), leaving (scanned out in Leaving
--   mode), payment (a tuition payment and its receipt) and fee reminders
--   (3 days before a month's fee is due, and once more 3 days after if it
--   is still unpaid).
-- * Messages go to the student's guardian phone.
-- * Every message is a row in sms_messages, written in the same transaction
--   as the attendance mark or payment that caused it, so none is lost when
--   the app is busy or offline. The app sends queued rows right after the
--   scan or payment, and a daily job sends anything left over.
-- * dedupe_key makes each message send at most once: undoing and redoing a
--   scan, or the daily job running twice, never texts a parent again.
-- * Back-dated attendance (a past day, or scans queued offline for hours)
--   never texts anyone.
-- Run this in the Supabase SQL editor after 032_dashboard_summary.sql. Safe to re-run.

-- Settings ---------------------------------------------------------------

alter table public.institutes
  add column if not exists sms_sender_id text,
  add column if not exists sms_arrival boolean not null default false,
  add column if not exists sms_leaving boolean not null default false,
  add column if not exists sms_payment boolean not null default false,
  add column if not exists sms_fee_reminders boolean not null default false;

do $$
begin
  alter table public.institutes drop constraint if exists institutes_sms_sender_id_check;
  -- Text.lk sender IDs: up to 11 letters, digits or spaces.
  alter table public.institutes add constraint institutes_sms_sender_id_check
    check (sms_sender_id is null or sms_sender_id ~ '^[A-Za-z0-9 ]{1,11}$');
end $$;

-- Leaving ----------------------------------------------------------------

alter table public.attendance
  add column if not exists left_at timestamptz,
  add column if not exists left_recorded_by uuid references public.profiles (id) on delete set null;

-- The queue --------------------------------------------------------------

create table if not exists public.sms_messages (
  id uuid primary key default gen_random_uuid(),
  institute_id uuid not null references public.institutes (id) on delete restrict,
  student_id uuid references public.students (id) on delete set null,
  kind text not null check (kind in ('arrival', 'leaving', 'payment', 'fee_due', 'fee_overdue')),
  dedupe_key text not null unique,
  -- 94XXXXXXXXX, as Text.lk wants it. null when the student has no usable
  -- guardian phone (the row is then skipped, so the log shows why).
  recipient text,
  -- What the message is about; the app writes the wording when it sends.
  payload jsonb not null default '{}'::jsonb,
  -- The text actually sent.
  body text,
  status text not null default 'queued'
    check (status in ('queued', 'sending', 'sent', 'failed', 'skipped')),
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  provider_uid text,
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  sent_at timestamptz
);

create index if not exists sms_messages_pending
  on public.sms_messages (next_attempt_at)
  where status in ('queued', 'sending');
create index if not exists sms_messages_institute
  on public.sms_messages (institute_id, created_at desc);

alter table public.sms_messages enable row level security;

-- Staff who manage the institute can read its log. Nobody writes through the
-- API: rows come from the functions below and the server's service role.
revoke all on public.sms_messages from anon, authenticated;
grant select on public.sms_messages to authenticated;
grant all on public.sms_messages to service_role;

drop policy if exists sms_messages_select on public.sms_messages;
create policy sms_messages_select on public.sms_messages
for select to authenticated
using (
  institute_id = (select public.current_institute_id())
  and (select public.has_permission('institute.manage'))
);

-- Queue one message, if the institute has that kind switched on. Adds the
-- institute's and student's names to the payload.
create or replace function public.enqueue_sms(
  p_institute_id uuid,
  p_student_id uuid,
  p_kind text,
  p_dedupe_key text,
  p_payload jsonb
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  inst record;
  enabled boolean;
  student record;
  phone text;
begin
  select name, sms_arrival, sms_leaving, sms_payment, sms_fee_reminders
  into inst
  from public.institutes
  where id = p_institute_id;
  enabled := case p_kind
    when 'arrival' then inst.sms_arrival
    when 'leaving' then inst.sms_leaving
    when 'payment' then inst.sms_payment
    when 'fee_due' then inst.sms_fee_reminders
    when 'fee_overdue' then inst.sms_fee_reminders
  end;
  if not coalesce(enabled, false) then
    return;
  end if;

  select coalesce(nullif(btrim(first_name), ''), full_name) as name, guardian_phone
  into student
  from public.students
  where id = p_student_id and institute_id = p_institute_id;
  if not found then
    return;
  end if;

  -- Stored as +94XXXXXXXXX; older imports may hold 07XXXXXXXX or 94XXXXXXXXX.
  phone := regexp_replace(coalesce(student.guardian_phone, ''), '\D', '', 'g');
  if phone ~ '^0\d{9}$' then
    phone := '94' || substr(phone, 2);
  end if;
  if phone !~ '^94\d{9}$' then
    phone := null;
  end if;

  insert into public.sms_messages (
    institute_id, student_id, kind, dedupe_key, recipient, payload, status, error
  )
  values (
    p_institute_id,
    p_student_id,
    p_kind,
    p_dedupe_key,
    phone,
    coalesce(p_payload, '{}'::jsonb)
      || jsonb_build_object('institute', inst.name, 'student', student.name),
    case when phone is null then 'skipped' else 'queued' end,
    case when phone is null then 'no_parent_phone' end
  )
  on conflict (dedupe_key) do nothing;
end;
$$;

revoke all on function public.enqueue_sms(uuid, uuid, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.enqueue_sms(uuid, uuid, text, text, jsonb) to service_role;

-- Arrival and leaving ----------------------------------------------------

create or replace function public.sms_on_attendance()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  held date;
  course_name text;
begin
  select cs.held_on, c.name
  into held, course_name
  from public.class_sessions cs
  join public.courses c on c.id = cs.course_id
  where cs.id = new.session_id;
  -- Only today's classes text parents; attendance taken for an earlier day
  -- is record keeping.
  if held is distinct from (now() at time zone 'Asia/Colombo')::date then
    return new;
  end if;

  if new.voided_at is null
    and (tg_op = 'INSERT' or old.voided_at is not null)
    -- A scan that waited offline for hours is no news to the parent.
    and new.scanned_at > now() - interval '2 hours' then
    perform public.enqueue_sms(
      new.institute_id, new.student_id, 'arrival', 'arrival:' || new.id,
      jsonb_build_object('course', course_name, 'at', new.scanned_at)
    );
  end if;

  if tg_op = 'UPDATE'
    and new.voided_at is null
    and new.left_at is not null
    and old.left_at is null
    and new.left_at > now() - interval '2 hours' then
    perform public.enqueue_sms(
      new.institute_id, new.student_id, 'leaving', 'leaving:' || new.id,
      jsonb_build_object('course', course_name, 'at', new.left_at)
    );
  end if;
  return new;
end;
$$;

revoke all on function public.sms_on_attendance() from public, anon, authenticated;

drop trigger if exists attendance_sms on public.attendance;
create trigger attendance_sms
after insert or update of voided_at, left_at on public.attendance
for each row execute function public.sms_on_attendance();

-- Scanning a card in Leaving mode. The student must be marked here first.
create or replace function public.record_leaving(
  p_session_id uuid,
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
  sess public.class_sessions%rowtype;
  student record;
  marked_id uuid;
  left_time timestamptz := least(coalesce(p_left_at, now()), now() + interval '5 minutes');
begin
  if p_source not in ('scanner', 'camera') then
    raise exception 'bad source';
  end if;

  select * into sess
  from public.class_sessions
  where id = p_session_id and institute_id = institute;
  if sess.id is null or not public.can_run_course(sess.course_id) then
    raise exception 'not allowed';
  end if;
  if sess.closed_at is not null then
    return jsonb_build_object('status', 'closed');
  end if;

  select id, full_name, student_code into student
  from public.students
  where qr_token = lower(btrim(p_token)) and institute_id = institute;
  if student.id is null then
    return jsonb_build_object('status', 'unknown_card');
  end if;

  update public.attendance
  set left_at = left_time,
      left_recorded_by = auth.uid(),
      updated_at = now()
  where session_id = sess.id
    and student_id = student.id
    and voided_at is null
    and left_at is null
  returning id into marked_id;

  return jsonb_build_object(
    'status',
    case
      when marked_id is not null then 'left'
      when exists (
        select 1 from public.attendance
        where session_id = sess.id and student_id = student.id and voided_at is null
      ) then 'already_left'
      else 'not_here'
    end,
    'student_id', student.id, 'full_name', student.full_name, 'student_code', student.student_code
  );
end;
$$;

-- Marking a student as left by hand (a forgotten card), or taking it back.
create or replace function public.set_left(
  p_session_id uuid,
  p_student_id uuid,
  p_left boolean
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  institute uuid := public.current_institute_id();
  sess public.class_sessions%rowtype;
begin
  select * into sess
  from public.class_sessions
  where id = p_session_id and institute_id = institute;
  if sess.id is null or not public.can_run_course(sess.course_id) then
    raise exception 'not allowed';
  end if;

  update public.attendance
  set left_at = case when p_left then now() end,
      left_recorded_by = case when p_left then auth.uid() end,
      updated_at = now()
  where session_id = sess.id
    and student_id = p_student_id
    and voided_at is null
    and (left_at is null) = p_left;
end;
$$;

revoke all on function public.record_leaving(uuid, text, text, timestamptz) from public, anon;
revoke all on function public.set_left(uuid, uuid, boolean) from public, anon;
grant execute on function public.record_leaving(uuid, text, text, timestamptz) to authenticated;
grant execute on function public.set_left(uuid, uuid, boolean) to authenticated;

-- Payments ---------------------------------------------------------------

-- Fired by the receipt, which record_tuition_payment writes right after the
-- payment, so the message can quote the receipt number.
create or replace function public.sms_on_receipt()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  payment record;
begin
  select p.amount_minor, p.period_month, c.name as course
  into payment
  from public.tuition_payments p
  join public.courses c on c.id = p.course_id
  where p.id = new.tuition_payment_id;
  if not found then
    return new;
  end if;
  perform public.enqueue_sms(
    new.institute_id, new.student_id, 'payment', 'payment:' || new.tuition_payment_id,
    jsonb_build_object(
      'course', payment.course,
      'amount_minor', payment.amount_minor,
      'period_month', payment.period_month,
      'receipt_no', new.receipt_no
    )
  );
  return new;
end;
$$;

revoke all on function public.sms_on_receipt() from public, anon, authenticated;

drop trigger if exists receipts_sms on public.receipts;
create trigger receipts_sms
after insert on public.receipts
for each row execute function public.sms_on_receipt();

-- Fee reminders (daily job, service role only) ---------------------------

-- Every open enrolment with a monthly fee and a due day, in institutes with
-- reminders on, with the latest month paid. The app works out which months
-- are due or overdue (lib/dues.ts) and queues them with enqueue_sms_batch.
create or replace function public.fee_reminder_candidates()
returns table (
  institute_id uuid,
  student_id uuid,
  course_id uuid,
  course_name text,
  monthly_fee_minor integer,
  tuition_due_day integer,
  start_date date,
  paid_through date
)
language sql
stable
security definer
set search_path = public
as $$
  select
    e.institute_id,
    e.student_id,
    e.course_id,
    c.name,
    c.monthly_fee_minor,
    coalesce(c.tuition_due_day, i.tuition_due_day),
    e.start_date,
    (
      select max(p.period_month)
      from public.tuition_payments p
      where p.student_id = e.student_id
        and p.course_id = e.course_id
        and p.voided_at is null
    )
  from public.enrollments e
  join public.institutes i on i.id = e.institute_id and i.sms_fee_reminders
  join public.courses c on c.id = e.course_id and c.archived_at is null
  join public.students s on s.id = e.student_id and s.status = 'active'
  where e.end_date is null
    and c.monthly_fee_minor > 0
    and coalesce(c.tuition_due_day, i.tuition_due_day) is not null
  order by e.institute_id, e.student_id, e.course_id;
$$;

-- Items: [{institute_id, student_id, kind, dedupe_key, payload}, ...]
create or replace function public.enqueue_sms_batch(p_items jsonb)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  item jsonb;
  queued integer := 0;
begin
  for item in select * from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) loop
    if (item ->> 'kind') not in ('fee_due', 'fee_overdue') then
      continue;
    end if;
    perform public.enqueue_sms(
      (item ->> 'institute_id')::uuid,
      (item ->> 'student_id')::uuid,
      item ->> 'kind',
      item ->> 'dedupe_key',
      item -> 'payload'
    );
    queued := queued + 1;
  end loop;
  return queued;
end;
$$;

-- Sending (service role only) --------------------------------------------

-- Hands out up to p_limit messages to send, marking them as sending so two
-- senders never take the same one. A message stuck in sending for ten
-- minutes (the sender crashed) is handed out again.
create or replace function public.claim_sms(p_limit integer)
returns table (
  id uuid,
  institute_id uuid,
  kind text,
  recipient text,
  payload jsonb,
  attempts integer,
  created_at timestamptz,
  sender_id text
)
language sql
security definer
set search_path = public
as $$
  with claimed as (
    update public.sms_messages m
    set status = 'sending',
        attempts = m.attempts + 1,
        updated_at = now()
    where m.id in (
      select q.id
      from public.sms_messages q
      where (q.status = 'queued' and q.next_attempt_at <= now())
         or (q.status = 'sending' and q.updated_at < now() - interval '10 minutes')
      order by q.created_at
      limit greatest(p_limit, 0)
      for update skip locked
    )
    returning m.id, m.institute_id, m.kind, m.recipient, m.payload, m.attempts, m.created_at
  )
  select c.id, c.institute_id, c.kind, c.recipient, c.payload, c.attempts, c.created_at, i.sms_sender_id
  from claimed c
  join public.institutes i on i.id = c.institute_id;
$$;

revoke all on function public.fee_reminder_candidates() from public, anon, authenticated;
revoke all on function public.enqueue_sms_batch(jsonb) from public, anon, authenticated;
revoke all on function public.claim_sms(integer) from public, anon, authenticated;
grant execute on function public.fee_reminder_candidates() to service_role;
grant execute on function public.enqueue_sms_batch(jsonb) to service_role;
grant execute on function public.claim_sms(integer) to service_role;
