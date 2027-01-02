// Pure helpers shared by the push Edge Functions. No Deno or network APIs here so
// the same file can be tested with `node --test` outside Supabase.

export type PushKind =
  | "nudge"
  | "comment"
  | "reply"
  | "like"
  | "chat"
  | "overtake"
  | "deadline"
  | "last_day"
  | "welcome";

export type SocialKind = "nudge" | "comment" | "reply" | "like" | "chat" | "overtake";

export const PUSH_KINDS: readonly PushKind[] = [
  "nudge",
  "comment",
  "reply",
  "like",
  "chat",
  "overtake",
  "deadline",
  "last_day",
  "welcome",
];

export const SOCIAL_KINDS: readonly SocialKind[] = ["nudge", "comment", "reply", "like", "chat", "overtake"];

/** The kinds the database notification trigger turns into a push. */
export const NOTIFICATION_PUSH_KINDS: readonly SocialKind[] = SOCIAL_KINDS;

/** Quiet hours are 21:00–08:00 in the recipient's own time zone. */
export const QUIET_START_HOUR = 21;
export const QUIET_END_HOUR = 8;

/** The kinds the app generates on its own; only these are capped per person per day. */
export type ReminderKind = "deadline" | "last_day";

export const REMINDER_KINDS: readonly ReminderKind[] = ["deadline", "last_day"];

/** Most app-generated reminders one person can receive in a local day, across all pacts. */
export const DAILY_REMINDER_CAP = 4;

/** Total tries for one push (the first send plus two bounded retries). */
export const MAX_PUSH_ATTEMPTS = 3;

/** Delay before the next try, indexed by the attempt number that just failed. */
export const RETRY_BACKOFF_MS: readonly number[] = [2 * 60_000, 10 * 60_000];

/** How long until attempt `attempts + 1` may run, or null when retries are spent. */
export function nextRetryDelayMs(attempts: number): number | null {
  if (!Number.isFinite(attempts) || attempts < 1 || attempts >= MAX_PUSH_ATTEMPTS) return null;
  return RETRY_BACKOFF_MS[Math.min(attempts - 1, RETRY_BACKOFF_MS.length - 1)];
}

export function nextRetryAt(attempts: number, now: Date): Date | null {
  const delay = nextRetryDelayMs(attempts);
  return delay === null ? null : new Date(now.getTime() + delay);
}

export type DeliveryFailure = {
  /** The subscription can never be delivered to again (404/410/403) — prune it. */
  dead: boolean;
  /** A later attempt could succeed (network, 429, 5xx). */
  retryable: boolean;
  code: string;
  httpStatus: number | null;
};

/** Turn a web-push rejection into a stable classification + diagnostic code. */
export function classifyDeliveryFailure(statusCode?: number | null, _message?: string | null): DeliveryFailure {
  const status = typeof statusCode === "number" && Number.isFinite(statusCode) ? statusCode : null;
  if (status === 404 || status === 410) {
    return { dead: true, retryable: false, code: `gone_${status}`, httpStatus: status };
  }
  if (status === 403) {
    // FCM returns 403 when the subscription was created with a different VAPID key
    // (or is otherwise rejected outright): it can never succeed as-is.
    return { dead: true, retryable: false, code: "forbidden_403", httpStatus: status };
  }
  if (status === null) return { dead: false, retryable: true, code: "network", httpStatus: null };
  if (status === 408 || status === 429 || status >= 500) {
    return { dead: false, retryable: true, code: `http_${status}`, httpStatus: status };
  }
  return { dead: false, retryable: false, code: `http_${status}`, httpStatus: status };
}

export type TokenFailure = { tokenId: number | null; httpStatus: number | null; message: string };

/** A one-line diagnostic stored on push_log.error (never expected to be long). */
export function formatDeliveryError(failures: readonly TokenFailure[], maxLength = 400): string {
  if (!failures.length) return "";
  const parts = failures.map((f) => {
    const where = f.tokenId != null ? `token ${f.tokenId}` : "push";
    const status = f.httpStatus != null ? `HTTP ${f.httpStatus}` : "network";
    const msg = clampText(f.message, 120);
    return msg ? `${where}: ${status} ${msg}` : `${where}: ${status}`;
  });
  return parts.join("; ").slice(0, maxLength);
}

export function isPushKind(value: unknown): value is PushKind {
  return typeof value === "string" && (PUSH_KINDS as readonly string[]).includes(value);
}

/** The one-time "thanks for turning notifications on" push; never capped. */
export function isWelcomePush(kind: PushKind): boolean {
  return kind === "welcome";
}

export function isReminderKind(kind: PushKind): kind is ReminderKind {
  return kind === "deadline" || kind === "last_day";
}

export function isSocialKind(kind: PushKind): kind is SocialKind {
  return (SOCIAL_KINDS as readonly string[]).includes(kind);
}

export type PrefColumn = "nudges" | "activity" | "chat" | "deadline" | "last_day";

/**
 * Which notification_prefs switch controls each push type. A missing column
 * value means "on". `welcome` is the self-requested confirmation that
 * notifications switched on, so no preference gates it.
 */
export function prefColumn(kind: PushKind): PrefColumn | null {
  if (kind === "welcome") return null;
  if (kind === "nudge") return "nudges";
  if (kind === "chat") return "chat";
  if (kind === "comment" || kind === "reply" || kind === "like" || kind === "overtake") return "activity";
  return kind;
}

/** Welcome is requested by the person themselves right now, so it is not held for quiet hours. */
export function respectsQuietHours(kind: PushKind): boolean {
  return kind !== "welcome";
}

/**
 * How many of a day's logged pushes count towards the cap. Only the app's own
 * reminders do: nudges (people poking people) and welcome are never capped.
 */
export function countCappedPushes(kinds: readonly string[]): number {
  let n = 0;
  for (const kind of kinds) if (kind === "deadline" || kind === "last_day") n++;
  return n;
}

/** Whether a push may still go out when `sentToday` reminders were already logged. */
export function withinDailyCap(sentToday: number, kind: PushKind, cap = DAILY_REMINDER_CAP): boolean {
  return !isReminderKind(kind) || sentToday < cap;
}

const pad = (n: number) => String(n).padStart(2, "0");

export type LocalParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
};

function formatter(tz: string): Intl.DateTimeFormat {
  const options: Intl.DateTimeFormatOptions = {
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  };
  try {
    return new Intl.DateTimeFormat("en-CA", { ...options, timeZone: tz });
  } catch {
    // Unknown or empty time zone: fall back to UTC.
    return new Intl.DateTimeFormat("en-CA", { ...options, timeZone: "UTC" });
  }
}

export function localParts(date: Date, tz?: string | null): LocalParts {
  const parts = formatter(tz || "UTC").formatToParts(date);
  const pick = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const hour = pick("hour") % 24;
  return { year: pick("year"), month: pick("month"), day: pick("day"), hour, minute: pick("minute"), second: pick("second") };
}

/** The calendar date (YYYY-MM-DD) the given instant falls on in `tz`. */
export function localDateString(date: Date, tz?: string | null): string {
  const p = localParts(date, tz);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

/** 21:00–08:00 local time is quiet unless the person turned quiet hours off. */
export function isQuietHours(date: Date, tz?: string | null): boolean {
  const { hour } = localParts(date, tz);
  return hour >= QUIET_START_HOUR || hour < QUIET_END_HOUR;
}

/** The first instant at or after `date` that is no longer quiet in `tz`. */
export function nextAllowedPushAt(date: Date, tz?: string | null): Date {
  if (!isQuietHours(date, tz)) return date;
  const { hour, minute, second } = localParts(date, tz);
  const hoursToWait = (QUIET_END_HOUR - hour + 24) % 24;
  const minutesToWait = hoursToWait * 60 - minute - second / 60;
  return new Date(date.getTime() + Math.max(60_000, Math.round(minutesToWait * 60_000)));
}

export function addDays(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  t.setUTCDate(t.getUTCDate() + days);
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

/** Whole days from `fromDate` to `toDate` (both YYYY-MM-DD). */
export function daysBetween(fromDate: string, toDate: string): number {
  const asUtc = (s: string) => {
    const [y, m, d] = s.split("-").map(Number);
    return Date.UTC(y, m - 1, d);
  };
  return Math.round((asUtc(toDate) - asUtc(fromDate)) / 86_400_000);
}

function tzOffsetMs(instant: Date, tz?: string | null): number {
  const p = localParts(instant, tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - (instant.getTime() - (instant.getTime() % 1000));
}

/** The instant (UTC) at which the given local calendar date starts in `tz`. */
export function startOfLocalDay(dateStr: string, tz?: string | null): Date {
  const [y, m, d] = dateStr.split("-").map(Number);
  const midnight = Date.UTC(y, m - 1, d);
  const first = midnight - tzOffsetMs(new Date(midnight), tz);
  const settled = midnight - tzOffsetMs(new Date(first), tz);
  return new Date(settled);
}

export function clampText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return value.replace(/\s+/g, " ").trim().slice(0, max);
}

/** Only in-app hash routes are allowed, so a notification can never open an external site. */
export function safeUrl(value: unknown): string {
  if (typeof value !== "string") return "/";
  const url = value.trim();
  if (!url.startsWith("/") || url.startsWith("//")) return "/";
  return url.slice(0, 300);
}

export function safeTag(value: unknown, fallback: string): string {
  const tag = clampText(value, 64).replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  return tag || fallback;
}

export type PushPayload = { title: string; body: string; url: string; tag: string };

export function buildPayload(input: {
  title?: unknown;
  body?: unknown;
  url?: unknown;
  tag?: unknown;
}, fallbackTag = "pactparty"): PushPayload {
  return {
    title: clampText(input.title, 120) || "Pact Party",
    body: clampText(input.body, 240),
    url: safeUrl(input.url),
    tag: safeTag(input.tag, fallbackTag),
  };
}

export function formatAmount(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(rounded);
}

export type PushCopy = { title: string; body: string };

export type SocialContext = {
  streak?: number | null;
  total?: number | null;
  target?: number | null;
  unit?: string | null;
};

function progressLine(ctx?: SocialContext): string {
  const total = Number(ctx?.total);
  const target = Number(ctx?.target);
  const unit = clampText(ctx?.unit, 20);
  if (!unit || !Number.isFinite(total) || !Number.isFinite(target) || target <= 0) return "";
  return `${formatAmount(Math.max(0, total))} of ${formatAmount(target)} ${unit}`;
}

function quotePreview(preview: unknown): string {
  const text = clampText(preview, 100);
  return text ? `"${text}"` : "";
}

function joinParts(parts: string[]): string {
  return parts.filter(Boolean).join(" — ");
}

export function nudgeCopy(actorName: string, pactName: string, ctx: SocialContext = {}): PushCopy {
  const who = clampText(actorName, 40) || "Someone";
  const pact = clampText(pactName, 60);
  const streak = Number.isFinite(ctx.streak) ? Math.max(0, Math.floor(Number(ctx.streak))) : 0;
  const remaining = Number.isFinite(ctx.total) && Number.isFinite(ctx.target)
    ? Math.max(0, Number(ctx.target) - Number(ctx.total))
    : 0;
  const unit = clampText(ctx.unit, 20);
  let detail = "you haven't logged today.";
  if (streak > 0) detail = `you haven't logged today — your ${streak}-day streak is on the line.`;
  else if (remaining > 0 && unit) detail = `you haven't logged today — ${formatAmount(remaining)} ${unit} to go.`;
  return {
    title: `${who} nudged you`,
    body: pact ? `${pact} — ${detail}` : detail.charAt(0).toUpperCase() + detail.slice(1),
  };
}

export function deadlineCopy(pactName: string, total: number, target: number, unit: string, daysAway = 3): PushCopy {
  const name = clampText(pactName, 60) || "Your pact";
  const remaining = Math.max(0, target - total);
  const u = clampText(unit, 20);
  const days = Math.max(1, Math.floor(daysAway));
  const dayLabel = `${days} ${days === 1 ? "day" : "days"}`;
  return {
    title: `${name} ends in ${dayLabel}`,
    body: remaining > 0
      ? `You haven't logged today — ${formatAmount(remaining)} ${u} to go (${formatAmount(total)} of ${formatAmount(target)} so far).`
      : `You haven't logged today — ${formatAmount(total)} of ${formatAmount(target)} ${u} logged, goal already hit.`,
  };
}

export function lastDayCopy(pactName: string, total: number, target: number, unit: string): PushCopy {
  const name = clampText(pactName, 60) || "Your pact";
  const remaining = Math.max(0, target - total);
  const u = clampText(unit, 20);
  return {
    title: `${name} ends today`,
    body: remaining > 0
      ? `You haven't logged today. ${formatAmount(remaining)} ${u} left to reach ${formatAmount(target)} before the day's out.`
      : `You haven't logged today. ${formatAmount(total)} of ${formatAmount(target)} ${u} logged — add one before the day's out.`,
  };
}

export function commentCopy(
  actorName: string,
  pactName: string,
  preview: unknown,
  entryLabel?: string | null,
  ctx?: SocialContext,
): PushCopy {
  const who = clampText(actorName, 40) || "Someone";
  const pact = clampText(pactName, 60);
  const what = clampText(entryLabel, 30);
  const quote = quotePreview(preview);
  return {
    title: what ? `${who} commented on your ${what}` : `${who} commented on your log`,
    body: joinParts([pact, quote, progressLine(ctx)]) || "Open Pact Party to reply.",
  };
}

export function replyCopy(
  actorName: string,
  pactName: string,
  preview: unknown,
  ctx?: SocialContext,
): PushCopy {
  const who = clampText(actorName, 40) || "Someone";
  const pact = clampText(pactName, 60);
  const quote = quotePreview(preview);
  return {
    title: `${who} replied on an entry`,
    body: joinParts([pact, quote, progressLine(ctx)]) || "Open Pact Party to reply.",
  };
}

export function likeCopy(
  actorName: string,
  pactName: string,
  entryLabel?: string | null,
  ctx?: SocialContext,
): PushCopy {
  const who = clampText(actorName, 40) || "Someone";
  const pact = clampText(pactName, 60);
  const what = clampText(entryLabel, 30);
  return {
    title: what ? `${who} liked your ${what}` : `${who} liked your entry`,
    body: joinParts([pact, progressLine(ctx)]) || "Nice work — keep it going.",
  };
}

export function chatCopy(actorName: string, pactName: string, preview: unknown): PushCopy {
  const who = clampText(actorName, 40) || "Someone";
  const pact = clampText(pactName, 60);
  const message = clampText(preview, 140);
  return {
    title: pact ? `${who} in ${pact} chat` : `${who} sent a chat message`,
    body: message || "New message in your pact chat.",
  };
}

export function overtakeCopy(
  actorName: string,
  pactName: string,
  myTotal: number | null | undefined,
  theirTotal: number | null | undefined,
  unit: string,
): PushCopy {
  const who = clampText(actorName, 40) || "Someone";
  const pact = clampText(pactName, 60);
  const u = clampText(unit, 20);
  const myNum = myTotal == null || (myTotal as unknown) === "" ? NaN : Number(myTotal);
  const theirNum = theirTotal == null || (theirTotal as unknown) === "" ? NaN : Number(theirTotal);
  const mine = Number.isFinite(myNum) ? formatAmount(myNum) : "";
  const theirs = Number.isFinite(theirNum) ? formatAmount(theirNum) : "";
  const score = theirs && mine ? `${theirs} vs ${mine} ${u}`.trim() : "";
  return {
    title: `${who} overtook you on the board`,
    body: joinParts([pact, score]) || "Open the board and take it back.",
  };
}

/** A token that keeps failing is disabled instead of being retried forever. */
export const MAX_TOKEN_FAILURES = 5;

export function shouldDisableToken(failureCount: number): boolean {
  return Number.isFinite(failureCount) && failureCount >= MAX_TOKEN_FAILURES;
}

export function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export type PactInfo = {
  id: string;
  name: string;
  target: number;
  unit: string;
  endsOn: string;
  startsOn: string | null;
};

export type MemberInfo = { userId: string; tz: string | null; loggedToday: boolean };

export type ReminderJob = {
  kind: "deadline" | "last_day";
  pactId: string;
  userIds: string[];
  title: string;
  body: string;
  url: string;
  tag: string;
};

/**
 * Decide who in one pact should be reminded right now, judged on each member's own
 * calendar day. A pact ending in the next three local days nudges members while the
 * pact is short of its target; a pact ending today nudges members still short.
 * Nobody who has already logged on their own local day is reminded, and
 * `alreadyReminded` (user ids who already got the 3-day reminder for this pact)
 * keeps a reminder that was skipped for quiet hours from being sent twice — a quiet
 * tick writes no ledger row, so the next allowed tick still sees them as due.
 */
export function planPactReminders(
  pact: PactInfo,
  members: readonly MemberInfo[],
  total: number,
  now: Date,
  alreadyReminded?: ReadonlySet<string>,
): ReminderJob[] {
  const byDays = new Map<number, string[]>();
  const lastDayUsers: string[] = [];
  for (const member of members) {
    const today = localDateString(now, member.tz);
    if (pact.startsOn && pact.startsOn > today) continue;
    if (member.loggedToday) continue;
    const daysAway = daysBetween(today, pact.endsOn);
    if (daysAway >= 1 && daysAway <= 3) {
      if (total < pact.target && !(alreadyReminded && alreadyReminded.has(member.userId))) {
        const list = byDays.get(daysAway);
        if (list) list.push(member.userId);
        else byDays.set(daysAway, [member.userId]);
      }
    } else if (daysAway === 0) {
      lastDayUsers.push(member.userId);
    }
  }

  const utcDay = localDateString(now, "UTC");
  const jobs: ReminderJob[] = [];
  for (const daysAway of [...byDays.keys()].sort((a, b) => b - a)) {
    const users = byDays.get(daysAway) ?? [];
    if (!users.length) continue;
    const copy = deadlineCopy(pact.name, total, pact.target, pact.unit, daysAway);
    jobs.push({
      kind: "deadline",
      pactId: pact.id,
      userIds: users,
      ...copy,
      url: `/#home/${pact.id}`,
      tag: `deadline-${pact.id}-${utcDay}-${daysAway}`,
    });
  }
  if (lastDayUsers.length) {
    const copy = lastDayCopy(pact.name, total, pact.target, pact.unit);
    jobs.push({
      kind: "last_day",
      pactId: pact.id,
      userIds: lastDayUsers,
      ...copy,
      url: `/#home/${pact.id}`,
      tag: `last_day-${pact.id}-${utcDay}`,
    });
  }
  return jobs;
}

export type SetRow = { user_id: string; created_at: string };

/** Members of one pact who already have at least one log on their own local day. */
export function loggedTodayUserIds(rows: readonly SetRow[], tzByUser: Map<string, string | null>, now: Date): Set<string> {
  const todayByUser = new Map<string, string>();
  const out = new Set<string>();
  for (const row of rows) {
    let today = todayByUser.get(row.user_id);
    if (today === undefined) {
      today = localDateString(now, tzByUser.get(row.user_id) ?? null);
      todayByUser.set(row.user_id, today);
    }
    const created = new Date(row.created_at);
    if (Number.isNaN(created.getTime())) continue;
    if (localDateString(created, tzByUser.get(row.user_id) ?? null) === today) out.add(row.user_id);
  }
  return out;
}
