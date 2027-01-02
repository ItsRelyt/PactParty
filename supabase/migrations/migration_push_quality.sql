-- Push notifications second pass: richer kinds, per-type preferences, token
-- health, and a one-query health dashboard with alert checks.
-- Run via applyMigration. Safe to run more than once.
--
-- Adds:
--   1. push_log.kind widened to social kinds (comment/reply/like/chat/overtake)
--   2. notification_prefs activity + chat switches
--   3. the notification trigger now pushes every social kind, still using the
--      existing push_on_nudge() function so the shared secret stays untouched
--   4. push_health rebuilt: sends per type per day, failure rate, top failure
--      reasons and dead-token count in one query
--   5. push_dead_tokens + push_alerts sanity-check views

-- ---------------------------------------------------------------------------
-- 1. push_log kind check: social notifications join nudges and reminders.
-- ---------------------------------------------------------------------------
alter table public.push_log drop constraint if exists push_log_kind_check;
alter table public.push_log
  add constraint push_log_kind_check
  check (kind in ('nudge', 'comment', 'reply', 'like', 'chat', 'overtake', 'deadline', 'last_day', 'welcome'));

-- ---------------------------------------------------------------------------
-- 2. Per-type preferences: comments/replies/likes/overtakes and chat each have
--    their own server-enforced switch (missing row / null = on).
-- ---------------------------------------------------------------------------
alter table public.notification_prefs add column if not exists activity boolean not null default true;
alter table public.notification_prefs add column if not exists chat boolean not null default true;

-- ---------------------------------------------------------------------------
-- 3. Trigger: every social notification kind becomes a push. The existing
--    push_on_nudge() function already posts to send-push with the webhook
--    secret, so re-point the trigger at it rather than rewriting that body.
-- ---------------------------------------------------------------------------
drop trigger if exists "push on nudge" on public.notifications;
drop trigger if exists "push on notification" on public.notifications;
create trigger "push on notification"
  after insert on public.notifications
  for each row
  when (
    new.kind in ('nudge', 'comment', 'reply', 'like', 'chat', 'overtake')
    and (new.actor_id is null or new.user_id is null or new.actor_id <> new.user_id)
  )
  execute function public.push_on_nudge();

-- ---------------------------------------------------------------------------
-- 4. Observability: one query shows sends per type per day, failure rate, the
--    top failure reasons and how many tokens are currently dead.
-- ---------------------------------------------------------------------------
drop view if exists public.push_health cascade;
create view public.push_health as
select
  p.day,
  p.kind,
  count(*) as sends,
  count(*) filter (where p.delivered) as delivered,
  count(*) filter (where p.status = 'failed') as failed,
  count(*) filter (where p.status = 'skipped') as skipped,
  case
    when count(*) filter (where p.status in ('sent', 'failed')) > 0 then round(
      (count(*) filter (where p.status = 'failed'))::numeric
      / nullif(count(*) filter (where p.status in ('sent', 'failed')), 0), 3)
    else 0
  end as failure_rate,
  (
    select jsonb_agg(jsonb_build_object('reason', r.reason, 'count', r.n) order by r.n desc)
    from (
      select
        left(
          regexp_replace(
            case
              when p2.http_status is not null then 'HTTP ' || p2.http_status || ' ' || coalesce(p2.error, '')
              else coalesce(p2.error, 'unknown')
            end,
            'token [0-9]+', 'token #', 'g'
          ),
          90
        ) as reason,
        count(*) as n
      from public.push_log p2
      where p2.day = p.day and p2.kind = p.kind and p2.status = 'failed'
      group by 1
      order by n desc
      limit 3
    ) r
  ) as top_failure_reasons,
  (
    select count(*) from public.device_tokens dt
    where dt.enabled = false or dt.failure_count >= 5
  ) as dead_tokens,
  max(p.created_at) as latest
from public.push_log p
group by p.day, p.kind
order by p.day desc, p.kind;

-- Tokens that will never be used again (or are close to being disabled).
create or replace view public.push_dead_tokens as
select
  dt.id,
  dt.user_id,
  pr.name as user_name,
  dt.enabled,
  dt.failure_count,
  dt.last_error,
  dt.last_failure_at,
  left(dt.endpoint, 60) as endpoint_hint
from public.device_tokens dt
left join public.profiles pr on pr.id = dt.user_id
where dt.enabled = false
   or dt.failure_count >= 5
   or coalesce(dt.last_error, '') ~* '403|410|404|disabled';

-- Cheap sanity checks: an empty result means everything looks healthy.
-- A token repeatedly rejected with 403 (the original silent failure) shows up
-- both per-token and per push_log row, even after the token was pruned.
create or replace view public.push_alerts as
select 'critical'::text as severity, 'token_forbidden_403'::text as issue,
       'token ' || dt.id || ' (' || coalesce(pr.name, dt.user_id::text) || '): ' ||
         coalesce(dt.last_error, 'forbidden') as detail,
       dt.last_failure_at as latest
from public.device_tokens dt
left join public.profiles pr on pr.id = dt.user_id
where coalesce(dt.last_error, '') ~* '(^|[^0-9])403([^0-9]|$)'
union all
select 'warning'::text, 'tokens_disabled'::text,
       count(*)::text || ' device token(s) disabled after repeated failures',
       max(dt.last_failure_at)
from public.device_tokens dt
where dt.enabled = false
having count(*) > 0
union all
select 'warning'::text, 'repeated_token_failures'::text,
       'token ' || dt.id || ' failed ' || dt.failure_count || ' times: ' || coalesce(dt.last_error, ''),
       dt.last_failure_at
from public.device_tokens dt
where dt.failure_count >= 3 and dt.enabled
union all
select 'warning'::text, 'push_failed_403'::text,
       'push_log #' || p.id || ' (' || coalesce(pr.name, p.user_id::text) || ') ' || p.kind ||
         ': ' || coalesce(p.error, 'forbidden'),
       coalesce(p.updated_at, p.created_at)
from public.push_log p
left join public.profiles pr on pr.id = p.user_id
where p.http_status = 403
  and coalesce(p.updated_at, p.created_at) > now() - interval '7 days'
union all
select 'warning'::text, 'push_retries_exhausted'::text,
       'push_log #' || p.id || ' (' || coalesce(pr.name, p.user_id::text) || ') ' || p.kind ||
         ': ' || coalesce(p.error, 'failed') || ' after ' || p.attempts || ' attempts',
       coalesce(p.updated_at, p.created_at)
from public.push_log p
left join public.profiles pr on pr.id = p.user_id
where p.status = 'failed'
  and p.attempts >= 3
  and coalesce(p.updated_at, p.created_at) > now() - interval '24 hours';

revoke all on public.push_health from anon, authenticated;
revoke all on public.push_dead_tokens from anon, authenticated;
revoke all on public.push_alerts from anon, authenticated;
grant select on public.push_health to service_role;
grant select on public.push_dead_tokens to service_role;
grant select on public.push_alerts to service_role;
