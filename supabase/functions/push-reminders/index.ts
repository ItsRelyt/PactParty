// push-reminders — hourly planner for the two deadline pushes.
//
//   * a pact ending in 3 days (on the member's own calendar) while it is short of target
//   * a pact ending today for members with no log today
//
// It decides who is due, then hands each pact's group to send-push, which owns the
// preference check, quiet hours (21:00–08:00 local), the push_log dedupe and the cap of
// four app-generated reminders per person per local day (nudges from other people,
// comments, likes, chat and the welcome push are never capped). A run that lands inside
// someone's quiet hours writes no ledger row, so the next hourly run re-plans and sends
// the reminder as soon as their local morning starts. Safe to run as often as you like.
//
// Caller: the pg_cron job (or a manual curl) with `x-webhook-secret: $PUSH_WEBHOOK_SECRET`.
// Dry run: POST {"dryRun": true} or ?dryRun=1 — reports what would go out and sends nothing.

import { createClient } from "npm:@supabase/supabase-js@2";

import {
  addDays,
  chunk,
  localDateString,
  loggedTodayUserIds,
  planPactReminders,
  type PactInfo,
  type ReminderJob,
  type SetRow,
} from "../_shared/push-core.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const WEBHOOK_SECRET = Deno.env.get("PUSH_WEBHOOK_SECRET") ?? "";

const PAGE = 200;
const SET_PAGE = 1000;
const MAX_PAGES = 60;
const LOG_LOOKBACK_MS = 48 * 3600 * 1000;
// Any deadline reminder logged for a pact in the last five days counts as sent.
const REMINDER_LOOKBACK_MS = 5 * 24 * 3600 * 1000;
// A local calendar day differs from the UTC date by at most one day in either direction,
// so the pacts that can be "3 days away" or "ending today" for anyone lie in this window.
const ENDS_ON_OFFSETS = [-1, 0, 1, 2, 3, 4];

const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const CORS_HEADERS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, apikey, content-type, x-client-info, x-webhook-secret",
  "access-control-allow-methods": "POST, GET, OPTIONS",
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

function isAuthorised(req: Request): boolean {
  if (!WEBHOOK_SECRET) return false;
  const header = (req.headers.get("x-webhook-secret") ?? "").trim();
  const auth = req.headers.get("authorization") ?? "";
  const bearer = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
  return safeEqual(header, WEBHOOK_SECRET) || safeEqual(bearer, WEBHOOK_SECRET);
}

type PactRow = {
  id: string;
  name: string;
  target: number;
  unit: string;
  ends_on: string;
  starts_on: string | null;
};

async function loadCandidatePacts(dates: string[]): Promise<PactRow[]> {
  const out: PactRow[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const from = page * PAGE;
    const { data, error } = await admin
      .from("pacts")
      .select("id, name, target, unit, ends_on, starts_on")
      .in("ends_on", dates)
      .order("id")
      .range(from, from + PAGE - 1);
    if (error) throw new Error(`pacts: ${error.message}`);
    const rows = (data ?? []) as PactRow[];
    out.push(...rows);
    if (rows.length < PAGE) break;
  }
  return out;
}

async function loadMembers(pactIds: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  for (const ids of chunk(pactIds, 50)) {
    for (let page = 0; page < MAX_PAGES; page++) {
      const from = page * PAGE;
      const { data, error } = await admin
        .from("pact_members")
        .select("pact_id, user_id")
        .in("pact_id", ids)
        .order("pact_id")
        .order("user_id")
        .range(from, from + PAGE - 1);
      if (error) throw new Error(`pact_members: ${error.message}`);
      const rows = (data ?? []) as { pact_id: string; user_id: string }[];
      for (const row of rows) {
        const list = out.get(row.pact_id);
        if (list) list.push(row.user_id);
        else out.set(row.pact_id, [row.user_id]);
      }
      if (rows.length < PAGE) break;
    }
  }
  return out;
}

async function loadTimezones(userIds: string[]): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  for (const ids of chunk(userIds, 100)) {
    const { data, error } = await admin.from("profiles").select("id, tz").in("id", ids);
    if (error) throw new Error(`profiles: ${error.message}`);
    for (const row of (data ?? []) as { id: string; tz: string | null }[]) out.set(row.id, row.tz);
  }
  return out;
}

/** Users who already have a deadline reminder logged for one of these pacts. */
async function loadRecentDeadlineReminders(
  pactIds: string[],
  since: Date,
): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  for (const ids of chunk(pactIds, 50)) {
    const { data, error } = await admin
      .from("push_log")
      .select("ref_key, user_id")
      .eq("kind", "deadline")
      .in("ref_key", ids)
      .gte("created_at", since.toISOString());
    if (error) throw new Error(`push_log: ${error.message}`);
    for (const row of (data ?? []) as { ref_key: string; user_id: string }[]) {
      let set = out.get(row.ref_key);
      if (!set) {
        set = new Set<string>();
        out.set(row.ref_key, set);
      }
      set.add(row.user_id);
    }
  }
  return out;
}

type SetData = { totals: Map<string, number>; recentByPact: Map<string, SetRow[]> };

async function loadSets(pactIds: string[], recentSince: Date): Promise<SetData> {
  const totals = new Map<string, number>();
  const recentByPact = new Map<string, SetRow[]>();
  for (const ids of chunk(pactIds, 50)) {
    for (let page = 0; page < MAX_PAGES; page++) {
      const from = page * SET_PAGE;
      const { data, error } = await admin
        .from("sets")
        .select("pact_id, user_id, reps, created_at")
        .in("pact_id", ids)
        .order("pact_id")
        .order("id")
        .range(from, from + SET_PAGE - 1);
      if (error) throw new Error(`sets: ${error.message}`);
      const rows = (data ?? []) as { pact_id: string; user_id: string; reps: number; created_at: string }[];
      for (const row of rows) {
        totals.set(row.pact_id, (totals.get(row.pact_id) ?? 0) + Number(row.reps));
        if (new Date(row.created_at).getTime() >= recentSince.getTime()) {
          const list = recentByPact.get(row.pact_id);
          const entry: SetRow = { user_id: row.user_id, created_at: row.created_at };
          if (list) list.push(entry);
          else recentByPact.set(row.pact_id, [entry]);
        }
      }
      if (rows.length < SET_PAGE) break;
    }
  }
  return { totals, recentByPact };
}

type SendPushResponse = {
  ok?: boolean;
  sent?: number;
  failed?: number;
  removed?: number;
  skipped?: Record<string, number>;
  error?: string;
};

async function dispatch(job: ReminderJob, dryRun: boolean): Promise<SendPushResponse> {
  const response = await fetch(`${SUPABASE_URL}/functions/v1/send-push`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-webhook-secret": WEBHOOK_SECRET },
    body: JSON.stringify({
      kind: job.kind,
      userIds: job.userIds,
      title: job.title,
      body: job.body,
      url: job.url,
      refKey: job.pactId,
      tag: job.tag,
      dryRun,
    }),
  });
  const data = await response.json().catch(() => null) as SendPushResponse | null;
  if (!response.ok || !data) {
    throw new Error(`send-push ${response.status}: ${data?.error ?? "no response"}`);
  }
  return data;
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_HEADERS });
  if (req.method !== "POST" && req.method !== "GET") return json({ error: "Method not allowed" }, 405);
  if (!isAuthorised(req)) return json({ error: "Unauthorized" }, 401);

  let body: Record<string, unknown> = {};
  if (req.method === "POST") {
    try {
      const parsed = await req.json();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
    } catch {
      body = {};
    }
  }
  const url = new URL(req.url);
  const flag = url.searchParams.get("dryRun");
  const dryRun = body.dryRun === true || flag === "1" || flag === "true";

  const now = new Date();
  const utcToday = localDateString(now, "UTC");
  const endsOnDates = ENDS_ON_OFFSETS.map((offset) => addDays(utcToday, offset));

  try {
    const pacts = await loadCandidatePacts(endsOnDates);
    const pactIds = pacts.map((p) => p.id);
    const jobs: ReminderJob[] = [];

    if (pactIds.length) {
      const members = await loadMembers(pactIds);
      const userIds = [...new Set([...members.values()].flat())];
      const tzByUser = await loadTimezones(userIds);
      const { totals, recentByPact } = await loadSets(pactIds, new Date(now.getTime() - LOG_LOOKBACK_MS));
      const recentDeadlines = await loadRecentDeadlineReminders(pactIds, new Date(now.getTime() - REMINDER_LOOKBACK_MS));

      for (const pact of pacts) {
        const memberIds = members.get(pact.id) ?? [];
        if (!memberIds.length) continue;
        const info: PactInfo = {
          id: pact.id,
          name: pact.name,
          target: Number(pact.target),
          unit: pact.unit,
          endsOn: pact.ends_on,
          startsOn: pact.starts_on,
        };
        const logged = loggedTodayUserIds(recentByPact.get(pact.id) ?? [], tzByUser, now);
        const memberInfo = memberIds.map((userId) => ({
          userId,
          tz: tzByUser.get(userId) ?? null,
          loggedToday: logged.has(userId),
        }));
        jobs.push(...planPactReminders(
          info,
          memberInfo,
          totals.get(pact.id) ?? 0,
          now,
          recentDeadlines.get(pact.id),
        ));
      }
    }

    const summary = {
      ok: true,
      dryRun,
      now: now.toISOString(),
      utcToday,
      candidatePacts: pacts.length,
      jobs: jobs.length,
      users: jobs.reduce((n, job) => n + job.userIds.length, 0),
      sent: 0,
      failed: 0,
      removed: 0,
      skipped: { pref: 0, quiet: 0, duplicate: 0, no_devices: 0, daily_cap: 0 } as Record<string, number>,
      planned: [] as { kind: string; pactId: string; title: string; body: string; users: number }[],
      errors: [] as string[],
    };

    for (const job of jobs) {
      if (dryRun) {
        summary.planned.push({ kind: job.kind, pactId: job.pactId, title: job.title, body: job.body, users: job.userIds.length });
        continue;
      }
      try {
        const result = await dispatch(job, false);
        summary.sent += result.sent ?? 0;
        summary.failed += result.failed ?? 0;
        summary.removed += result.removed ?? 0;
        for (const [key, value] of Object.entries(result.skipped ?? {})) {
          summary.skipped[key] = (summary.skipped[key] ?? 0) + value;
        }
      } catch (error) {
        const message = (error as Error)?.message ?? String(error);
        console.error("push-reminders: dispatch failed", { pactId: job.pactId, kind: job.kind, message });
        summary.errors.push(`${job.kind} ${job.pactId}: ${message}`);
        summary.failed++;
      }
    }

    return json(summary);
  } catch (error) {
    const message = (error as Error)?.message ?? String(error);
    console.error("push-reminders: failed", { message });
    return json({ ok: false, error: message }, 500);
  }
});
