# Pact Party

A group push-up challenge tracker. Static site + Supabase backend.

## Setup
1. Create a Supabase project. Run `schema.sql` in the SQL editor.
2. In Auth → Providers, keep Email on (turn off "Confirm email" for instant sign-up).
3. Put your URL and anon key in `config.js`.
4. Push to GitHub, then Settings → Pages → deploy from the `main` branch root.
5. Add your Pages URL under Supabase Auth → URL Configuration → Site URL.
