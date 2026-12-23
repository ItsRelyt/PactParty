# Pact Party

Group challenge tracker (push-ups, pull-ups, study hours, anything custom). Static site + Supabase.

- **Private pacts**: anyone can create one and invite people with a link or 6-character code.
- **Public pacts**: only admins can create them; anyone can browse and join.
- **Admin**: the account with email `someoneplaysrocketleague@outlook.com` is made admin automatically when it first signs up.

## Setup
1. Create a Supabase project. In the SQL editor run `schema.sql`, then `migration_multi_pacts.sql`.
2. Auth → Providers → Email: keep "Confirm email" ON (the admin auto-grant requires a confirmed email).
3. Put your URL and anon key in `config.js`.
4. Push to GitHub → Settings → Pages → deploy from `main` (root).
5. Add your Pages URL under Supabase Auth → URL Configuration → Site URL.

## Make someone else admin
`insert into public.admins (user_id) select id from auth.users where email = 'them@example.com';`
