-- Run AFTER migration_multi_pacts.sql. Validation limits, bans, moderation, pact cap, ended-pact lock.
-- NOTE: replace YOUR-PROJECT-REF below with your Supabase project ref (the part before .supabase.co).
delete from public.sets where reps > 10000;
update public.sets set note = left(note, 140) where char_length(note) > 140;
delete from public.pacts where activity not in ('pushups','pullups','situps','squats','study','reading','running','custom');

alter table public.profiles
  add constraint profiles_name_len check (char_length(btrim(name)) between 1 and 40),
  add constraint profiles_bio_len check (bio is null or char_length(bio) <= 160),
  add constraint profiles_caption_len check ((before_caption is null or char_length(before_caption) <= 80) and (after_caption is null or char_length(after_caption) <= 80)),
  add constraint profiles_img_urls check (
    (avatar_url is null or avatar_url like 'https://YOUR-PROJECT-REF.supabase.co/storage/v1/object/public/photos/%') and
    (before_url is null or before_url like 'https://YOUR-PROJECT-REF.supabase.co/storage/v1/object/public/photos/%') and
    (after_url  is null or after_url  like 'https://YOUR-PROJECT-REF.supabase.co/storage/v1/object/public/photos/%'));
alter table public.sets add constraint sets_note_len check (note is null or char_length(note) <= 140);
alter table public.sets drop constraint sets_reps_check;
alter table public.sets add constraint sets_reps_check check (reps > 0 and reps <= 10000);
alter table public.pacts
  add constraint pacts_activity_chk check (activity in ('pushups','pullups','situps','squats','study','reading','running','custom')),
  add constraint pacts_target_max check (target <= 1000000000);

-- whole numbers for rep pacts + no entries after a pact has ended
create or replace function public.sets_whole_reps() returns trigger language plpgsql security definer set search_path = '' as $$
declare v public.pacts;
begin
  select * into v from public.pacts where id = new.pact_id;
  if v.id is not null and v.ends_on < current_date then raise exception 'This pact has ended'; end if;
  if new.reps <> trunc(new.reps) and v.activity in ('pushups','pullups','situps','squats') then raise exception 'This pact only takes whole numbers'; end if;
  return new;
end $$;
create trigger trg_sets_whole_reps before insert on public.sets for each row execute function public.sets_whole_reps();

-- bans
create table public.pact_bans (
  pact_id uuid not null references public.pacts(id) on delete cascade,
  user_id uuid not null,
  banned_at timestamptz default now(),
  primary key (pact_id, user_id)
);
alter table public.pact_bans enable row level security;
create policy "owner sees bans" on public.pact_bans for select to authenticated using (public.is_owner(pact_id));
create policy "owner lifts bans" on public.pact_bans for delete to authenticated using (public.is_owner(pact_id));
create or replace function public.is_banned(p uuid) returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.pact_bans where pact_id = p and user_id = (select auth.uid())) $$;
create or replace function public.ban_on_remove() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if (select auth.uid()) is not null and (select auth.uid()) <> old.user_id and old.role = 'member'
     and exists (select 1 from public.pacts where id = old.pact_id) then
    insert into public.pact_bans (pact_id, user_id) values (old.pact_id, old.user_id) on conflict do nothing;
  end if;
  return old;
end $$;
create trigger trg_ban_on_remove after delete on public.pact_members for each row execute function public.ban_on_remove();
drop policy "join public pact" on public.pact_members;
create policy "join public pact" on public.pact_members for insert to authenticated with check (
  user_id = (select auth.uid()) and role = 'member' and not public.is_banned(pact_id)
  and exists (select 1 from public.pacts p where p.id = pact_id and p.is_public));

create or replace function public.join_pact(p_code text) returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid; uid uuid := (select auth.uid());
begin
  if uid is null then raise exception 'Not signed in'; end if;
  select id into v_id from public.pacts where code = upper(trim(p_code));
  if v_id is null then raise exception 'Invalid code'; end if;
  if public.is_banned(v_id) then raise exception 'You were removed from this pact'; end if;
  insert into public.pact_members (pact_id, user_id) values (v_id, uid) on conflict do nothing;
  return v_id;
end $$;

create or replace function public.create_pact(p_name text, p_activity text, p_unit text, p_target numeric, p_ends_on date, p_is_public boolean, p_rules text)
returns public.pacts language plpgsql security definer set search_path = '' as $$
declare v_code text; v_pact public.pacts; uid uuid := (select auth.uid());
begin
  if uid is null then raise exception 'Not signed in'; end if;
  if coalesce(p_is_public,false) and not public.is_admin() then raise exception 'Only the admin can create public pacts'; end if;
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

-- moderation
create policy "owners read sets" on public.sets for select to authenticated using (public.is_owner(pact_id));
create policy "owners read messages" on public.messages for select to authenticated using (public.is_owner(pact_id));
create policy "delete own or moderate messages" on public.messages for delete to authenticated using (user_id = (select auth.uid()) or public.is_owner(pact_id));
create policy "delete own or moderate comments" on public.comments for delete to authenticated using (
  user_id = (select auth.uid()) or exists (select 1 from public.sets s where s.id = set_id and public.is_owner(s.pact_id)));

revoke execute on function public.is_banned(uuid), public.sets_whole_reps(), public.ban_on_remove(), public.join_pact(text),
  public.create_pact(text,text,text,numeric,date,boolean,text) from public, anon;
revoke execute on function public.sets_whole_reps(), public.ban_on_remove() from authenticated;
grant execute on function public.is_banned(uuid), public.join_pact(text), public.create_pact(text,text,text,numeric,date,boolean,text) to authenticated;
