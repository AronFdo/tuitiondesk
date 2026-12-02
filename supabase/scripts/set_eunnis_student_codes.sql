-- Eunnis Center student codes become EUN00001, EUN00002, ...
-- Paste the whole file into the Supabase SQL editor and run it, after
-- supabase/sql/034_student_code_prefix.sql.
-- Every existing student keeps their number (TD-00042 becomes EUN00042), and
-- students added from now on carry on from the same count.
-- Success prints: NOTICE: Eunnis Center (...) codes start with EUN, N changed
-- Anything else is an error and nothing was saved. Safe to re-run.
do $$
declare
  institute_name text := 'Eunnis Center';
  new_prefix     text := 'EUN';

  target_institute uuid;
  institute_count  int;
  changed          int;
begin
  select count(*), min(i.id::text)::uuid
  into institute_count, target_institute
  from public.institutes i
  where i.name = institute_name;

  if institute_count <> 1 then
    raise exception 'expected one institute named %, found %', institute_name, institute_count;
  end if;

  update public.institutes
  set student_code_prefix = new_prefix
  where id = target_institute;

  changed := public.apply_student_code_prefix(target_institute);

  raise notice '% (%) codes start with %, % changed', institute_name, target_institute, new_prefix, changed;
end;
$$;
