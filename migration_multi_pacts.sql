-- Run AFTER schema.sql. Converts the single-pact app into multi-pact (public + private, admin, members).
create table public.pacts (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 60),
  activity text not null default 'custom',
  unit text not null default 'units' check (char_length(unit) between 1 and 20),
  target numeric(12,2) not null check (target > 0),
  ends_on date not null,
  is_public boolean not null default false,
  code text not null unique,
  rules text check (char_length(rules) <= 1000),
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz default now()
);
create table public.pact_members (
  pact_id uuid not null references public.pacts(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  role text not null default 'member' check (role in ('owner','member')),
  signed_at timestamptz,
  joined_at timestamptz default now(),
  primary key (pact_id, user_id)
);
create index on public.pact_members (user_id);
create index on public.pacts (created_by);
create table public.admins (user_id uuid primary key references public.profiles(id) on delete cascade);

alter table public.sets add column pact_id uuid references public.pacts(id) on delete cascade;
alter table public.messages add column pact_id uuid references public.pacts(id) on delete cascade;
alter table public.sets drop constraint if exists sets_reps_check;
alter table public.sets alter column reps type numeric(10,2);
alter table public.sets add constraint sets_reps_check check (reps > 0 and reps <= 100000);

create or replace function public.is_admin() returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.admins where user_id = (select auth.uid())) $$;
create or replace function public.is_member(p uuid) returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.pact_members where pact_id = p and user_id = (select auth.uid())) $$;
create or replace function public.is_owner(p uuid) returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.pact_members where pact_id = p and user_id = (select auth.uid()) and role = 'owner')
      or (public.is_admin() and exists (select 1 from public.pacts where id = p and is_public)) $$;

create or replace function public.create_pact(p_name text, p_activity text, p_unit text, p_target numeric, p_ends_on date, p_is_public boolean, p_rules text)
returns public.pacts language plpgsql security definer set search_path = '' as $$
declare v_code text; v_pact public.pacts; uid uuid := (select auth.uid());
begin
  if uid is null then raise exception 'Not signed in'; end if;
  if coalesce(p_is_public,false) and not public.is_admin() then raise exception 'Only the admin can create public pacts'; end if;
  loop
    v_code := upper(substr(md5(random()::text || clock_timestamp()::text), 1, 6));
    exit when not exists (select 1 from public.pacts where code = v_code);
  end loop;
  insert into public.pacts (name, activity, unit, target, ends_on, is_public, code, rules, created_by)
  values (trim(p_name), p_activity, trim(p_unit), p_target, p_ends_on, coalesce(p_is_public,false), v_code, nullif(trim(p_rules),''), uid)
  returning * into v_pact;
  insert into public.pact_members (pact_id, user_id, role) values (v_pact.id, uid, 'owner');
  return v_pact;
end $$;
create or replace function public.join_pact(p_code text) returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid; uid uuid := (select auth.uid());
begin
  if uid is null then raise exception 'Not signed in'; end if;
  select id into v_id from public.pacts where code = upper(trim(p_code));
  if v_id is null then raise exception 'Invalid code'; end if;
  insert into public.pact_members (pact_id, user_id) values (v_id, uid) on conflict do nothing;
  return v_id;
end $$;
create or replace function public.sign_pact(p uuid) returns void language sql security definer set search_path = '' as $$
  update public.pact_members set signed_at = now() where pact_id = p and user_id = (select auth.uid()) and signed_at is null $$;
create or replace function public.transfer_pact(p uuid, new_owner uuid) returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_owner(p) then raise exception 'Only the owner can transfer this pact'; end if;
  if not exists (select 1 from public.pact_members where pact_id = p and user_id = new_owner) then raise exception 'That person is not in the pact'; end if;
  update public.pact_members set role = 'member' where pact_id = p and role = 'owner';
  update public.pact_members set role = 'owner' where pact_id = p and user_id = new_owner;
end $$;

-- move existing data into a first public pact
do $$
declare v_pact uuid; v_owner uuid; s record;
begin
  select * into s from public.settings where id = 1;
  select id into v_owner from auth.users where email = 'someoneplaysrocketleague@outlook.com';
  if v_owner is null or not exists (select 1 from public.profiles where id = v_owner) then
    select id into v_owner from public.profiles order by created_at limit 1;
  end if;
  if v_owner is not null then
    insert into public.pacts (name, activity, unit, target, ends_on, is_public, code, created_by)
    values (coalesce(s.title,'Pushup Challenge (Holidays)'), 'pushups', 'push-ups', coalesce(s.target,20000), coalesce(s.ends_on,'2027-02-01'), true, 'PUSH26', v_owner)
    returning id into v_pact;
    insert into public.pact_members (pact_id, user_id, role, signed_at, joined_at)
      select v_pact, id, case when id = v_owner then 'owner' else 'member' end, signed_at, created_at from public.profiles;
    update public.sets set pact_id = v_pact;
    update public.messages set pact_id = v_pact;
  end if;
end $$;
alter table public.sets alter column pact_id set not null;
alter table public.messages alter column pact_id set not null;
create index on public.sets (pact_id, created_at desc);
create index on public.messages (pact_id, created_at);
alter table public.profiles drop column signed_at;
drop table public.settings;

-- the owner's email becomes admin the first time its profile is created
create or replace function public.grant_admin_on_profile() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from auth.users where id = new.id and lower(email) = 'someoneplaysrocketleague@outlook.com' and email_confirmed_at is not null) then
    insert into public.admins (user_id) values (new.id) on conflict do nothing;
  end if;
  return new;
end $$;
create trigger trg_grant_admin after insert on public.profiles for each row execute function public.grant_admin_on_profile();

alter table public.pacts enable row level security;
alter table public.pact_members enable row level security;
alter table public.admins enable row level security;
create policy "see public or own pacts" on public.pacts for select to authenticated using (is_public or public.is_member(id));
create policy "owner edits pact" on public.pacts for update to authenticated using (public.is_owner(id)) with check (public.is_owner(id) and (not is_public or public.is_admin()));
create policy "owner deletes pact" on public.pacts for delete to authenticated using (public.is_owner(id));
create policy "see members" on public.pact_members for select to authenticated using (
  user_id = (select auth.uid()) or public.is_member(pact_id) or exists (select 1 from public.pacts p where p.id = pact_id and p.is_public));
create policy "join public pact" on public.pact_members for insert to authenticated with check (
  user_id = (select auth.uid()) and role = 'member' and exists (select 1 from public.pacts p where p.id = pact_id and p.is_public));
create policy "leave or remove member" on public.pact_members for delete to authenticated using (
  role = 'member' and (user_id = (select auth.uid()) or public.is_owner(pact_id)));
create policy "see own admin row" on public.admins for select to authenticated using (user_id = (select auth.uid()));

drop policy "read sets" on public.sets; drop policy "insert own sets" on public.sets; drop policy "delete own sets" on public.sets;
create policy "members read sets" on public.sets for select to authenticated using (public.is_member(pact_id));
create policy "members log sets" on public.sets for insert to authenticated with check (user_id = (select auth.uid()) and public.is_member(pact_id));
create policy "delete own or moderate sets" on public.sets for delete to authenticated using (user_id = (select auth.uid()) or public.is_owner(pact_id));
drop policy "read reactions" on public.reactions; drop policy "insert own reactions" on public.reactions;
create policy "read visible reactions" on public.reactions for select to authenticated using (exists (select 1 from public.sets s where s.id = set_id));
create policy "react to visible sets" on public.reactions for insert to authenticated with check (user_id = (select auth.uid()) and exists (select 1 from public.sets s where s.id = set_id));
drop policy "read comments" on public.comments; drop policy "insert own comments" on public.comments;
create policy "read visible comments" on public.comments for select to authenticated using (exists (select 1 from public.sets s where s.id = set_id));
create policy "comment on visible sets" on public.comments for insert to authenticated with check (user_id = (select auth.uid()) and exists (select 1 from public.sets s where s.id = set_id));
drop policy "read messages" on public.messages; drop policy "insert own messages" on public.messages;
create policy "members read messages" on public.messages for select to authenticated using (public.is_member(pact_id));
create policy "members send messages" on public.messages for insert to authenticated with check (user_id = (select auth.uid()) and public.is_member(pact_id));

revoke execute on function public.is_admin(), public.is_member(uuid), public.is_owner(uuid),
  public.create_pact(text,text,text,numeric,date,boolean,text), public.join_pact(text), public.sign_pact(uuid),
  public.transfer_pact(uuid,uuid), public.grant_admin_on_profile() from public, anon;
revoke execute on function public.grant_admin_on_profile() from authenticated;
grant execute on function public.is_admin(), public.is_member(uuid), public.is_owner(uuid),
  public.create_pact(text,text,text,numeric,date,boolean,text), public.join_pact(text), public.sign_pact(uuid),
  public.transfer_pact(uuid,uuid) to authenticated;
alter publication supabase_realtime add table public.pacts, public.pact_members;
