-- Notification reliability overhaul.
-- Run in Supabase Dashboard -> SQL Editor -> New query -> Run, or via applyMigration.
-- Safe to run more than once.
--
-- Adds:
--   1. push_log diagnostics (status, http_status, error, next_attempt_at, payload, updated_at)
--   2. device_tokens failure tracking
--   3. a bounded retry queue index + a pg_cron job that asks send-push to retry due rows
--   4. two read-only observability views (push_health, push_log_recent)
--
-- Before running, replace <PUSH_WEBHOOK_SECRET> with the value of the
-- PUSH_WEBHOOK_SECRET Supabase secret. Never commit the real one.

-- ---------------------------------------------------------------------------
-- 1. push_log: every attempt leaves a diagnosable outcome.
-- ---------------------------------------------------------------------------
alter table public.push_log add column if not exists status text not null default 'pending';
alter table public.push_log add column if not exists http_status int;
alter table public.push_log add column if not exists error text;
alter table public.push_log add column if not exists next_attempt_at timestamptz;
alter table public.push_log add column if not exists payload jsonb;
alter table public.push_log add column if not exists updated_at timestamptz not null default now();

do $$ begin
  alter table public.push_log
    add constraint push_log_status_check
    check (status in ('pending', 'sent', 'failed', 'skipped'));
exception when duplicate_object then null;
end $$;

-- Backfill historical rows so the views read true from the first query.
update public.push_log
   set status = case when delivered then 'sent' else 'failed' end,
       updated_at = coalesce(sent_at, created_at)
 where status = 'pending';

create index if not exists push_log_retry_idx
  on public.push_log (next_attempt_at)
  where delivered = false and next_attempt_at is not null;

create index if not exists push_log_day_status_idx
  on public.push_log (day, status);

-- New rows always record which attempt they belong to in the ledger.
alter table public.push_log alter column attempts set default 1;

-- ---------------------------------------------------------------------------
-- 2. device_tokens: track delivery health so failures are visible per device.
-- ---------------------------------------------------------------------------
alter table public.device_tokens add column if not exists failure_count int not null default 0;
alter table public.device_tokens add column if not exists last_error text;
alter table public.device_tokens add column if not exists last_failure_at timestamptz;

-- ---------------------------------------------------------------------------
-- 3. Retry worker: bounded, idempotent retries owned by send-push.
--    send-push only picks rows with delivered = false, attempts < 3 and a due
--    next_attempt_at, so a failed push is retried at most twice (2 min, 10 min)
--    and a delivered push is never sent twice.
-- ---------------------------------------------------------------------------
do $$ begin
  perform cron.unschedule('push-retries');
exception when others then null;
end $$;

select cron.schedule(
  'push-retries',
  '*/5 * * * *',
  $$
  select net.http_post(
    url := 'https://qfrgnevkhtxjwetfcxkc.supabase.co/functions/v1/send-push',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-webhook-secret', '<PUSH_WEBHOOK_SECRET>'
    ),
    body := '{"action":"retry_due"}'::jsonb,
    timeout_milliseconds := 60000
  );
  $$
);

-- ---------------------------------------------------------------------------
-- 4. Observability: one query answers "what happened lately".
--    Service-role only, like push_log itself.
-- ---------------------------------------------------------------------------
create or replace view public.push_health as
select
  day,
  kind,
  status,
  count(*) as sends,
  count(*) filter (where delivered) as delivered,
  count(*) filter (where not delivered) as failed,
  max(http_status) as last_http_status,
  max(created_at) as latest
from public.push_log
group by day, kind, status
order by day desc, kind;

create or replace view public.push_log_recent as
select
  p.id,
  p.created_at,
  p.day,
  p.user_id,
  pr.name as user_name,
  p.kind,
  p.ref_key,
  p.status,
  p.delivered,
  p.attempts,
  p.http_status,
  p.error,
  p.sent_at,
  p.next_attempt_at,
  p.updated_at
from public.push_log p
left join public.profiles pr on pr.id = p.user_id
order by p.id desc
limit 200;

revoke all on public.push_health from anon, authenticated;
revoke all on public.push_log_recent from anon, authenticated;
grant select on public.push_health to service_role;
grant select on public.push_log_recent to service_role;
