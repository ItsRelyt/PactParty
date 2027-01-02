// send-push — delivers a Web Push notification for a Pact Party event.
//
// Callers:
//   1. Trusted internal callers (database webhook, push-reminders cron, push-retries cron):
//      send `x-webhook-secret: $PUSH_WEBHOOK_SECRET` (or `Authorization: Bearer $PUSH_WEBHOOK_SECRET`).
//      They may target any user(s) and choose the title/body.
//   2. A signed-in app user (Authorization: Bearer <their access token>) may only
//      push to themselves: the "send a test notification" button and the one-time
//      `welcome` push the app fires right after notifications are switched on.
// Anything else gets a 401. The function is never an open relay.
//
// Request body for a trusted caller:
//   { kind: 'nudge' | 'comment' | 'reply' | 'like' | 'chat' | 'overtake' | 'deadline' | 'last_day' | 'welcome',
//     userIds: [uuid, ...], title, body, url, refKey, tag?, dryRun? }
// The push-retries cron sends `{ action: 'retry_due' }` to run bounded retries of
// failed push_log rows (see runDueRetries).
// A signed-in user omits userIds (it defaults to themselves) and sends e.g.
//   { kind: 'welcome', title, body, url: '/#notifications', refKey: 'welcome-<uuid>' }
// The Supabase database webhook envelope ({ type: 'INSERT', table: 'notifications', record }) is
// also accepted: a `nudge` notification row becomes the push.
//
// Every attempt writes its outcome (status, http_status, error, next_attempt_at) to
// push_log. Tokens the push service reports as dead (404/410/403) are pruned.

import { createClient } from "npm:@supabase/supabase-js@2";
// @deno-types="npm:@types/web-push@3"
import webpush from "npm:web-push@3";

import {
  addDays,
  buildPayload,
  chatCopy,
  chunk,
  clampText,
  classifyDeliveryFailure,
  commentCopy,
  formatAmount,
  formatDeliveryError,
  isQuietHours,
  isPushKind,
  isReminderKind,
  isSocialKind,
  isWelcomePush,
  likeCopy,
  localDateString,
  MAX_PUSH_ATTEMPTS,
  nextAllowedPushAt,
  nextRetryAt,
  nudgeCopy,
  overtakeCopy,
  prefColumn,
  REMINDER_KINDS,
  replyCopy,
  respectsQuietHours,
  safeTag,
  shouldDisableToken,
  withinDailyCap,
  type PushKind,
  type SocialContext,
  type SocialKind,
  type TokenFailure,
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
const RETRY_BATCH = 50;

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

type SocialPact = { name: string; unit: string; target: number };

async function loadSocialContext(
  userId: string,
  pactId: string,
  pact: SocialPact,
  tz: string | null,
  now: Date,
): Promise<SocialContext> {
  if (!pactId) return { total: 0, target: pact.target, unit: pact.unit, streak: 0 };
  const { data } = await admin
    .from("sets")
    .select("reps, created_at")
    .eq("user_id", userId)
    .eq("pact_id", pactId)
    .limit(2000);
  const rows = (data ?? []) as { reps: number | string; created_at: string }[];
  let total = 0;
  const days = new Set<string>();
  for (const row of rows) {
    total += Number(row.reps) || 0;
    const created = new Date(row.created_at);
    if (!Number.isNaN(created.getTime())) days.add(localDateString(created, tz));
  }
  let streak = 0;
  let cursor = localDateString(now, tz);
  if (!days.has(cursor)) cursor = addDays(cursor, -1);
  while (days.has(cursor)) {
    streak++;
    cursor = addDays(cursor, -1);
  }
  return { streak, total, target: pact.target, unit: pact.unit };
}

async function jobFromNotification(record: Record<string, unknown>, now: Date): Promise<SendJob | null> {
  const kindValue = typeof record.kind === "string" ? record.kind : "";
  if (!isPushKind(kindValue) || !isSocialKind(kindValue)) return null;
  const kind: SocialKind = kindValue;
  const userId = typeof record.user_id === "string" ? record.user_id : "";
  if (!UUID_RE.test(userId)) return null;
  const pactId = typeof record.pact_id === "string" && UUID_RE.test(record.pact_id) ? record.pact_id : "";
  const actorId = typeof record.actor_id === "string" && UUID_RE.test(record.actor_id) ? record.actor_id : "";
  if (actorId && actorId === userId) return null;

  const [{ data: profileRow }, { data: actorRow }, { data: pactRow }] = await Promise.all([
    admin.from("profiles").select("tz").eq("id", userId).maybeSingle(),
    actorId ? admin.from("profiles").select("name").eq("id", actorId).maybeSingle() : Promise.resolve({ data: null }),
    pactId ? admin.from("pacts").select("name, unit, target").eq("id", pactId).maybeSingle() : Promise.resolve({ data: null }),
  ]);
  const tz = (profileRow?.tz as string | null | undefined) ?? null;
  const actorName = (actorRow?.name as string | undefined) ?? "";
  const pact: SocialPact = {
    name: (pactRow?.name as string | undefined) ?? "",
    unit: (pactRow?.unit as string | undefined) ?? "",
    target: Number(pactRow?.target ?? 0) || 0,
  };

  let entryLabel = "";
  const setId = record.set_id != null ? Number(record.set_id) : NaN;
  if (Number.isFinite(setId) && setId > 0) {
    const { data: setRow } = await admin.from("sets").select("reps").eq("id", setId).maybeSingle();
    const reps = Number(setRow?.reps);
    if (Number.isFinite(reps)) entryLabel = `${formatAmount(reps)} ${pact.unit}`.trim();
  }

  const ctx: SocialContext = kind === "chat"
    ? { unit: pact.unit, target: pact.target, total: 0 }
    : await loadSocialContext(userId, pactId, pact, tz, now);
  const meta = record.meta && typeof record.meta === "object" ? record.meta as Record<string, unknown> : {};

  let copy;
  let url: string;
  let tagBase: string;
  switch (kind) {
    case "chat":
      copy = chatCopy(actorName, pact.name, record.preview);
      url = pactId ? `/#chat/${pactId}` : "/#chat";
      tagBase = `chat-${pactId || "pact"}`;
      break;
    case "comment":
      copy = commentCopy(actorName, pact.name, record.preview, entryLabel, ctx);
      url = pactId ? `/#home/${pactId}` : "/#notifications";
      tagBase = `comment-${pactId || "pact"}-${record.set_id ?? record.id ?? "x"}`;
      break;
    case "reply":
      copy = replyCopy(actorName, pact.name, record.preview, ctx);
      url = pactId ? `/#home/${pactId}` : "/#notifications";
      tagBase = `reply-${pactId || "pact"}-${record.set_id ?? record.id ?? "x"}`;
      break;
    case "like":
      copy = likeCopy(actorName, pact.name, entryLabel, ctx);
      url = pactId ? `/#home/${pactId}` : "/#notifications";
      tagBase = `like-${pactId || "pact"}-${record.set_id ?? record.id ?? "x"}`;
      break;
    case "overtake":
      copy = overtakeCopy(
        actorName,
        pact.name,
        meta.my_total as number | null | undefined,
        meta.their_total as number | null | undefined,
        pact.unit,
      );
      url = pactId ? `/#home/${pactId}` : "/#board";
      tagBase = `overtake-${pactId || "pact"}-${localDateString(now, "UTC")}`;
      break;
    case "nudge":
    default:
      copy = nudgeCopy(actorName, pact.name, ctx);
      url = pactId ? `/#home/${pactId}` : "/#notifications";
      tagBase = `nudge-${pactId || `notif-${record.id ?? "x"}`}`;
      break;
  }

  const refKey = kind === "nudge"
    ? (pactId || `notif-${record.id ?? "unknown"}`)
    : `notif-${record.id ?? `${kind}-${pactId || "x"}`}`;
  return {
    kind,
    userIds: [userId],
    title: copy.title,
    body: copy.body,
    url,
    refKey,
    tag: safeTag(kind === "nudge" ? `${tagBase}-${localDateString(now, "UTC")}` : tagBase, kind),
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
 * Claim the push_log row for this push. A row that is already there means the push
 * was already sent, in flight, or waiting on its bounded retry (which owns any next
 * attempt by row id) — either way it is never sent twice here. Welcome dedupes on its
 * refKey alone (once per subscription); everything else dedupes on
 * (user, kind, ref_key, day). An app-generated reminder (deadline / last_day) is
 * refused once the person has had DAILY_REMINDER_CAP of them on their local day; a
 * nudge from another person and a welcome push are never capped.
 */
async function claimLedger(
  userId: string,
  kind: PushKind,
  refKey: string,
  day: string,
  payload: { title: string; body: string; url: string; tag: string },
): Promise<{ claim: LedgerClaim; rowId: number | null }> {
  const lookup = admin
    .from("push_log")
    .select("id, delivered, attempts, next_attempt_at")
    .eq("user_id", userId)
    .eq("kind", kind)
    .eq("ref_key", refKey);
  const { data: row, error: readError } = await (isWelcomePush(kind) ? lookup : lookup.eq("day", day))
    .order("id")
    .limit(1)
    .maybeSingle();
  if (readError) {
    console.error("send-push: push_log lookup failed", { userId, kind, code: readError.code, message: readError.message });
    return { claim: "error", rowId: null };
  }
  if (row) return { claim: "duplicate", rowId: row.id as number };

  if (isReminderKind(kind)) {
    const sentToday = await countPushesToday(userId, day);
    if (sentToday !== null && !withinDailyCap(sentToday, kind)) return { claim: "capped", rowId: null };
  }

  const { data: inserted, error } = await admin
    .from("push_log")
    .insert({ user_id: userId, kind, ref_key: refKey, day, status: "pending", payload })
    .select("id")
    .single();
  if (!error) return { claim: "claimed", rowId: inserted.id as number };
  if (error.code === "23505") return { claim: "duplicate", rowId: null };
  console.error("send-push: push_log insert failed", { userId, kind, code: error.code, message: error.message });
  return { claim: "error", rowId: null };
}

type Token = { id: number; endpoint: string; p256dh: string; auth: string; failure_count: number | null };

/** One notification per device: identical endpoints (even if stored twice) are sent once. */
function dedupeTokens(tokens: readonly Token[]): Token[] {
  const seen = new Set<string>();
  const out: Token[] = [];
  for (const token of tokens) {
    if (!token || typeof token.endpoint !== "string" || !token.endpoint) continue;
    if (seen.has(token.endpoint)) continue;
    seen.add(token.endpoint);
    out.push(token);
  }
  return out;
}

type SendResult = {
  sent: number;
  failed: number;
  removed: number;
  retryable: boolean;
  httpStatus: number | null;
  error: string;
};

/** Deliver one payload to a user's tokens; prune dead ones and record failure health. */
async function sendToTokens(payload: string, tokens: Token[], now: Date): Promise<SendResult> {
  const pushOptions = { TTL: 3600, urgency: "normal" as const };
  let sent = 0;
  let failed = 0;
  let retryable = false;
  let httpStatus: number | null = null;
  const okIds: number[] = [];
  const deadIds: number[] = [];
  const failures: TokenFailure[] = [];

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
      const token = batch[index];
      if (result.status === "fulfilled") {
        sent++;
        okIds.push(token.id);
        return;
      }
      failed++;
      const reason = result.reason as { statusCode?: number; message?: string } | undefined;
      const cls = classifyDeliveryFailure(reason?.statusCode ?? null, reason?.message ?? null);
      if (cls.dead) deadIds.push(token.id);
      if (cls.retryable) retryable = true;
      if (httpStatus === null && cls.httpStatus !== null) httpStatus = cls.httpStatus;
      const message = (reason?.message ?? String(result.reason ?? "")).trim();
      failures.push({ tokenId: token.id, httpStatus: cls.httpStatus, message: `${cls.code} ${message}`.trim() });
      if (!cls.dead) {
        console.error("send-push: delivery failed", { tokenId: token.id, status: cls.httpStatus, code: cls.code, message });
      }
    });
  }

  if (deadIds.length) {
    const { error } = await admin.from("device_tokens").delete().in("id", deadIds);
    if (error) console.error("send-push: could not remove dead tokens", { message: error.message });
  }
  if (okIds.length) {
    const { error } = await admin.from("device_tokens").update({ failure_count: 0, last_error: null }).in("id", okIds);
    if (error) console.error("send-push: could not reset token health", { message: error.message });
  }
  const dead = new Set(deadIds);
  const byId = new Map(tokens.map((t) => [t.id, t]));
  for (const failure of failures) {
    if (failure.tokenId == null || dead.has(failure.tokenId)) continue;
    const token = byId.get(failure.tokenId);
    const failureCount = (token?.failure_count ?? 0) + 1;
    const disable = shouldDisableToken(failureCount);
    const patch: Record<string, unknown> = {
      failure_count: failureCount,
      last_error: failure.message.slice(0, 300),
      last_failure_at: now.toISOString(),
    };
    if (disable) {
      patch.enabled = false;
      patch.last_error = `disabled after ${failureCount} failures: ${failure.message}`.slice(0, 300);
      console.error("send-push: disabled token after repeated failures", { tokenId: failure.tokenId, failureCount });
    }
    const { error } = await admin.from("device_tokens").update(patch).eq("id", failure.tokenId);
    if (error) console.error("send-push: could not record token failure", { tokenId: failure.tokenId, message: error.message });
  }

  return { sent, failed, removed: deadIds.length, retryable, httpStatus, error: formatDeliveryError(failures) };
}

async function finishLog(rowId: number | null, patch: Record<string, unknown>, now: Date): Promise<void> {
  if (rowId == null) return;
  const { error } = await admin
    .from("push_log")
    .update({ ...patch, updated_at: now.toISOString() })
    .eq("id", rowId);
  if (error) console.error("send-push: push_log update failed", { rowId, message: error.message });
}

/** Outcome patch for a finished attempt (shared by first sends and retries). */
function logPatch(result: SendResult, attempts: number, now: Date): Record<string, unknown> {
  if (result.sent > 0) {
    return {
      delivered: true,
      sent_at: now.toISOString(),
      status: "sent",
      attempts,
      http_status: result.httpStatus,
      error: result.error || null,
      next_attempt_at: null,
    };
  }
  const next = result.retryable ? nextRetryAt(attempts, now) : null;
  const error = result.error || (result.removed > 0 ? "all_devices_dead" : "delivery_failed");
  return {
    delivered: false,
    sent_at: null,
    status: "failed",
    attempts,
    http_status: result.httpStatus,
    error,
    next_attempt_at: next ? next.toISOString() : null,
  };
}

async function pushToUser(
  job: SendJob,
  userId: string,
  now: Date,
  options: { dryRun: boolean; claim: boolean },
): Promise<UserOutcome> {
  const [profileResult, prefsResult] = await Promise.all([
    admin.from("profiles").select("tz").eq("id", userId).maybeSingle(),
    admin.from("notification_prefs").select("nudges, deadline, last_day, quiet_hours, activity, chat").eq("user_id", userId).maybeSingle(),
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
    .select("id, endpoint, p256dh, auth, failure_count")
    .eq("user_id", userId)
    .eq("enabled", true);
  if (tokenError) {
    console.error("send-push: device_tokens lookup failed", { userId, message: tokenError.message });
    return outcome(userId, "failed", "lookup");
  }
  const tokens = dedupeTokens((tokenRows ?? []) as Token[]);
  if (!tokens.length) return outcome(userId, "skipped", "no_devices");

  const day = localDateString(now, tz);
  if (options.dryRun) return outcome(userId, "dry_run", "would_send");

  const payloadObj = buildPayload({ ...job, tag: job.tag });
  let rowId: number | null = null;
  if (options.claim) {
    const claimed = await claimLedger(userId, job.kind, job.refKey, day, payloadObj);
    if (claimed.claim === "duplicate") return outcome(userId, "skipped", "duplicate");
    if (claimed.claim === "capped") return outcome(userId, "skipped", "daily_cap");
    if (claimed.claim === "error") return outcome(userId, "failed", "ledger");
    rowId = claimed.rowId;
  }

  const result = await sendToTokens(JSON.stringify(payloadObj), tokens, now);
  if (options.claim) await finishLog(rowId, logPatch(result, 1, now), now);

  return {
    userId,
    status: result.sent > 0 ? "sent" : "failed",
    ...(result.sent > 0 && result.failed > 0 ? { reason: "partial" } : result.sent === 0 ? { reason: "delivery" } : {}),
    sent: result.sent,
    failed: result.failed,
    removed: result.removed,
  };
}

async function runDueRetries(now: Date): Promise<Response> {
  if (!ensureVapid()) return json({ error: "Push is not configured" }, 500);

  const { data: rows, error } = await admin
    .from("push_log")
    .select("id, user_id, kind, ref_key, day, attempts, payload")
    .eq("delivered", false)
    .not("next_attempt_at", "is", null)
    .lte("next_attempt_at", now.toISOString())
    .lt("attempts", MAX_PUSH_ATTEMPTS)
    .order("next_attempt_at", { ascending: true })
    .limit(RETRY_BATCH);
  if (error) {
    console.error("send-push: retry lookup failed", { message: error.message });
    return json({ ok: false, error: error.message }, 500);
  }

  let attempted = 0;
  let sent = 0;
  let failed = 0;
  let removed = 0;
  const results: { id: number; userId: string; kind: string; status: string; attempts: number; error?: string }[] = [];

  for (const row of (rows ?? []) as {
    id: number;
    user_id: string;
    kind: PushKind;
    ref_key: string;
    day: string;
    attempts: number;
    payload: { title?: unknown; body?: unknown; url?: unknown; tag?: unknown } | null;
  }[]) {
    // Optimistic claim on `attempts`: only one worker can take this attempt.
    const attemptNo = Number(row.attempts) + 1;
    const { data: claimed, error: claimError } = await admin
      .from("push_log")
      .update({ attempts: attemptNo, status: "pending", next_attempt_at: null, updated_at: now.toISOString() })
      .eq("id", row.id)
      .eq("attempts", row.attempts)
      .eq("delivered", false)
      .not("next_attempt_at", "is", null)
      .select("id");
    if (claimError || !claimed || !claimed.length) continue;
    attempted++;

    try {
      if (!row.payload) {
        await finishLog(row.id, { status: "failed", error: "missing_payload", next_attempt_at: null, attempts: attemptNo, delivered: false }, now);
        failed++;
        results.push({ id: row.id, userId: row.user_id, kind: row.kind, status: "failed", attempts: attemptNo, error: "missing_payload" });
        continue;
      }

      const [profileResult, prefsResult, tokenResult] = await Promise.all([
        admin.from("profiles").select("tz").eq("id", row.user_id).maybeSingle(),
        admin.from("notification_prefs").select("nudges, deadline, last_day, quiet_hours, activity, chat").eq("user_id", row.user_id).maybeSingle(),
        admin.from("device_tokens").select("id, endpoint, p256dh, auth, failure_count").eq("user_id", row.user_id).eq("enabled", true),
      ]);
      const prefs = prefsResult.data as Record<string, boolean | null> | null;
      const tz = (profileResult.data?.tz as string | null | undefined) ?? null;
      const column = prefColumn(row.kind);
      if (prefs && column && prefs[column] === false) {
        await finishLog(row.id, { status: "skipped", error: "pref", next_attempt_at: null, attempts: attemptNo, delivered: false }, now);
        results.push({ id: row.id, userId: row.user_id, kind: row.kind, status: "skipped", attempts: attemptNo, error: "pref" });
        continue;
      }

      const quietHoursOn = prefs ? prefs.quiet_hours !== false : true;
      if (respectsQuietHours(row.kind) && quietHoursOn && isQuietHours(now, tz)) {
        // Quiet hours started before the retry: give the attempt back and wait for morning.
        const resumeAt = nextAllowedPushAt(now, tz);
        await admin
          .from("push_log")
          .update({
            attempts: row.attempts,
            status: "failed",
            next_attempt_at: resumeAt.toISOString(),
            updated_at: now.toISOString(),
          })
          .eq("id", row.id);
        results.push({ id: row.id, userId: row.user_id, kind: row.kind, status: "deferred", attempts: row.attempts, error: "quiet" });
        continue;
      }

      const tokens = dedupeTokens((tokenResult.data ?? []) as Token[]);
      if (!tokens.length) {
        await finishLog(row.id, { status: "failed", error: "no_devices", next_attempt_at: null, attempts: attemptNo, delivered: false }, now);
        failed++;
        results.push({ id: row.id, userId: row.user_id, kind: row.kind, status: "failed", attempts: attemptNo, error: "no_devices" });
        continue;
      }

      const payload = JSON.stringify(buildPayload(row.payload));
      const result = await sendToTokens(payload, tokens, now);
      const patch = logPatch(result, attemptNo, now);
      await finishLog(row.id, patch, now);
      sent += result.sent;
      failed += result.sent === 0 ? 1 : 0;
      removed += result.removed;
      results.push({
        id: row.id,
        userId: row.user_id,
        kind: row.kind,
        status: result.sent > 0 ? "sent" : "failed",
        attempts: attemptNo,
        ...(result.error ? { error: result.error } : {}),
      });
    } catch (error) {
      const message = (error as Error)?.message ?? String(error);
      console.error("send-push: retry failed unexpectedly", { id: row.id, message });
      await finishLog(row.id, { status: "failed", error: message.slice(0, 300), attempts: attemptNo, delivered: false, next_attempt_at: null }, now);
      failed++;
      results.push({ id: row.id, userId: row.user_id, kind: row.kind, status: "failed", attempts: attemptNo, error: message.slice(0, 200) });
    }
  }

  return json({ ok: true, action: "retry_due", now: now.toISOString(), due: (rows ?? []).length, attempted, sent, failed, removed, results });
}

function readJob(body: Record<string, unknown>, internal: boolean, callerUserId: string | null): SendJob | string {
  if (!isPushKind(body.kind)) {
    return "kind must be nudge, comment, reply, like, chat, overtake, deadline, last_day or welcome";
  }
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

  const now = new Date();
  if (body.action === "retry_due") {
    if (!internal) return json({ error: "Forbidden" }, 403);
    return await runDueRetries(now);
  }

  let callerUserId: string | null = null;
  if (!internal) {
    if (!bearer) return json({ error: "Unauthorized" }, 401);
    const { data: userData, error: authError } = await admin.auth.getUser(bearer);
    if (authError || !userData?.user) return json({ error: "Unauthorized" }, 401);
    callerUserId = userData.user.id;
  }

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
