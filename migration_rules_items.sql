-- Run after migration_public_for_all.sql. Rules become a list of rows {t: title, d: description}.
alter table public.pacts add column rules_items jsonb;

update public.pacts
   set rules_items = jsonb_build_array(jsonb_build_object('t', 'Rules', 'd', left(btrim(rules), 300)))
 where rules is not null and btrim(rules) <> '';

create or replace function public.rules_items_ok(j jsonb) returns boolean language sql immutable set search_path = '' as $$
  select coalesce((
    select bool_and(
      jsonb_typeof(e) = 'object'
      and jsonb_typeof(e->'t') = 'string' and char_length(btrim(e->>'t')) between 1 and 60
      and jsonb_typeof(e->'d') = 'string' and char_length(e->>'d') <= 300)
    from jsonb_array_elements(j) e), true)
$$;

alter table public.pacts add constraint pacts_rules_items_chk check (
  rules_items is null or (jsonb_typeof(rules_items) = 'array' and jsonb_array_length(rules_items) <= 12 and public.rules_items_ok(rules_items)));

alter table public.pacts drop column rules;

create or replace function public.create_pact(p_name text, p_activity text, p_unit text, p_target numeric, p_ends_on date, p_is_public boolean, p_rules text)
returns public.pacts language plpgsql security definer set search_path = '' as $$
declare v_code text; v_pact public.pacts; uid uuid := (select auth.uid());
begin
  if uid is null then raise exception 'Not signed in'; end if;
  if p_ends_on is null or p_ends_on < current_date then raise exception 'The end date has to be today or later'; end if;
  if not public.is_admin() and (select count(*) from public.pact_members where user_id = uid and role = 'owner') >= 10 then
    raise exception 'You can own up to 10 pacts';
  end if;
  loop
    v_code := upper(substr(md5(random()::text || clock_timestamp()::text), 1, 6));
    exit when not exists (select 1 from public.pacts where code = v_code);
  end loop;
  insert into public.pacts (name, activity, unit, target, ends_on, is_public, code, created_by)
  values (btrim(p_name), p_activity, btrim(p_unit), p_target, p_ends_on, coalesce(p_is_public,false), v_code, uid)
  returning * into v_pact;
  insert into public.pact_members (pact_id, user_id, role) values (v_pact.id, uid, 'owner');
  return v_pact;
end $$;
revoke execute on function public.create_pact(text,text,text,numeric,date,boolean,text) from public, anon;
grant execute on function public.create_pact(text,text,text,numeric,date,boolean,text) to authenticated;
