-- Pact Wrapped seen state (optional). The app works without this table (it falls back to
-- localStorage); apply it so "already seen" follows the person across devices.
create table if not exists public.wrapped_views (
  pact_id uuid not null references public.pacts(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  opened_at timestamptz not null default now(),
  completed_at timestamptz,
  primary key (pact_id, user_id)
);

alter table public.wrapped_views enable row level security;

drop policy if exists "read own wrapped views" on public.wrapped_views;
create policy "read own wrapped views" on public.wrapped_views
  for select to authenticated using (user_id = auth.uid());

drop policy if exists "insert own wrapped views" on public.wrapped_views;
create policy "insert own wrapped views" on public.wrapped_views
  for insert to authenticated with check (user_id = auth.uid());

drop policy if exists "update own wrapped views" on public.wrapped_views;
create policy "update own wrapped views" on public.wrapped_views
  for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
