-- The Anywhere Drop — push follow-up: welcome pushes and the daily-cap ledger.
-- Run in Supabase Dashboard -> SQL Editor -> New query -> Run.
-- Safe to run more than once. See supabase/PUSH_SETUP.md.

-- ---------------------------------------------------------------------------
-- 1. push_log.kind gains 'welcome' — the one-time "thanks for turning
--    notifications on" push the app sends to itself after subscribing.
-- ---------------------------------------------------------------------------
do $$
declare con record;
begin
  for con in
    select conname
    from pg_constraint
    where conrelid = 'public.push_log'::regclass and contype = 'c'
  loop
    execute format('alter table public.push_log drop constraint %I', con.conname);
  end loop;
end $$;

alter table public.push_log
  add constraint push_log_kind_check
  check (kind in ('nudge', 'deadline', 'last_day', 'welcome'));

-- ---------------------------------------------------------------------------
-- 2. The daily cap counts one person's non-welcome rows for their local day.
-- ---------------------------------------------------------------------------
create index if not exists push_log_user_day_idx on public.push_log (user_id, day);
