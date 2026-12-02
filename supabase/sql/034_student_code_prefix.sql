-- TuitionDesk — each institute picks the letters its student codes start
-- with, so Eunnis students read EUN00001, EUN00002, ... instead of TD-00001.
-- * Institutes keep TD- until their prefix is changed.
-- * The number stays the student's own: changing the prefix turns TD-00042
--   into EUN00042, and new students carry on from the same running count.
-- * Printed cards keep working, since the QR holds only the card token, but
--   the code printed on them is the old one until they are printed again.
-- * Codes still cannot be edited by hand. Only apply_student_code_prefix()
--   rewrites them, and only to swap the prefix.
-- Run this in the Supabase SQL editor after 033_sms.sql. Safe to re-run.

alter table public.institutes
  add column if not exists student_code_prefix text not null default 'TD-';

do $$
begin
  alter table public.institutes drop constraint if exists institutes_student_code_prefix_check;
  alter table public.institutes add constraint institutes_student_code_prefix_check
    check (student_code_prefix ~ '^[A-Z][A-Z0-9]{0,5}-?$');
end;
$$;

create or replace function public.format_student_code(p_prefix text, p_number bigint)
returns text
language sql
immutable
as $$
  select p_prefix || lpad(p_number::text, 5, '0');
$$;

-- As in 018, with the institute's own prefix.
create or replace function public.assign_student_identity()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.student_code is null then
    new.student_code := public.format_student_code(
      (select i.student_code_prefix from public.institutes i where i.id = new.institute_id),
      public.next_institute_counter(new.institute_id, 'student_code')
    );
  end if;
  if new.qr_token is null then
    new.qr_token := public.new_qr_token();
    new.qr_issued_at := now();
  end if;
  return new;
end;
$$;

revoke all on function public.assign_student_identity() from public, anon, authenticated;

-- As in 018, except while apply_student_code_prefix() is running, which may
-- change the prefix but never the number.
create or replace function public.keep_student_code()
returns trigger
language plpgsql
as $$
begin
  if old.student_code is not null and new.student_code is distinct from old.student_code then
    if current_setting('tuitiondesk.recoding_students', true) is distinct from 'on'
      or substring(old.student_code from '(\d+)$')::bigint
         is distinct from substring(new.student_code from '(\d+)$')::bigint then
      raise exception 'student code cannot change';
    end if;
  end if;
  if old.qr_token is not null and new.qr_token is null then
    raise exception 'qr token required';
  end if;
  return new;
end;
$$;

-- Rewrites every code in the institute to its current prefix, keeping each
-- number. Returns how many codes changed. Run from the SQL editor only.
create or replace function public.apply_student_code_prefix(p_institute_id uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  prefix text;
  changed integer;
begin
  select i.student_code_prefix into prefix
  from public.institutes i
  where i.id = p_institute_id;

  if prefix is null then
    raise exception 'institute not found';
  end if;

  perform set_config('tuitiondesk.recoding_students', 'on', true);

  update public.students s
  set student_code = public.format_student_code(
    prefix,
    substring(s.student_code from '(\d+)$')::bigint
  )
  where s.institute_id = p_institute_id
    and s.student_code is distinct from public.format_student_code(
      prefix,
      substring(s.student_code from '(\d+)$')::bigint
    );
  get diagnostics changed = row_count;

  perform set_config('tuitiondesk.recoding_students', 'off', true);
  return changed;
end;
$$;

revoke all on function public.apply_student_code_prefix(uuid) from public, anon, authenticated;
