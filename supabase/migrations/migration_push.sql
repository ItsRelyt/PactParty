-- The Anywhere Drop — push infrastructure.
-- Run in Supabase Dashboard -> SQL Editor -> New query -> Run.
-- Safe to run more than once. See supabase/PUSH_SETUP.md for the rest of the setup.

-- ---------------------------------------------------------------------------
-- 1. Push subscriptions — one row per installed browser / device.
-- ---------------------------------------------------------------------------
create table if not exists public.device_tokens (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  user_agent text,
  created_at timestamptz not null default now(),
  last_seen timestamptz,
  enabled boolean not null default true
);

alter table public.device_tokens enable row level security;

drop policy if exists "own devices" on public.device_tokens;
create policy "own devices" on public.device_tokens
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- The send-push function only ever asks for one person's enabled rows.
create index if not exists device_tokens_user_enabled_idx
  on public.device_tokens (user_id) where enabled;

-- ---------------------------------------------------------------------------
-- 2. Per-user push preferences. Missing row = everything on (the defaults).
-- ---------------------------------------------------------------------------
create table if not exists public.notification_prefs (
  user_id uuid primary key references auth.users on delete cascade,
  nudges boolean not null default true,
  deadline boolean not null default true,
  last_day boolean not null default true,
  quiet_hours boolean not null default true,
  updated_at timestamptz not null default now()
);

alter table public.notification_prefs enable row level security;

drop policy if exists "own prefs" on public.notification_prefs;
create policy "own prefs" on public.notification_prefs
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- ---------------------------------------------------------------------------
-- 3. Every push we attempted, and the one-per-day cap ledger.
--    No policies: only the service role (Edge Functions) reads or writes this.
-- ---------------------------------------------------------------------------
create table if not exists public.push_log (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users on delete cascade,
  kind text not null check (kind in ('nudge', 'deadline', 'last_day', 'welcome')),
  ref_key text not null,          -- pact id for reminders and nudges, notification id as a fallback
  day date not null,              -- the recipient's local calendar day
  attempts int not null default 1,
  delivered boolean not null default false,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  unique (user_id, kind, ref_key, day)
);

alter table public.push_log enable row level security;
revoke all on public.push_log from anon, authenticated;

-- For pruning old rows, e.g. delete from public.push_log where day < current_date - 60;
create index if not exists push_log_day_idx on public.push_log (day);

-- ---------------------------------------------------------------------------
-- 4. Idempotent offline logs: the queued log carries its own uuid, so a retry
--    that already landed is rejected instead of duplicated.
-- ---------------------------------------------------------------------------
alter table public.sets add column if not exists client_id uuid;
create unique index if not exists sets_client_id_uidx
  on public.sets (client_id) where client_id is not null;
