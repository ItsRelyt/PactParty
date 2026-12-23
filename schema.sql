-- Pact Party schema. Run in Supabase SQL editor.
create table if not exists profiles (
  id uuid primary key references auth.users on delete cascade,
  name text not null,
  signed_at timestamptz,
  created_at timestamptz default now()
);
create table if not exists sets (
  id bigint generated always as identity primary key,
  user_id uuid not null references profiles(id) on delete cascade,
  reps int not null check (reps between 1 and 1000),
  note text,
  created_at timestamptz default now()
);
create table if not exists reactions (
  set_id bigint references sets(id) on delete cascade,
  user_id uuid references profiles(id) on delete cascade,
  primary key (set_id, user_id)
);
create table if not exists comments (
  id bigint generated always as identity primary key,
  set_id bigint not null references sets(id) on delete cascade,
  user_id uuid not null references profiles(id) on delete cascade,
  body text not null check (char_length(body) <= 280),
  created_at timestamptz default now()
);
create table if not exists messages (
  id bigint generated always as identity primary key,
  user_id uuid not null references profiles(id) on delete cascade,
  body text not null check (char_length(body) <= 500),
  created_at timestamptz default now()
);

alter table profiles enable row level security;
alter table sets enable row level security;
alter table reactions enable row level security;
alter table comments enable row level security;
alter table messages enable row level security;

create policy "read profiles" on profiles for select to authenticated using (true);
create policy "insert own profile" on profiles for insert to authenticated with check (id = auth.uid());
create policy "update own profile" on profiles for update to authenticated using (id = auth.uid());

create policy "read sets" on sets for select to authenticated using (true);
create policy "insert own sets" on sets for insert to authenticated with check (user_id = auth.uid());
create policy "delete own sets" on sets for delete to authenticated using (user_id = auth.uid());

create policy "read reactions" on reactions for select to authenticated using (true);
create policy "insert own reactions" on reactions for insert to authenticated with check (user_id = auth.uid());
create policy "delete own reactions" on reactions for delete to authenticated using (user_id = auth.uid());

create policy "read comments" on comments for select to authenticated using (true);
create policy "insert own comments" on comments for insert to authenticated with check (user_id = auth.uid());

create policy "read messages" on messages for select to authenticated using (true);
create policy "insert own messages" on messages for insert to authenticated with check (user_id = auth.uid());

-- Realtime (optional but makes the feed live)
alter publication supabase_realtime add table sets, reactions, comments, messages, profiles;

-- ---- v2: profiles, photos, editable goal ----
alter table profiles
  add column if not exists bio text,
  add column if not exists avatar_url text,
  add column if not exists before_url text,
  add column if not exists before_caption text,
  add column if not exists after_url text,
  add column if not exists after_caption text;

create table if not exists settings (
  id int primary key default 1 check (id = 1),
  title text not null default 'Pushup Challenge (Holidays)',
  target int not null default 20000 check (target > 0),
  ends_on date not null default '2027-02-01'
);
insert into settings (id) values (1) on conflict do nothing;
alter table settings enable row level security;
create policy "read settings" on settings for select to authenticated using (true);
create policy "update settings" on settings for update to authenticated using (true) with check (true);
create policy "insert settings" on settings for insert to authenticated with check (id = 1);
alter publication supabase_realtime add table settings;

insert into storage.buckets (id, name, public) values ('photos', 'photos', true) on conflict (id) do nothing;
create policy "photos insert own folder" on storage.objects for insert to authenticated
  with check (bucket_id = 'photos' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "photos update own folder" on storage.objects for update to authenticated
  using (bucket_id = 'photos' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "photos delete own folder" on storage.objects for delete to authenticated
  using (bucket_id = 'photos' and (storage.foldername(name))[1] = (select auth.uid())::text);
