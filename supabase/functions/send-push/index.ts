// send-push — delivers a Web Push notification for a Pact Party event.
//
// Callers:
//   1. Trusted internal callers (database webhook, push-reminders cron): send
//      `x-webhook-secret: $PUSH_WEBHOOK_SECRET` (or `Authorization: Bearer $PUSH_WEBHOOK_SECRET`).
//      They may target any user(s) and choose the title/body.
//   2. A signed-in app user (Authorization: Bearer <their access token>) may only
//      push to themselves: the "send a test notification" button and the one-time
//      `welcome` push the app fires right after notifications are switched on.
// Anything else gets a 401. The function is never an open relay.
//
// Request body for a trusted caller:
//   { kind: 'nudge' | 'deadline' | 'last_day' | 'welcome', userIds: [uuid, ...], title, body, url, refKey, tag?, dryRun? }
// A signed-in user omits userIds (it defaults to themselves) and sends e.g.
//   { kind: 'welcome', title, body, url: '/#notifications', refKey: 'welcome-<uuid>' }
// The Supabase database webhook envelope ({ type: 'INSERT', table: 'notifications', record }) is
// also accepted: a `nudge` notification row becomes the push.

import { createClient } from "npm:@supabase/supabase-js@2";
// @deno-types="npm:@types/web-push@3"
import webpush from "npm:web-push@3";

import {
  buildPayload,
  chunk,
  clampText,
  isPushKind,
  isQuietHours,
  isReminderKind,
  isWelcomePush,
  localDateString,
  nudgeCopy,
  prefColumn,
  REMINDER_KINDS,
  respectsQuietHours,
  safeTag,
  withinDailyCap,
  type PushKind,
} from "../_shared/push-core.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const WEBHOOK_SECRET = Deno.env.get("PUSH_WEBHOOK_SECRET") ?? "";
const VAPID_SUBJECT = Deno.env.get("VAPID_SUBJECT") ?? "mailto:admin@example.com";
const VAPID_PUBLIC_KEY = Deno.env.get("VAPID_PUBLIC_KEY") ?? "";
const VAPID_PRIVATE_KEY = Deno.env.get("VAPID_PRIVATE_KEY") ?? "";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_USERS = 500;
const TOKENS_PER_BATCH = 50;
const LEDGER_RETRY_AFTER_MS = 60_000;

const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const CORS_HEADERS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, apikey, content-type, x-client-info, x-webhook-secret",
  "access-control-allow-methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...CORS_HEADERS },
  });
}

function safeEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function bearerToken(req: Request): string {
  const header = req.headers.get("authorization") ?? "";
  return header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
}

let vapidReady = false;
function ensureVapid(): boolean {
  if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY) return false;
  if (!vapidReady) {
    webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);
    vapidReady = true;
  }
  return true;
}

type SendJob = {
  kind: PushKind;
  userIds: string[];
  title: string;
  body: string;
  url: string;
  refKey: string;
  tag: string;
};

type UserOutcome = {
  userId: string;
  status: "sent" | "failed" | "skipped" | "dry_run";
  reason?: string;
  sent: number;
  failed: number;
  removed: number;
};

const SKIP_REASONS = ["pref", "quiet", "duplicate", "no_devices", "daily_cap"] as const;

function outcome(userId: string, status: UserOutcome["status"], reason?: string): UserOutcome {
  return { userId, status, ...(reason ? { reason } : {}), sent: 0, failed: 0, removed: 0 };
}

async function jobFromNotification(record: Record<string, unknown>, now: Date): Promise<SendJob | null> {
  if (record.kind !== "nudge") return null;
  const userId = typeof record.user_id === "string" ? record.user_id : "";
  if (!UUID_RE.test(userId)) return null;
  const pactId = typeof record.pact_id === "string" && UUID_RE.test(record.pact_id) ? record.pact_id : "";
  const actorId = typeof record.actor_id === "string" && UUID_RE.test(record.actor_id) ? record.actor_id : "";

  let actorName = "";
  let pactName = "";
  if (actorId) {
    const { data } = await admin.from("profiles").select("name").eq("id", actorId).maybeSingle();
    actorName = (data?.name as string | undefined) ?? "";
  }
  if (pactId) {
    const { data } = await admin.from("pacts").select("name").eq("id", pactId).maybeSingle();
    pactName = (data?.name as string | undefined) ?? "";
  }

  const copy = nudgeCopy(actorName, pactName);
  const refKey = pactId || `notif-${record.id ?? "unknown"}`;
  return {
    kind: "nudge",
    userIds: [userId],
    title: copy.title,
    body: copy.body,
    url: pactId ? `/#pact/${pactId}` : "/#notifications",
    refKey,
    tag: safeTag(`nudge-${refKey}-${localDateString(now, "UTC")}`, "nudge"),
  };
}

type LedgerClaim = "claimed" | "duplicate" | "capped" | "error";

/** App-generated reminders already logged for this person on their local day. */
async function countPushesToday(userId: string, day: string): Promise<number | null> {
  const { count, error } = await admin
    .from("push_log")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId)
    .eq("day", day)
    .in("kind", [...REMINDER_KINDS]);
  if (error) {
    console.error("send-push: push_log count failed", { userId, message: error.message });
    return null;
  }
  return count ?? 0;
}

/**
 * Claim the push_log row for this push. A row that is already there means the push was
 * already sent, except for exactly one retry when the previous attempt delivered nothing.
 * Welcome dedupes on its refKey alone (once per subscription); everything else dedupes on
 * (user, kind, ref_key, day). After that, an app-generated reminder (deadline / last_day)
 * is refused once the person has had DAILY_REMINDER_CAP of them on their local day; a
 * nudge from another person and a welcome push are never capped.
 */
async function claimLedger(userId: string, kind: PushKind, refKey: string, day: string, now: Date): Promise<LedgerClaim> {
  const lookup = admin
    .from("push_log")
    .select("id, attempts, delivered, created_at")
    .eq("user_id", userId)
    .eq("kind", kind)
    .eq("ref_key", refKey);
  const { data: row, error: readError } = await (isWelcomePush(kind) ? lookup : lookup.eq("day", day))
    .order("id")
    .limit(1)
    .maybeSingle();
  if (readError) {
    console.error("send-push: push_log lookup failed", { userId, kind, code: readError.code, message: readError.message });
    return "error";
  }
  if (row) {
    if (row.delivered || row.attempts >= 2) return "duplicate";
    if (now.getTime() - new Date(row.created_at as string).getTime() < LEDGER_RETRY_AFTER_MS) return "duplicate";
    const { error: retryError } = await admin.from("push_log").update({ attempts: 2 }).eq("id", row.id);
    return retryError ? "duplicate" : "claimed";
  }

  if (isReminderKind(kind)) {
    const sentToday = await countPushesToday(userId, day);
    if (sentToday !== null && !withinDailyCap(sentToday, kind)) return "capped";
  }

  const { error } = await admin.from("push_log").insert({ user_id: userId, kind, ref_key: refKey, day });
  if (!error) return "claimed";
  if (error.code === "23505") return "duplicate";
  console.error("send-push: push_log insert failed", { userId, kind, code: error.code, message: error.message });
  return "error";
}

type Token = { id: number; endpoint: string; p256dh: string; auth: string };

async function pushToUser(
  job: SendJob,
  userId: string,
  now: Date,
  options: { dryRun: boolean; claim: boolean },
): Promise<UserOutcome> {
  const [profileResult, prefsResult] = await Promise.all([
    admin.from("profiles").select("tz").eq("id", userId).maybeSingle(),
    admin.from("notification_prefs").select("nudges, deadline, last_day, quiet_hours").eq("user_id", userId).maybeSingle(),
  ]);
  const tz = (profileResult.data?.tz as string | null | undefined) ?? null;
  const prefs = prefsResult.data as Record<string, boolean | null> | null;

  if (!isWelcomePush(job.kind)) {
    const column = prefColumn(job.kind);
    if (prefs && column && prefs[column] === false) return outcome(userId, "skipped", "pref");
    const quietHoursOn = prefs ? prefs.quiet_hours !== false : true;
    if (respectsQuietHours(job.kind) && quietHoursOn && isQuietHours(now, tz)) return outcome(userId, "skipped", "quiet");
  }

  const { data: tokenRows, error: tokenError } = await admin
    .from("device_tokens")
    .select("id, endpoint, p256dh, auth")
    .eq("user_id", userId)
    .eq("enabled", true);
  if (tokenError) {
    console.error("send-push: device_tokens lookup failed", { userId, message: tokenError.message });
    return outcome(userId, "failed", "lookup");
  }
  const tokens = (tokenRows ?? []) as Token[];
  if (!tokens.length) return outcome(userId, "skipped", "no_devices");

  const day = localDateString(now, tz);
  if (options.dryRun) return outcome(userId, "dry_run", "would_send");

  if (options.claim) {
    const claim = await claimLedger(userId, job.kind, job.refKey, day, now);
    if (claim === "duplicate") return outcome(userId, "skipped", "duplicate");
    if (claim === "capped") return outcome(userId, "skipped", "daily_cap");
    if (claim === "error") return outcome(userId, "failed", "ledger");
  }

  const payload = JSON.stringify(buildPayload({ ...job, tag: job.tag }));
  const pushOptions = { TTL: 3600, urgency: "normal" as const };
  let sent = 0;
  let failed = 0;
  const dead: number[] = [];

  for (const batch of chunk(tokens, TOKENS_PER_BATCH)) {
    const results = await Promise.allSettled(
      batch.map((token) =>
        webpush.sendNotification(
          { endpoint: token.endpoint, keys: { p256dh: token.p256dh, auth: token.auth } },
          payload,
          pushOptions,
        )
      ),
    );
    results.forEach((result, index) => {
      if (result.status === "fulfilled") {
        sent++;
        return;
      }
      failed++;
      const reason = result.reason as { statusCode?: number; message?: string } | undefined;
      if (reason?.statusCode === 404 || reason?.statusCode === 410) {
        dead.push(batch[index].id);
      } else {
        console.error("send-push: delivery failed", { userId, tokenId: batch[index].id, status: reason?.statusCode, message: reason?.message });
      }
    });
  }

  if (dead.length) {
    const { error: deleteError } = await admin.from("device_tokens").delete().in("id", dead);
    if (deleteError) console.error("send-push: could not remove dead tokens", { userId, message: deleteError.message });
  }

  if (options.claim) {
    const { error: logError } = await admin
      .from("push_log")
      .update({ delivered: sent > 0, sent_at: sent > 0 ? new Date().toISOString() : null })
      .eq("user_id", userId)
      .eq("kind", job.kind)
      .eq("ref_key", job.refKey)
      .eq("day", day);
    if (logError) console.error("send-push: push_log update failed", { userId, message: logError.message });
  }

  return {
    userId,
    status: sent > 0 ? "sent" : "failed",
    ...(sent > 0 && failed > 0 ? { reason: "partial" } : sent === 0 ? { reason: "delivery" } : {}),
    sent,
    failed,
    removed: dead.length,
  };
}

function readJob(body: Record<string, unknown>, internal: boolean, callerUserId: string | null): SendJob | string {
  if (!isPushKind(body.kind)) return "kind must be nudge, deadline, last_day or welcome";
  const kind = body.kind;
  const rawIds = Array.isArray(body.userIds) ? body.userIds : body.userId ? [body.userId] : [];
  let userIds = [...new Set(rawIds.filter((id): id is string => typeof id === "string" && UUID_RE.test(id)))];
  // A signed-in user needs no userId: the target is always themselves.
  if (!userIds.length && !internal && callerUserId) userIds = [callerUserId];
  if (!userIds.length) return "userId or userIds is required";
  if (userIds.length > MAX_USERS) return `at most ${MAX_USERS} users per call`;
  if (!internal && (!callerUserId || userIds.some((id) => id !== callerUserId))) return "you can only push to yourself";

  const title = clampText(body.title, 120);
  if (!title) return "title is required";
  const refKey = clampText(body.refKey, 120);
  if (!refKey) return "refKey is required";

  return {
    kind,
    userIds,
    title,
    body: clampText(body.body, 240),
    url: typeof body.url === "string" ? body.url : "/",
    refKey,
    tag: safeTag(body.tag, `${kind}-${refKey}`),
  };
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_HEADERS });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  let body: Record<string, unknown>;
  try {
    const parsed = await req.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return json({ error: "Body must be a JSON object" }, 400);
    body = parsed as Record<string, unknown>;
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }

  const secretHeader = (req.headers.get("x-webhook-secret") ?? "").trim();
  const bearer = bearerToken(req);
  const internal = Boolean(WEBHOOK_SECRET) && (safeEqual(secretHeader, WEBHOOK_SECRET) || safeEqual(bearer, WEBHOOK_SECRET));

  let callerUserId: string | null = null;
  if (!internal) {
    if (!bearer) return json({ error: "Unauthorized" }, 401);
    const { data: userData, error: authError } = await admin.auth.getUser(bearer);
    if (authError || !userData?.user) return json({ error: "Unauthorized" }, 401);
    callerUserId = userData.user.id;
  }

  const now = new Date();
  const dryRun = body.dryRun === true;

  let job: SendJob | null;
  const isWebhook = typeof body.type === "string" && body.table === "notifications" && typeof body.record === "object" && body.record !== null;
  if (isWebhook) {
    if (!internal) return json({ error: "Forbidden" }, 403);
    job = await jobFromNotification(body.record as Record<string, unknown>, now);
    if (!job) return json({ ok: true, skipped: "ignored" });
  } else {
    const built = readJob(body, internal, callerUserId);
    if (typeof built === "string") return json({ error: built }, internal ? 400 : built.startsWith("you can only") ? 403 : 400);
    job = built;
  }

  if (!ensureVapid()) {
    console.error("send-push: VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY are not set");
    return json({ error: "Push is not configured" }, 500);
  }

  const skipped: Record<string, number> = Object.fromEntries(SKIP_REASONS.map((r) => [r, 0]));
  const users: UserOutcome[] = [];
  let sent = 0;
  let failed = 0;
  let removed = 0;

  for (const userId of job.userIds) {
    try {
      const result = await pushToUser(job, userId, now, { dryRun, claim: internal || isWelcomePush(job.kind) });
      users.push(result);
      sent += result.sent;
      failed += result.failed;
      removed += result.removed;
      if (result.status === "skipped" && result.reason) skipped[result.reason] = (skipped[result.reason] ?? 0) + 1;
    } catch (error) {
      console.error("send-push: unexpected failure", { userId, message: (error as Error)?.message });
      users.push(outcome(userId, "failed", "error"));
      failed++;
    }
  }

  return json({
    ok: true,
    kind: job.kind,
    refKey: job.refKey,
    dryRun,
    requested: job.userIds.length,
    sent,
    failed,
    removed,
    skipped,
    users,
  });
});
