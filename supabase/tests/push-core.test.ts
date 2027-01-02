// Unit tests for supabase/functions/_shared/push-core.ts
// Run with: node --test supabase/tests/push-core.test.ts

import assert from "node:assert/strict";
import test from "node:test";

import {
  addDays,
  buildPayload,
  chatCopy,
  classifyDeliveryFailure,
  commentCopy,
  countCappedPushes,
  DAILY_REMINDER_CAP,
  daysBetween,
  formatDeliveryError,
  isPushKind,
  isQuietHours,
  isReminderKind,
  isSocialKind,
  isWelcomePush,
  likeCopy,
  MAX_PUSH_ATTEMPTS,
  MAX_TOKEN_FAILURES,
  nextAllowedPushAt,
  nextRetryAt,
  nextRetryDelayMs,
  deadlineCopy,
  lastDayCopy,
  localDateString,
  localParts,
  loggedTodayUserIds,
  nudgeCopy,
  overtakeCopy,
  planPactReminders,
  prefColumn,
  replyCopy,
  respectsQuietHours,
  safeTag,
  safeUrl,
  shouldDisableToken,
  startOfLocalDay,
  withinDailyCap,
  type MemberInfo,
  type PactInfo,
  type SetRow,
} from "../functions/_shared/push-core.ts";

const sydney = "Australia/Sydney";
const london = "Europe/London";
const newYork = "America/New_York";

test("localDateString follows the person's time zone", () => {
  const instant = new Date("2027-01-01T00:30:00Z");
  assert.equal(localDateString(instant, sydney), "2027-01-01");
  assert.equal(localDateString(instant, london), "2027-01-01");
  assert.equal(localDateString(instant, newYork), "2026-12-31");
  assert.equal(localDateString(instant, null), "2027-01-01");
});

test("localDateString falls back to UTC for an unknown time zone", () => {
  const instant = new Date("2027-01-01T23:30:00Z");
  assert.equal(localDateString(instant, "Mars/Olympus_Mons"), "2027-01-01");
  assert.equal(localDateString(instant, ""), "2027-01-01");
});

test("quiet hours are 21:00 to 08:00 local", () => {
  // Sydney in January is UTC+11, so 10:00 UTC is 21:00 there.
  assert.equal(localParts(new Date("2027-01-01T10:00:00Z"), sydney).hour, 21);
  assert.equal(isQuietHours(new Date("2027-01-01T10:00:00Z"), sydney), true);
  assert.equal(isQuietHours(new Date("2027-01-01T09:59:00Z"), sydney), false);
  assert.equal(isQuietHours(new Date("2027-01-01T20:59:00Z"), sydney), true);
  assert.equal(isQuietHours(new Date("2027-01-01T21:00:00Z"), sydney), false);
  // London in January is UTC, so the boundaries sit on the UTC hour.
  assert.equal(isQuietHours(new Date("2027-01-01T21:00:00Z"), london), true);
  assert.equal(isQuietHours(new Date("2027-01-01T20:59:00Z"), london), false);
  assert.equal(isQuietHours(new Date("2027-01-01T07:59:00Z"), london), true);
  assert.equal(isQuietHours(new Date("2027-01-01T08:00:00Z"), london), false);
  // A null time zone means the UTC clock
  assert.equal(isQuietHours(new Date("2027-01-01T21:00:00Z"), null), true);
  assert.equal(isQuietHours(new Date("2027-01-01T12:00:00Z"), null), false);
});

test("nextAllowedPushAt waits for the 08:00 local boundary", () => {
  const quiet = new Date("2027-01-01T10:30:00Z"); // 21:30 Sydney
  const allowed = nextAllowedPushAt(quiet, sydney);
  assert.equal(allowed.toISOString(), "2027-01-01T21:00:00.000Z"); // 08:00 Jan 2 Sydney
  const early = new Date("2027-01-01T19:30:00Z"); // 06:30 Sydney
  assert.equal(nextAllowedPushAt(early, sydney).toISOString(), "2027-01-01T21:00:00.000Z");
  const daytime = new Date("2027-01-01T02:00:00Z");
  assert.equal(nextAllowedPushAt(daytime, sydney), daytime);
});

test("date arithmetic crosses month and year boundaries", () => {
  assert.equal(addDays("2027-12-30", 3), "2028-01-02");
  assert.equal(addDays("2027-03-01", -1), "2027-02-28");
  assert.equal(daysBetween("2027-01-01", "2027-01-04"), 3);
  assert.equal(daysBetween("2027-01-01", "2027-01-01"), 0);
  assert.equal(daysBetween("2027-01-01", "2026-12-31"), -1);
});

test("startOfLocalDay finds the UTC instant of local midnight", () => {
  const sydneyMidnight = startOfLocalDay("2027-01-01", sydney);
  assert.equal(sydneyMidnight.toISOString(), "2026-12-31T13:00:00.000Z");
  const parts = localParts(sydneyMidnight, sydney);
  assert.deepEqual({ y: parts.year, m: parts.month, d: parts.day, h: parts.hour }, { y: 2027, m: 1, d: 1, h: 0 });

  const nyMidnight = startOfLocalDay("2027-07-04", newYork);
  assert.equal(nyMidnight.toISOString(), "2027-07-04T04:00:00.000Z");
});

test("only in-app routes are allowed as a notification url", () => {
  assert.equal(safeUrl("/#pact/abc"), "/#pact/abc");
  assert.equal(safeUrl("https://evil.example/phish"), "/");
  assert.equal(safeUrl("//evil.example"), "/");
  assert.equal(safeUrl("javascript:alert(1)"), "/");
  assert.equal(safeUrl(undefined), "/");
});

test("buildPayload clamps size and sanitises the tag", () => {
  const payload = buildPayload({
    title: "  Sam   nudged you  ",
    body: "x".repeat(500),
    url: "/#pact/1",
    tag: "deadline 4f9c/../",
  });
  assert.equal(payload.title, "Sam nudged you");
  assert.equal(payload.body.length, 240);
  assert.equal(payload.url, "/#pact/1");
  assert.equal(payload.tag, "deadline-4f9c");
  assert.equal(safeTag("", "fallback"), "fallback");
  assert.equal(buildPayload({}).title, "Pact Party");
});

test("copy stays plain and short", () => {
  const nudge = nudgeCopy("Sam", "Pushup Pact");
  assert.equal(nudge.title, "Sam nudged you");
  assert.equal(nudge.body, "Pushup Pact — you haven't logged today.");

  const streakNudge = nudgeCopy("Sam", "Pushup Pact", { streak: 5, total: 100, target: 20000, unit: "push-ups" });
  assert.equal(streakNudge.body, "Pushup Pact — you haven't logged today — your 5-day streak is on the line.");

  const goalNudge = nudgeCopy("Sam", "Pushup Pact", { streak: 0, total: 18000, target: 20000, unit: "push-ups" });
  assert.equal(goalNudge.body, "Pushup Pact — you haven't logged today — 2,000 push-ups to go.");

  const deadline = deadlineCopy("Pushup Pact", 12000, 20000, "push-ups");
  assert.equal(deadline.title, "Pushup Pact ends in 3 days");
  assert.equal(deadline.body, "You haven't logged today — 8,000 push-ups to go (12,000 of 20,000 so far).");

  const catchUp = deadlineCopy("Pushup Pact", 12000, 20000, "push-ups", 2);
  assert.equal(catchUp.title, "Pushup Pact ends in 2 days");

  const lastDay = lastDayCopy("Pushup Pact", 20000, 20000, "push-ups");
  assert.equal(lastDay.title, "Pushup Pact ends today");
  assert.equal(lastDay.body, "You haven't logged today. 20,000 of 20,000 push-ups logged — add one before the day's out.");

  const lastDayShort = lastDayCopy("Pushup Pact", 15000, 20000, "push-ups");
  assert.equal(lastDayShort.body, "You haven't logged today. 5,000 push-ups left to reach 20,000 before the day's out.");
});

test("social copy names the person, the pact and the context", () => {
  const ctx = { streak: 0, total: 12000, target: 20000, unit: "push-ups" };
  const comment = commentCopy("Sam", "Pushup Pact", "Nice work!", "40 push-ups", ctx);
  assert.equal(comment.title, "Sam commented on your 40 push-ups");
  assert.equal(comment.body, 'Pushup Pact — "Nice work!" — 12,000 of 20,000 push-ups');

  const reply = replyCopy("Sam", "Pushup Pact", "keep going", ctx);
  assert.equal(reply.title, "Sam replied on an entry");
  assert.match(reply.body, /Pushup Pact — "keep going"/);

  const like = likeCopy("Sam", "Pushup Pact", "40 push-ups", ctx);
  assert.equal(like.title, "Sam liked your 40 push-ups");
  assert.equal(like.body, "Pushup Pact — 12,000 of 20,000 push-ups");

  const chat = chatCopy("Sam", "Pushup Pact", "who's logging tonight?");
  assert.equal(chat.title, "Sam in Pushup Pact chat");
  assert.equal(chat.body, "who's logging tonight?");

  const overtake = overtakeCopy("Sam", "Pushup Pact", 1200, 1500, "push-ups");
  assert.equal(overtake.title, "Sam overtook you on the board");
  assert.equal(overtake.body, "Pushup Pact — 1,500 vs 1,200 push-ups");
});

test("prefColumn maps each kind to its notification_prefs column", () => {
  assert.equal(prefColumn("nudge"), "nudges");
  assert.equal(prefColumn("comment"), "activity");
  assert.equal(prefColumn("reply"), "activity");
  assert.equal(prefColumn("like"), "activity");
  assert.equal(prefColumn("overtake"), "activity");
  assert.equal(prefColumn("chat"), "chat");
  assert.equal(prefColumn("deadline"), "deadline");
  assert.equal(prefColumn("last_day"), "last_day");
  assert.equal(prefColumn("welcome"), null);
});

test("social kinds are recognised and the old kinds still work", () => {
  for (const kind of ["nudge", "comment", "reply", "like", "chat", "overtake"]) {
    assert.equal(isPushKind(kind), true, kind);
    assert.equal(isSocialKind(kind as never), true, kind);
  }
  assert.equal(isSocialKind("deadline"), false);
  assert.equal(isSocialKind("welcome"), false);
  assert.equal(isPushKind("reminder"), false);
});

test("a token that keeps failing is disabled after MAX_TOKEN_FAILURES", () => {
  assert.equal(MAX_TOKEN_FAILURES, 5);
  assert.equal(shouldDisableToken(1), false);
  assert.equal(shouldDisableToken(4), false);
  assert.equal(shouldDisableToken(5), true);
  assert.equal(shouldDisableToken(9), true);
  assert.equal(shouldDisableToken(Number.NaN), false);
});

test("welcome is a kind of its own, with no preference or quiet-hours gate", () => {
  assert.equal(isPushKind("welcome"), true);
  assert.equal(isPushKind("nudge"), true);
  assert.equal(isPushKind("reminder"), false);
  assert.equal(isWelcomePush("welcome"), true);
  assert.equal(isWelcomePush("nudge"), false);
  assert.equal(respectsQuietHours("welcome"), false);
  assert.equal(respectsQuietHours("deadline"), true);
  assert.equal(isReminderKind("deadline"), true);
  assert.equal(isReminderKind("last_day"), true);
  assert.equal(isReminderKind("nudge"), false);
  assert.equal(isReminderKind("welcome"), false);
});

test("at most four app-generated reminders go out per person per local day", () => {
  assert.equal(DAILY_REMINDER_CAP, 4);
  // Only the system's own reminders count: social pushes and welcome do not.
  assert.equal(countCappedPushes(["deadline", "last_day", "deadline", "last_day"]), 4);
  assert.equal(countCappedPushes(["nudge", "comment", "like", "chat", "deadline"]), 1);
  assert.equal(countCappedPushes(["nudge", "comment", "welcome"]), 0);
  assert.equal(countCappedPushes([]), 0);

  assert.equal(withinDailyCap(0, "deadline"), true);
  assert.equal(withinDailyCap(3, "last_day"), true);
  assert.equal(withinDailyCap(4, "deadline"), false);
  assert.equal(withinDailyCap(4, "last_day"), false);
  assert.equal(withinDailyCap(9, "deadline"), false);
  // Social pushes (from other people) and the welcome push are never capped.
  for (const kind of ["nudge", "comment", "reply", "like", "chat", "overtake", "welcome"] as const) {
    assert.equal(withinDailyCap(4, kind), true, kind);
    assert.equal(withinDailyCap(40, kind), true, kind);
  }
});

const pact: PactInfo = {
  id: "pact-1",
  name: "Pushup Pact",
  target: 20000,
  unit: "push-ups",
  endsOn: "2027-01-04",
  startsOn: "2026-12-20",
};

const members: MemberInfo[] = [
  { userId: "u1", tz: sydney, loggedToday: false },
  { userId: "u2", tz: sydney, loggedToday: true },
];

test("a pact ending in 3 local days reminds members who have not logged today", () => {
  // 2027-01-01 09:00 in Sydney
  const now = new Date("2026-12-31T22:00:00Z");
  const jobs = planPactReminders(pact, members, 5000, now);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].kind, "deadline");
  assert.deepEqual(jobs[0].userIds, ["u1"]);
  assert.equal(jobs[0].url, "/#home/pact-1");
  assert.equal(jobs[0].tag, "deadline-pact-1-2026-12-31-3");
  assert.equal(jobs[0].title, "Pushup Pact ends in 3 days");
});

test("a deadline reminder skipped for quiet hours still goes out at the next allowed tick", () => {
  // 22:00 Sydney Jan 1 is quiet, so send-push skips the 22:00 tick without writing a
  // push_log row. The next allowed tick is 08:05 Sydney Jan 2 — the reminder is still
  // relevant (2 days left) and still planned because nothing was logged.
  const late = new Date("2027-01-01T11:00:00Z");
  assert.equal(isQuietHours(late, sydney), true);
  const morning = new Date("2027-01-01T21:05:00Z"); // 08:05 Jan 2 Sydney
  assert.equal(isQuietHours(morning, sydney), false);
  const jobs = planPactReminders(pact, [{ userId: "u1", tz: sydney, loggedToday: false }], 5000, morning);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].kind, "deadline");
  assert.equal(jobs[0].title, "Pushup Pact ends in 2 days");
  // Once the reminder has actually been logged, later days do not send it again.
  const reminded = new Set(["u1"]);
  assert.deepEqual(
    planPactReminders(pact, [{ userId: "u1", tz: sydney, loggedToday: false }], 5000, morning, reminded),
    [],
  );
});

test("nobody who already logged today is reminded, even on the deadline day", () => {
  const now = new Date("2026-12-31T22:00:00Z");
  const allLogged: MemberInfo[] = [
    { userId: "u1", tz: sydney, loggedToday: true },
    { userId: "u2", tz: sydney, loggedToday: true },
  ];
  assert.deepEqual(planPactReminders(pact, allLogged, 5000, now), []);
  const endsToday: PactInfo = { ...pact, endsOn: "2027-01-01" };
  assert.deepEqual(planPactReminders(endsToday, allLogged, 5000, now), []);
});

test("no deadline reminder once the pact has hit its target", () => {
  const now = new Date("2026-12-31T22:00:00Z");
  assert.deepEqual(planPactReminders(pact, members, 20000, now), []);
  assert.deepEqual(planPactReminders(pact, members, 20001, now), []);
});

test("a pact ending today only reminds members with no log today", () => {
  const endsToday: PactInfo = { ...pact, endsOn: "2027-01-01" };
  const now = new Date("2026-12-31T22:00:00Z");
  const jobs = planPactReminders(endsToday, members, 5000, now);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].kind, "last_day");
  assert.deepEqual(jobs[0].userIds, ["u1"]);
  assert.equal(jobs[0].title, "Pushup Pact ends today");
});

test("eligibility is judged on each member's own calendar, not UTC", () => {
  // 2026-12-31 23:30 UTC = 2027-01-01 10:30 in Sydney, but still 2026-12-31 in New York.
  const now = new Date("2026-12-31T23:30:00Z");
  const endsOnJan4: PactInfo = { ...pact, endsOn: "2027-01-04" };
  const sydneyMember: MemberInfo = { userId: "s", tz: sydney, loggedToday: false };
  const nyMember: MemberInfo = { userId: "n", tz: newYork, loggedToday: false };

  const jobs = planPactReminders(endsOnJan4, [sydneyMember, nyMember], 0, now);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].kind, "deadline");
  assert.deepEqual(jobs[0].userIds, ["s"]);

  // The same instant against a pact ending 2027-01-03: 3 days away in New York,
  // 2 days away in Sydney — both get a reminder with the right day count.
  const endsOnJan3: PactInfo = { ...pact, endsOn: "2027-01-03" };
  const jan3Jobs = planPactReminders(endsOnJan3, [sydneyMember, nyMember], 0, now);
  assert.equal(jan3Jobs.length, 2);
  assert.deepEqual(jan3Jobs[0].userIds, ["n"]);
  assert.equal(jan3Jobs[0].title, "Pushup Pact ends in 3 days");
  assert.deepEqual(jan3Jobs[1].userIds, ["s"]);
  assert.equal(jan3Jobs[1].title, "Pushup Pact ends in 2 days");
});

test("a pact that has not started yet is never reminded", () => {
  const future: PactInfo = { ...pact, startsOn: "2027-01-04", endsOn: "2027-01-04" };
  const now = new Date("2026-12-31T22:00:00Z");
  assert.deepEqual(planPactReminders(future, members, 0, now), []);
});

test("a pact that already ended yesterday is never reminded", () => {
  const past: PactInfo = { ...pact, endsOn: "2026-12-31" };
  const now = new Date("2026-12-31T22:00:00Z");
  assert.deepEqual(planPactReminders(past, members, 0, now), []);
});

test("loggedTodayUserIds uses the member's local day", () => {
  const now = new Date("2027-01-01T02:00:00Z"); // 13:00 Jan 1 Sydney, 21:00 Dec 31 New York
  const tzByUser = new Map<string, string | null>([["s", sydney], ["n", newYork], ["u", null]]);
  const rows: SetRow[] = [
    { user_id: "s", created_at: "2026-12-31T14:00:00Z" }, // 01:00 Jan 1 Sydney -> today
    { user_id: "n", created_at: "2026-12-30T14:00:00Z" }, // 09:00 Dec 30 New York -> not today
    { user_id: "u", created_at: "2026-12-31T14:00:00Z" }, // Dec 31 UTC -> not today
  ];
  const logged = loggedTodayUserIds(rows, tzByUser, now);
  assert.equal(logged.has("s"), true);
  assert.equal(logged.has("n"), false);
  assert.equal(logged.has("u"), false);
  assert.equal(logged.has("someone-else"), false);
});

/* ---------- notification reliability: failure classification + bounded retries ---------- */

test("classifyDeliveryFailure prunes dead subscriptions and retries transient ones", () => {
  for (const status of [404, 410, 403]) {
    const cls = classifyDeliveryFailure(status, "Received unexpected response code");
    assert.equal(cls.dead, true, `HTTP ${status} is dead`);
    assert.equal(cls.retryable, false);
    assert.equal(cls.httpStatus, status);
  }
  for (const status of [429, 500, 502, 503, 504]) {
    const cls = classifyDeliveryFailure(status, "server error");
    assert.equal(cls.dead, false, `HTTP ${status} is not dead`);
    assert.equal(cls.retryable, true);
    assert.equal(cls.httpStatus, status);
    assert.equal(cls.code, `http_${status}`);
  }
  const network = classifyDeliveryFailure(null, "ETIMEDOUT");
  assert.equal(network.dead, false);
  assert.equal(network.retryable, true);
  assert.equal(network.code, "network");
  assert.equal(network.httpStatus, null);
  const badRequest = classifyDeliveryFailure(400, "bad payload");
  assert.equal(badRequest.dead, false);
  assert.equal(badRequest.retryable, false);
});

test("retry backoff is bounded and stops after MAX_PUSH_ATTEMPTS", () => {
  assert.equal(MAX_PUSH_ATTEMPTS, 3);
  assert.equal(nextRetryDelayMs(1), 2 * 60_000);
  assert.equal(nextRetryDelayMs(2), 10 * 60_000);
  assert.equal(nextRetryDelayMs(3), null);
  assert.equal(nextRetryDelayMs(4), null);
  assert.equal(nextRetryDelayMs(0), null);
  const now = new Date("2027-01-01T22:35:00Z");
  assert.equal(nextRetryAt(1, now)?.toISOString(), "2027-01-01T22:37:00.000Z");
  assert.equal(nextRetryAt(2, now)?.toISOString(), "2027-01-01T22:45:00.000Z");
  assert.equal(nextRetryAt(3, now), null);
});

test("formatDeliveryError keeps a one-line diagnostic with token and status", () => {
  const line = formatDeliveryError([
    { tokenId: 6, httpStatus: 403, message: "forbidden_403 Received unexpected response code" },
    { tokenId: 9, httpStatus: null, message: "network socket hang up" },
  ]);
  assert.match(line, /token 6: HTTP 403 forbidden_403/);
  assert.match(line, /token 9: network network socket hang up/);
  assert.equal(formatDeliveryError([]), "");
  assert.equal(formatDeliveryError([{ tokenId: null, httpStatus: 500, message: "" }]), "push: HTTP 500");
});
