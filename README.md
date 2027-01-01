# Pact Party

Group challenges (push-ups, pull-ups, study hours, anything custom). Static site + Supabase.

- **Pacts**: anyone can create one and choose **private** (invite link or 6-character code) or **public** (listed for everyone to join). Up to 10 owned pacts per person.
- **Rules** are a list of titled rows the owner edits in place (add, edit, delete). With none, an empty state with an "Add rules" button shows.
- **Owners** edit the pact, switch visibility, remove members (they can't rejoin until allowed back), transfer ownership and delete the pact.
- **Tutorial**: starts the first time an account signs in, and can be replayed from the You tab. Its status is kept in the user's Supabase auth metadata (`tutorial`), so no migration is needed.
- **Board**: the Today / This week / This month / All time tabs scope the whole board (ranking list, share-of-goal donut and totals) in the viewer's local time, with the active date range shown under the tabs. Member search narrows the ranking list only. Headless check: `node tests/board/e2e.mjs`.
- **Update notes**: Discord-style "What's new" notes pop up once per update for existing users and can be reopened from **You → What's new**. Publish them from Supabase (rows in `release_notes`, after running `migration_release_notes.sql`) or from the `UPDATES` array in `index.html` (also used as a fallback).
- **Admin**: the account with email `someoneplaysrocketleague@outlook.com` becomes admin on first sign-up (email must be confirmed). Admins can moderate public pacts.
- **Pact Recap**: once a pact has ended, members get a personal, full-screen Spotify-Wrapped-style recap in the same dark disco theme as the pre-pact countdown: tap or arrow through slides for the total, monster day, streak, prime time, finishing position, slice of the pact, crew love, "nobody knew" surprises and a closing scoreboard. It auto-opens once per person per pact (localStorage, synced across devices when the optional `wrapped_views` table exists), never nags after that, and is replayable from the ended pact's home banner, the pact page, or `#wrapped/<pact id>`. The maths lives in `js/wrapped-stats.js` (pure, tested by `node --test tests/wrapped/`), the end-to-end headless-Chrome harness is `node tests/wrapped/e2e.mjs`.
- **Install + offline + push**: the app is an installable PWA (`manifest.webmanifest`, `icons/`, `sw.js`, `js/pwa.js`). Anyone opening it in a browser gets an install gate until it is on their home screen (native prompt on Chrome/Edge, Share → Add to Home Screen on iOS Safari; browsers that cannot install get instructions and a "Continue in browser" escape). Logs written without a connection queue in IndexedDB and send once, `#home`/`#board`/`#chat` are app shortcuts, and notifications can be switched on from the Alerts tab banner or You → Notifications, which holds the push preferences. `config.js` carries the VAPID public key for web push. Bump `V` in `sw.js` when the shell changes — users get a "New version ready" toast.

## Setup
1. Create a Supabase project. In the SQL editor run, in order:
   `schema.sql`, `migration_multi_pacts.sql`, `migration_hardening.sql`, `migration_public_for_all.sql`, `migration_rules_items.sql`, `migration_timezones.sql`, `migration_release_notes.sql`, `supabase/migrations/migration_wrapped.sql`
   (in `migration_hardening.sql`, replace `YOUR-PROJECT-REF` with your project ref). `migration_wrapped.sql` is optional: without it Pact Recap still works and keeps its seen-state on the device only.
2. Auth → Providers → Email: keep "Confirm email" ON (the admin auto-grant needs a confirmed email).
3. Put your URL and anon key in `config.js`.
4. Push to GitHub → Settings → Pages → deploy from `main` (root).
5. Add your Pages URL under Supabase Auth → URL Configuration → Site URL.

## Make someone else admin
`insert into public.admins (user_id) select id from auth.users where email = 'them@example.com';`
