# Push notifications — setup and deploy (The Anywhere Drop)

Everything the backend needs for push, in the order you run it. The app keeps working
without any of this; push simply stays off until step 6 is done.

| File | What it is |
| --- | --- |
| `supabase/migrations/migration_push.sql` | `device_tokens`, `notification_prefs`, `push_log`, `sets.client_id` + policies and indexes. Idempotent. |
| `supabase/functions/send-push/index.ts` | Sends a Web Push. One code path for the nudge webhook, the hourly reminders and the "test push" button. |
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

## 2. Generate the VAPID key pair (once)

Run in a terminal on your own machine — not in the repo, and don't paste the private key into a file:

```bash
npx web-push generate-vapid-keys
```

The same thing without npx, if that is easier:

```bash
node -e "const e=require('crypto').createECDH('prime256v1');e.generateKeys();console.log('Public Key: '+e.getPublicKey().toString('base64url'));console.log('Private Key: '+e.getPrivateKey().toString('base64url'))"
```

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
access token (themselves only, for the "send a test notification" button). An anon key alone
gets a `401`.

## 5. Database webhook: nudge → send-push

Dashboard → **Database → Webhooks → Create a new webhook**:

| Field | Value |
| --- | --- |
| Name | `push-nudge` |
| Table | `public.notifications` |
| Events | **Insert** |
| Condition | `kind = nudge` (if the form offers one; otherwise leave it blank — the function ignores other kinds) |
| URL | `https://qfrgnevkhtxjwetfcxkc.supabase.co/functions/v1/send-push` |
| Method | `POST` |
| Header | `x-webhook-secret: <PUSH_WEBHOOK_SECRET>` |

The anon `Authorization` header the dashboard adds by default is ignored by the function.

Equivalent SQL if you prefer the editor (this is the same trigger the dashboard creates):

```sql
drop trigger if exists "push on nudge" on public.notifications;
create trigger "push on nudge"
  after insert on public.notifications
  for each row
  when (new.kind = 'nudge')
  execute function supabase_functions.http_request(
    'https://qfrgnevkhtxjwetfcxkc.supabase.co/functions/v1/send-push',
    'POST',
    '{"Content-type":"application/json","x-webhook-secret":"<PUSH_WEBHOOK_SECRET>"}',
    '{}',
    '5000'
  );
```

What arrives at the function is the notification row. It becomes:
`"<actor> nudged you"` / `"<pact> — you haven't logged today."`, opening `/#pact/<pact id>`.

## 6. Hourly reminders with pg_cron

`pg_cron` and `pg_net` are **not enabled** on this project yet. Dashboard → **Database →
Extensions** → search `pg_cron` → enable; search `pg_net` → enable. Then run this once in the
SQL Editor:

```sql
create extension if not exists pg_cron;
create extension if not exists pg_net;

do $$ begin
  perform cron.unschedule('push-reminders');
exception when others then null;
end $$;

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

The schedule is UTC and runs at five past every hour. That is fine: each member is judged on
their own `profiles.tz`, and a reminder that would land inside their quiet hours (22:00–07:00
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

Then, in the app, tap **Nudge** on someone who has push turned on. To see what happened:

```sql
select user_id, kind, ref_key, day, attempts, delivered, sent_at
from public.push_log order by created_at desc limit 20;
```

Function logs: Dashboard → **Edge Functions** → `send-push` / `push-reminders` → Logs.

## What the functions enforce

- **Preferences** — `notification_prefs.nudges` / `.deadline` / `.last_day`; a missing row
  means everything is on. `.quiet_hours` off means push whenever.
- **Quiet hours** — 22:00–07:00 in the recipient's `profiles.tz` (UTC if null/unknown).
- **One push per pact per person per day** — nudges and every reminder are keyed on the pact
  id in `push_log`, so a chatty pact can't send more than one push of a kind a day.
- **Dedupe / idempotence** — a second run with the same key is a no-op; a failed delivery is
  retried at most once, and only after a minute has passed.
- **Dead devices** — an endpoint answering 404 or 410 is deleted from `device_tokens`; other
  delivery errors leave the token in place and mark `delivered = false`.
- **Payloads** — `{ title, body, url, tag }`, ≤ 120/240 chars, and `url` must be an in-app
  route (`/#pact/<id>`, `/#notifications`). External links are rewritten to `/`.

## Housekeeping

- Prune old ledger rows whenever you like (optional):
  `delete from public.push_log where day < current_date - 60;`
- Rotating the webhook secret means updating it in three places: the Supabase secret, the
  webhook header, and the `cron.schedule` command above (re-run it).
- Changing the VAPID keys invalidates every subscription — only do it if the private key leaks.
