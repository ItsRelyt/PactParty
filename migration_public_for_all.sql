-- Run after migration_hardening.sql. Any member can create a public or private pact.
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
  insert into public.pacts (name, activity, unit, target, ends_on, is_public, code, rules, created_by)
  values (btrim(p_name), p_activity, btrim(p_unit), p_target, p_ends_on, coalesce(p_is_public,false), v_code, nullif(btrim(p_rules),''), uid)
  returning * into v_pact;
  insert into public.pact_members (pact_id, user_id, role) values (v_pact.id, uid, 'owner');
  return v_pact;
end $$;
revoke execute on function public.create_pact(text,text,text,numeric,date,boolean,text) from public, anon;
grant execute on function public.create_pact(text,text,text,numeric,date,boolean,text) to authenticated;

drop policy if exists "owner edits pact" on public.pacts;
create policy "owner edits pact" on public.pacts for update to authenticated
  using (public.is_owner(id)) with check (public.is_owner(id));
