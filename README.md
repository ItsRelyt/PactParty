# Pact Party

Group challenge tracker (push-ups, pull-ups, study hours, anything custom). Static site + Supabase.

- **Private pacts**: any member can create one (max 10). Joined with an invite link or 6-character code. People cannot choose to make their pact public.
- **Public pacts**: only the admin can create them; anyone signed in can browse and join.
- **Admin**: the account with email `someoneplaysrocketleague@outlook.com` becomes admin automatically on first sign-up (email must be confirmed).
- **Owners** can edit the pact, set rules, remove members (they can't rejoin until allowed back), transfer ownership and delete the pact.

## Setup
1. Create a Supabase project. In the SQL editor run, in order: `schema.sql`, `migration_multi_pacts.sql`, `migration_hardening.sql`
   (in `migration_hardening.sql`, replace `YOUR-PROJECT-REF` with your project ref).
2. Auth → Providers → Email: keep "Confirm email" ON (the admin auto-grant needs a confirmed email).
3. Put your URL and anon key in `config.js`.
4. Push to GitHub → Settings → Pages → deploy from `main` (root).
5. Add your Pages URL under Supabase Auth → URL Configuration → Site URL.

## Make someone else admin
`insert into public.admins (user_id) select id from auth.users where email = 'them@example.com';`
