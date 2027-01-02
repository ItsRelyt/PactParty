# Push notifications — setup and deploy (The Anywhere Drop)

Everything the backend needs for push, in the order you run it. The app keeps working
without any of this; push simply stays off until step 6 is done.

| File | What it is |
| --- | --- |
| `supabase/migrations/migration_push.sql` | `device_tokens`, `notification_prefs`, `push_log`, `sets.client_id` + policies and indexes. Idempotent. |
| `supabase/migrations/migration_push_welcome.sql` | Follow-up to `migration_push.sql`: lets `push_log.kind` be `welcome` and adds the `(user_id, day)` index the reminder cap counts on. Idempotent. |
| `supabase/migrations/migration_notification_reliability.sql` | Diagnostic columns, retry cron, token failure tracking, and `push_health` / `push_log_recent`. Idempotent. |
| `supabase/migrations/migration_push_quality.sql` | Social push kinds (`comment`/`reply`/`like`/`chat`/`overtake`), `notification_prefs.activity` + `.chat`, the widened notification trigger, and rebuilds `push_health` plus `push_dead_tokens` and `push_alerts`. Idempotent. |
| `supabase/migrations/migration_push_hooks.sql` | `push_on_nudge()` + trigger on `public.notifications` and the `push-reminders` cron job, both over `pg_net`. Idempotent; fill in `<PUSH_WEBHOOK_SECRET>` before running. |
| `supabase/functions/send-push/index.ts` | Sends a Web Push. One code path for the nudge webhook, the hourly reminders, the "test push" button and the one-time `welcome` push. |
| `supabase/functions/push-reminders/index.ts` | The hourly planner: pacts ending in 3 days, pacts ending today with no log today. Calls `send-push`. |
| `supabase/functions/_shared/push-core.ts` | Time-zone, quiet-hours, copy and scheduling helpers shared by both functions (and unit-tested). |
| `supabase/tests/push-core.test.ts` | `node --test supabase/tests/push-core.test.ts` |

Project ref for every command below: `qfrgnevkhtxjwetfcxkc`.

---

## 1. Apply the migration

Supabase Dashboard → **SQL Editor** → New query → paste `supabase/migrations/migration_push.sql` → **Run**.

It is safe to run twice. Afterwards you should have `device_tokens`, `notification_prefs`
and `push_log` (RLS on; `push_log` has no policies so only the service role touches it)
and a `client_id` column on `sets`.

If that schema is **already live**, also run `supabase/migrations/migration_push_welcome.sql`
the same way (SQL Editor → Run). It is the follow-up migration for the daily cap and the
`welcome` kind: it widens `push_log.kind` to accept `welcome` and adds
`push_log_user_day_idx (user_id, day)`. Run it before deploying the updated `send-push`,
otherwise a welcome push fails its ledger insert with a check-constraint error.

The daily cap itself needs no schema change: it counts rows already in `push_log`
(`kind in ('deadline', 'last_day')` for the recipient's local `day`).

## 2. Generate the VAPID key pair (once)

Run in a terminal on your own machine — not in the repo, and don't paste the private key into a file:

```bash
npx web-push generate-vapid-keys
```

The same thing without npx, if that is easier:

```bash
node -e "const e=require('crypto').createECDH('prime256v1');e.generateKeys();const raw=e.getPrivateKey();console.log('Public Key: '+e.getPublicKey().toString('base64url'));console.log('Private Key: '+Buffer.concat([Buffer.alloc(32 - raw.length), raw]).toString('base64url'))"
```

The private key is left-padded to 32 bytes before it is base64url-encoded: when the key's leading byte is zero, `getPrivateKey()` drops it and returns only 31 bytes, which web-push rejects.

Copy **Public Key** and **Private Key** straight into step 3, and keep a copy in your password
manager. The pair is the app's identity to every phone: if the private key is lost or
replaced, every existing subscription is invalidated and people have to turn push on again
in You → Notifications.

## 3. Create the shared secret and set Supabase secrets

Shared secret the webhook and the cron use to call the functions (generate once):

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Then set four secrets on the project:

```bash
supabase secrets set --project-ref qfrgnevkhtxjwetfcxkc VAPID_PUBLIC_KEY="<Public Key from step 2>"
supabase secrets set --project-ref qfrgnevkhtxjwetfcxkc VAPID_PRIVATE_KEY="<Private Key from step 2>"
supabase secrets set --project-ref qfrgnevkhtxjwetfcxkc VAPID_SUBJECT="mailto:you@example.com"
supabase secrets set --project-ref qfrgnevkhtxjwetfcxkc PUSH_WEBHOOK_SECRET="<shared secret>"
```

Or in the Dashboard: **Project Settings → Edge Functions → Secrets** (add each one).

- `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are injected by Supabase — do not set them.
- `VAPID_SUBJECT` must be a `mailto:` address (push services require a contact).
- `VAPID_PUBLIC_KEY` is **not** a secret — it is the same value that goes into `config.js` as
  `vapidPublicKey` (owned by the frontend thread). Only the private key must stay out of the repo.
- After setting the secrets, a send-push test (step 7) should return `200`. A `500` with
  `Vapid private key should be 32 bytes long when decoded` means `VAPID_PRIVATE_KEY` decoded to the
  wrong length: re-run the padded snippet in step 2, or left-pad the existing key to 32 bytes, which
  derives the same public key and keeps existing subscriptions valid.

## 4. Deploy the two functions

From the repository root (the CLI bundles `functions/_shared/push-core.ts` automatically):

```bash
supabase login
supabase functions deploy send-push --project-ref qfrgnevkhtxjwetfcxkc --no-verify-jwt
supabase functions deploy push-reminders --project-ref qfrgnevkhtxjwetfcxkc --no-verify-jwt
```

`--no-verify-jwt` is deliberate: Supabase's gateway otherwise demands a Supabase JWT, and the
webhook and cron authenticate with the shared secret instead. Both functions check the caller
themselves — `send-push` accepts only the shared secret (any user) or a signed-in user's own
access token (themselves only, for the "send a test notification" button and the one-time
`welcome` push). An anon key alone gets a `401`.

Redeploy `send-push` whenever its code changes; `push-reminders` calls it over HTTP, so it
only needs redeploying when the planner itself changes.

## 5. Database hook: nudge → send-push

The Dashboard's **Database → Webhooks** form (and `supabase_functions.http_request`) only works
when the project has the `supabase_functions` schema. **This project does not have it**, so use
the `pg_net` path: it is what step 6 needs anyway, and it is the path applied in production.

Run `supabase/migrations/migration_push_hooks.sql` in the SQL Editor — replace every
`<PUSH_WEBHOOK_SECRET>` with the real secret from step 3 before pressing **Run**. It creates
the function and the trigger, and stays safe to re-run:

- `public.push_on_nudge()` — `security definer`, `set search_path = ''`. Posts to
  `https://qfrgnevkhtxjwetfcxkc.supabase.co/functions/v1/send-push` with headers
  `Content-Type: application/json` and `x-webhook-secret: <PUSH_WEBHOOK_SECRET>`, body
  `{"type":"INSERT","table":"notifications","schema":"public","record": <row>}`, timeout
  `5000` ms. Execute is revoked from `public`, `anon` and `authenticated`.
- Trigger `"push on nudge"` — `after insert on public.notifications`, `for each row`,
  `when (new.kind = 'nudge')`, executing `public.push_on_nudge()`.

The function reads the notification row out of the `record` field (the same envelope the
Dashboard webhook sends), so the delivered push is unchanged: `"<actor> nudged you"` /
`"<pact> — you haven't logged today."`, opening `/#pact/<pact id>`.

Check both objects exist:

```sql
select proname, prosecdef from pg_proc where proname = 'push_on_nudge';
select tgname from pg_trigger where tgname = 'push on nudge';
```

## 6. Hourly reminders with pg_cron

`pg_cron` and `pg_net` are enabled by the same `migration_push_hooks.sql` from step 5
(`create extension if not exists pg_cron; create extension if not exists pg_net;`), and the
cron job `push-reminders` is scheduled there:

```sql
select cron.schedule(
  'push-reminders',
  '5 * * * *',
  $$
  select net.http_post(
    url := 'https://qfrgnevkhtxjwetfcxkc.supabase.co/functions/v1/push-reminders',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-webhook-secret', '<PUSH_WEBHOOK_SECRET>'
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  );
  $$
);
```

If you only re-run the cron part, unschedule first so the job is not duplicated: the migration
does this for you with a `do $$ ... perform cron.unschedule('push-reminders'); ... end $$;`
block. The extensions are always available from **Database → Extensions** if you prefer the
dashboard; both should show as enabled on this project.

The schedule is UTC and runs at five past every hour. That is fine: each member is judged on
their own `profiles.tz`, and a reminder that would land inside their quiet hours (21:00–08:00
local, unless they turned quiet hours off) is skipped and picked up by the next hourly run.
The same hour, a second run, and the next day's re-runs all dedupe through `push_log`
(`user_id, kind, ref_key, day`) so nobody is messaged twice for the same pact on the same
local day.

Check it is registered and running:

```sql
select jobid, jobname, schedule, active from cron.job where jobname = 'push-reminders';
select status, return_message, start_time from cron.job_run_details order by start_time desc limit 5;
```

## 7. Test it

Dry run the planner (reports what it would send, sends nothing):

```bash
curl -X POST "https://qfrgnevkhtxjwetfcxkc.supabase.co/functions/v1/push-reminders" \
  -H "x-webhook-secret: <PUSH_WEBHOOK_SECRET>" -H "content-type: application/json" -d '{"dryRun": true}'
```

Send yourself a real push (use a user id that has a `device_tokens` row; any fresh `refKey`):

```bash
curl -X POST "https://qfrgnevkhtxjwetfcxkc.supabase.co/functions/v1/send-push" \
  -H "x-webhook-secret: <PUSH_WEBHOOK_SECRET>" -H "content-type: application/json" \
  -d '{"kind":"nudge","userIds":["<your-user-id>"],"title":"Hello","body":"Test push","url":"/#notifications","refKey":"manual-test-1"}'
```

The welcome push the app fires right after notifications are switched on uses the person's
own access token instead of the shared secret (self only, one per `refKey`):

```bash
curl -X POST "https://qfrgnevkhtxjwetfcxkc.supabase.co/functions/v1/send-push" \
  -H "Authorization: Bearer <user access token>" -H "content-type: application/json" \
  -d '{"kind":"welcome","title":"Notifications are on","body":"We will only ping you when it matters.","url":"/#notifications","refKey":"welcome-<uuid>"}'
```

Posting the same body again returns `skipped.duplicate: 1` and sends nothing.

Then, in the app, tap **Nudge** on someone who has push turned on. To see what happened:

```sql
select user_id, kind, ref_key, day, attempts, delivered, sent_at
from public.push_log order by created_at desc limit 20;
```

Function logs: Dashboard → **Edge Functions** → `send-push` / `push-reminders` → Logs.

## What the functions enforce

- **Preferences** — `notification_prefs.nudges` / `.activity` / `.chat` / `.deadline` /
  `.last_day`; a missing row means everything is on. `.quiet_hours` off means push whenever.
- **Quiet hours** — 21:00–08:00 in the recipient's `profiles.tz` (UTC if null/unknown).
- **One push per pact per person per day** — nudges and every reminder are keyed on the pact
  id in `push_log`, so a chatty pact can't send more than one push of a kind a day.
  Comments, replies, likes, chat and overtakes are keyed on the notification id instead.
- **Daily cap on app-generated reminders: at most 4 per person per local day** — this caps
  only the reminders the app sends on its own (`kind = 'deadline'` and `last_day`). After
  the per-pact/per-kind dedupe above, `send-push` counts that person's `push_log` rows for
  their local day (`profiles.tz`, UTC if unset) with `kind in ('deadline', 'last_day')`;
  at 4 the reminder is skipped with reason `daily_cap` and nothing is logged, so it is
  eligible again on the next local day. The cap spans every pact. A `nudge` (one person
  poking another) is **not** part of the cap: nudges keep their own one-per-pact-per-person
  dedupe and are never blocked however many reminders went out that day.
- **Welcome push** — `kind: 'welcome'` is the one-time "thanks for turning notifications on"
  push the app sends to itself right after subscribing, with
  `Authorization: Bearer <user access token>` and body
  `{ kind: "welcome", title, body, url: "/#notifications", refKey: "welcome-<uuid>" }`.
  Self-only (same auth path as the test push), deduped on `refKey` so a second subscribe
  with the same key is a no-op, logged in `push_log` as `kind = 'welcome'` so it never
  counts towards and is never blocked by the daily cap, and exempt from the preference and
  quiet-hours checks since the person just asked for it. It still needs an enabled
  `device_tokens` row (`no_devices` otherwise).
- **Dedupe / idempotence** — a second run with the same key is a no-op. A failed delivery is
  retried by the `push-retries` cron (`send-push { action: "retry_due" }`, every 5 minutes)
  at most twice (after 2 minutes, then 10 minutes) using the payload stored on its
  `push_log` row; a delivered row is never sent again.
- **Dead devices** — an endpoint answering 404, 410 or 403 is deleted from `device_tokens`;
  other delivery errors leave the token in place, record `failure_count` / `last_error` on
  the token, and store `status`, `http_status` and `error` on the `push_log` row. After
  five consecutive failures a token is disabled (`enabled = false`) instead of being
  retried forever; a successful delivery resets its counter.
- **Quiet hours** — 21:00–08:00 in each recipient's `profiles.tz` (welcome is exempt). A
  reminder skipped for quiet hours writes no ledger row, so the hourly planner picks it up
  again on the next allowed tick while it is still relevant.
- **Preferences** — `notification_prefs`: `nudges` (nudges), `activity` (comments, replies,
  likes, overtakes), `chat`, `deadline`, `last_day`, `quiet_hours`. Every push type maps to
  its switch server-side. Turning push off on a device unsubscribes the browser and deletes
  its `device_tokens` row (queued if offline), and the app will not silently re-subscribe.
- **Observability** — `select * from public.push_health` is one query for sends per type
  per day, failure rate, top failure reasons and the current dead-token count.
  `push_log_recent` lists the latest 200 rows with user names; `push_dead_tokens` lists
  dead/disabled tokens; `push_alerts` is a sanity check (empty = healthy) that surfaces
  403-rejected tokens, repeated failures and exhausted retries. Service-role only.
- **Payloads** — `{ title, body, url, tag }`, ≤ 120/240 chars, and `url` must be an in-app
  route (`/#home/<pact-id>`, `/#chat/<pact-id>`, `/#notifications`). External links are
  rewritten to `/`. Notifications for the same target share a `tag`, so a repeat replaces
  the earlier banner instead of stacking.

## Housekeeping

- Prune old ledger rows whenever you like (optional):
  `delete from public.push_log where day < current_date - 60;`
- Rotating the webhook secret means updating it in four places: the Supabase secret, the
  `public.push_on_nudge()` function body, the `push-reminders` cron job, and the
  `push-retries` cron job — re-run `supabase/migrations/migration_push_hooks.sql` and
  `supabase/migrations/migration_notification_reliability.sql` with the new secret to update them.
- Changing the VAPID keys invalidates existing subscriptions (the push service answers 403).
  `send-push` prunes those tokens and the app re-subscribes with the new key on next start.
