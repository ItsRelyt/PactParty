-- Discord-style update notes: a "What's new" popup shown once per update, plus a history viewers can reopen.
-- Run this in Supabase Dashboard -> SQL Editor -> New query -> Run.

create table if not exists public.release_notes (
  id text primary key,
  title text not null check (char_length(btrim(title)) between 1 and 120),
  intro text,
  items jsonb not null default '[]'::jsonb check (jsonb_typeof(items) = 'array' and jsonb_array_length(items) <= 20),
  published_at timestamptz not null default now()
);

alter table public.release_notes enable row level security;

-- Users can read notes; nobody can write them through the app (only you, in Supabase).
drop policy if exists "anyone reads release notes" on public.release_notes;
create policy "anyone reads release notes"
  on public.release_notes for select
  to anon, authenticated
  using (true);

revoke all on public.release_notes from anon, authenticated;
grant select on public.release_notes to anon, authenticated;

-- Seed this update's note.
insert into public.release_notes (id, title, intro, items)
values (
  '2026-04-presets',
  'A clearer way to start a pact',
  'Creating a pact now gives you more detail up front, so everyone knows what they are tracking.',
  '["Pact presets now explain what they track and which unit they use.", "Running pacts let you choose kilometres or miles when you create the pact.", "Presets suggest a fitting length and target for each activity.", "Targets and end dates include a simple daily pace hint."]'::jsonb
)
on conflict (id) do nothing;
