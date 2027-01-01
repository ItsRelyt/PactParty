-- Claim this browser's push subscription for the signed-in user.
--
-- device_tokens.endpoint is unique and the "own devices" RLS policy only exposes a
-- user's own rows, so when a second account signs in on the same browser it can
-- neither delete nor overwrite the existing row: the insert hits the unique
-- endpoint and the row keeps pointing at the previous account. This SECURITY
-- DEFINER function upserts on endpoint and reassigns user_id to auth.uid(), so
-- pushes follow whoever is signed in on that browser now.
--
-- Safe to run more than once. Run in Supabase Dashboard -> SQL Editor -> New query.

create or replace function public.register_device_token(
  p_endpoint text,
  p_p256dh text,
  p_auth text,
  p_user_agent text default null
)
returns public.device_tokens
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_row public.device_tokens;
begin
  -- auth.uid() is nullable: an anonymous or missing JWT is rejected outright.
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  if p_endpoint is null or length(trim(p_endpoint)) = 0 then
    raise exception 'endpoint is required' using errcode = '22023';
  end if;
  if p_p256dh is null or length(p_p256dh) = 0 or p_auth is null or length(p_auth) = 0 then
    raise exception 'subscription keys are required' using errcode = '22023';
  end if;

  insert into public.device_tokens (user_id, endpoint, p256dh, auth, user_agent, last_seen, enabled)
  values (v_uid, p_endpoint, p_p256dh, p_auth, left(p_user_agent, 240), now(), true)
  on conflict (endpoint) do update
    set user_id = excluded.user_id,
        p256dh = excluded.p256dh,
        auth = excluded.auth,
        user_agent = excluded.user_agent,
        last_seen = excluded.last_seen,
        enabled = true
  returning * into v_row;

  -- Only the row the caller just wrote (their own subscription) is returned;
  -- the previous owner's keys are never readable through this function.
  return v_row;
end;
$$;

revoke all on function public.register_device_token(text, text, text, text) from public, anon;
grant execute on function public.register_device_token(text, text, text, text) to authenticated;
