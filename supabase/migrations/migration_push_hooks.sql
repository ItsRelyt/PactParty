-- The Anywhere Drop — database hooks that drive push.
-- Run in Supabase Dashboard -> SQL Editor -> New query -> Run.
-- Safe to run more than once. See supabase/PUSH_SETUP.md steps 5 and 6.
--
-- Applied to project qfrgnevkhtxjwetfcxkc with the pg_net path, because this
-- project has no supabase_functions schema (which the Dashboard webhook form
-- and supabase_functions.http_request depend on).
--
-- Before running, replace <PUSH_WEBHOOK_SECRET> (two occurrences: the trigger
-- function and the cron job) with the value of the PUSH_WEBHOOK_SECRET Supabase
-- secret. Never commit the real one.

-- ---------------------------------------------------------------------------
-- 1. Nudge insert on public.notifications -> send-push
-- ---------------------------------------------------------------------------
create or replace function public.push_on_nudge()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform net.http_post(
    url := 'https://qfrgnevkhtxjwetfcxkc.supabase.co/functions/v1/send-push',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-webhook-secret', '<PUSH_WEBHOOK_SECRET>'
    ),
    body := jsonb_build_object(
      'type', 'INSERT',
      'table', 'notifications',
      'schema', 'public',
      'record', to_jsonb(new)
    ),
    timeout_milliseconds := 5000
  );
  return new;
end;
$$;

revoke execute on function public.push_on_nudge() from public, anon, authenticated;

drop trigger if exists "push on nudge" on public.notifications;
create trigger "push on nudge"
  after insert on public.notifications
  for each row
  when (new.kind = 'nudge')
  execute function public.push_on_nudge();

-- ---------------------------------------------------------------------------
-- 2. Hourly reminders: pg_cron job pushing push-reminders via pg_net
-- ---------------------------------------------------------------------------
create extension if not exists pg_cron;
create extension if not exists pg_net;

do $$ begin
  perform cron.unschedule('push-reminders');
exception when others then null;
end $$;

select cron.schedule(
  'push-reminders',
  '5 * * * *',
  $$
  select net.http_post(
    url := 'https://qfrgnevkhtxjwetfcxkc.supabase.co/functions/v1/push-reminders',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-webhook-secret', '<PUSH_WEBHOOK_SECRET>'
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  );
  $$
);
