-- Run after migration_rules_items.sql.
-- 1) Each person's time zone, so "has this pact ended" is judged on their own clock.
alter table public.profiles add column tz text;
alter table public.profiles add constraint profiles_tz_len check (tz is null or char_length(tz) <= 64);

create or replace function public.profiles_check_tz() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.tz is not null and not exists (select 1 from pg_catalog.pg_timezone_names where name = new.tz) then
    new.tz := null;
  end if;
  return new;
end $$;
create trigger trg_profiles_tz before insert or update of tz on public.profiles for each row execute function public.profiles_check_tz();
revoke execute on function public.profiles_check_tz() from public, anon, authenticated;

create or replace function public.today_for(uid uuid) returns date language sql stable set search_path = '' as $$
  select (now() at time zone coalesce((select tz from public.profiles where id = uid), 'UTC'))::date
$$;
revoke execute on function public.today_for(uuid) from public, anon;
grant execute on function public.today_for(uuid) to authenticated;

create or replace function public.sets_whole_reps() returns trigger language plpgsql security definer set search_path = '' as $$
declare v public.pacts;
begin
  select * into v from public.pacts where id = new.pact_id;
  if v.id is not null and v.ends_on < public.today_for(new.user_id) then raise exception 'This pact has ended'; end if;
  if new.reps <> trunc(new.reps) and v.activity in ('pushups','pullups','situps','squats') then raise exception 'This pact only takes whole numbers'; end if;
  return new;
end $$;
revoke execute on function public.sets_whole_reps() from public, anon, authenticated;

create or replace function public.create_pact(p_name text, p_activity text, p_unit text, p_target numeric, p_ends_on date, p_is_public boolean, p_rules text)
returns public.pacts language plpgsql security definer set search_path = '' as $$
declare v_code text; v_pact public.pacts; uid uuid := (select auth.uid());
begin
  if uid is null then raise exception 'Not signed in'; end if;
  if p_ends_on is null or p_ends_on < public.today_for(uid) then raise exception 'The end date has to be today or later'; end if;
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

-- 2) One read policy per table instead of two overlapping ones.
drop policy "members read sets" on public.sets;
drop policy "owners read sets" on public.sets;
create policy "members and owners read sets" on public.sets for select to authenticated using (public.is_member(pact_id) or public.is_owner(pact_id));
drop policy "members read messages" on public.messages;
drop policy "owners read messages" on public.messages;
create policy "members and owners read messages" on public.messages for select to authenticated using (public.is_member(pact_id) or public.is_owner(pact_id));
