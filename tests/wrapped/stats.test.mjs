// Pact Wrapped stats maths. Run: node --test tests/wrapped/
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const W = require('../../js/wrapped-stats.js');
const { numToISO } = W.helpers;

const names = new Map([['u1', 'Alice'], ['u2', 'Bob'], ['u3', 'Cara']]);
const pact = { id: 'p1', name: 'Pushup Party', unit: 'push-ups', target: 600, starts_on: '2026-03-01', ends_on: '2026-03-10', activity: 'pushups' };
const members = [{ pact_id: 'p1', user_id: 'u1' }, { pact_id: 'p1', user_id: 'u2' }, { pact_id: 'p1', user_id: 'u3' }];

function s(id, uid, reps, ts, note) {
  return { id, user_id: uid, pact_id: 'p1', reps, note: note || null, created_at: ts };
}
function baseSets() {
  return [
    s(1, 'u1', 20, '2026-03-01T09:00:00', 'slow start'),
    s(2, 'u1', 40, '2026-03-02T21:30:00', 'sore legs'),
    s(3, 'u1', 40, '2026-03-03T21:00:00', 'sore again'),
    s(4, 'u1', 60, '2026-03-04T20:30:00', 'big push'),
    s(5, 'u1', 20, '2026-03-08T22:10:00', 'sore end'),
    s(6, 'u1', 80, '2026-03-10T23:05:00', 'sore finish'),
    s(7, 'u2', 50, '2026-03-01T08:00:00'),
    s(8, 'u2', 60, '2026-03-02T18:00:00'),
    s(9, 'u2', 70, '2026-03-03T18:00:00'),
    s(10, 'u2', 30, '2026-03-10T18:00:00'),
    s(11, 'u3', 10, '2026-03-02T12:00:00'),
    s(12, 'u3', 90, '2026-03-05T12:00:00', 'ok'),
    s(13, 'u3', 100, '2026-03-06T12:00:00'),
    s(14, 'u3', 120, '2026-03-09T12:00:00')
  ];
}
function richInput() {
  return {
    pact, meId: 'u1', members, names,
    sets: baseSets(),
    reactions: [
      { set_id: 4, user_id: 'u2' }, { set_id: 6, user_id: 'u2' }, { set_id: 6, user_id: 'u3' },
      { set_id: 12, user_id: 'u1' }
    ],
    comments: [
      { id: 1, set_id: 6, user_id: 'u2', body: 'huge' }, { id: 2, set_id: 6, user_id: 'u3', body: 'nice' },
      { id: 3, set_id: 12, user_id: 'u1', body: 'strong' }
    ],
    notifications: [
      { id: 1, user_id: 'u1', kind: 'nudge', pact_id: 'p1', actor_id: 'u2', created_at: '2026-03-05T10:00:00' },
      { id: 2, user_id: 'u1', kind: 'nudge', pact_id: 'other', actor_id: 'u3', created_at: '2026-03-06T10:00:00' },
      { id: 3, user_id: 'u1', kind: 'comment', pact_id: 'p1', actor_id: 'u2', created_at: '2026-03-06T10:00:00' }
    ]
  };
}

test('personal totals, days, streaks and gaps', () => {
  const r = W.compute(richInput());
  const me = r.me, p = r.pact;
  assert.equal(me.total, 260);
  assert.equal(me.entries, 6);
  assert.equal(me.activeDays, 6);
  assert.equal(Number(me.avgPerSession.toFixed(2)), 43.33);
  assert.deepEqual(me.bestDay, { day: W.helpers.dayNum('2026-03-10'), total: 80, entries: 1, pactDayTotal: 110, pactDayShare: 80 / 110, dayShare: 80 / 260 });
  assert.equal(me.longestStreak.days, 4);
  assert.equal(numToISO(me.longestStreak.start), '2026-03-01');
  assert.equal(numToISO(me.longestStreak.end), '2026-03-04');
  assert.equal(me.longestGap.days, 3);
  assert.equal(numToISO(me.longestGap.from), '2026-03-04');
  assert.equal(numToISO(me.longestGap.to), '2026-03-08');
  assert.equal(me.bestEntry.reps, 80);
  assert.equal(p.days, 10);
  assert.equal(p.crew, 3);
  assert.equal(p.total, 790);
  assert.equal(p.entries, 14);
  assert.equal(p.goalHit, true);
  assert.equal(Number(p.goalPct.toFixed(3)), 1.317);
});

test('target days: hit vs missed against the fair daily share', () => {
  const r = W.compute(richInput());
  assert.equal(r.me.dailyShare, 20);
  assert.equal(r.me.hitDays, 6);
  assert.equal(r.me.missedDays, 4);
});

test('rhythm: favourite weekday, hour, late night, weekend share', () => {
  const r = W.compute(richInput());
  assert.equal(r.me.weekday.index, 1, 'Tuesday wins the tie on total');
  assert.equal(r.me.weekday.count, 2);
  assert.equal(r.me.weekday.total, 120);
  assert.deepEqual(r.me.weekday.byCount, [1, 2, 1, 0, 0, 0, 2]);
  assert.equal(r.me.hour.index, 21);
  assert.equal(r.me.hour.count, 2);
  assert.equal(r.me.lateCount, 2);
  assert.equal(Number(r.me.lateShare.toFixed(3)), 0.333);
  assert.equal(Math.round(r.me.weekendShare * 1000) / 1000, 0.154);
});

test('notes: most-used word ignores filler and single hits', () => {
  const r = W.compute(richInput());
  assert.deepEqual(r.me.word, { word: 'sore', count: 4 });
  assert.equal(r.me.noteCount, 6);
  const noWord = W.compute({ ...richInput(), sets: baseSets().map(x => ({ ...x, note: null })) });
  assert.equal(noWord.me.word, null);
  assert.equal(noWord.me.noteCount, 0);
});

test('best week and final week share', () => {
  const r = W.compute(richInput());
  assert.equal(r.me.bestWeek.total, 160);
  assert.equal(numToISO(r.me.bestWeek.start), '2026-03-02');
  assert.equal(r.me.finalWeek.total, 160);
  assert.equal(r.me.finalWeek.days, 7);
  assert.equal(Number(r.me.finalWeek.expected.toFixed(2)), 0.7);
});

test('rank, overtakes and being overtaken', () => {
  const r = W.compute(richInput());
  assert.equal(r.me.rank, 2);
  assert.equal(r.me.of, 3);
  assert.equal(r.me.startRank, 2);
  assert.equal(r.me.rankChange, 0);
  assert.equal(r.me.peak.rank, 2);
  assert.equal(r.me.daysAtOne, 0);
  assert.equal(r.me.overtake.userId, 'u2');
  assert.equal(numToISO(r.me.overtake.day), '2026-03-10');
  assert.equal(r.me.passedBy.userId, 'u3');
  assert.equal(numToISO(r.me.passedBy.day), '2026-03-06');
  assert.deepEqual(r.pact.ranking.map(x => [x.id, x.total]), [['u3', 320], ['u1', 260], ['u2', 210]]);
  assert.equal(Number(r.me.shareOfPact.toFixed(4)), Math.round(260 / 790 * 10000) / 10000);
});

test('social: reactions, comments, nudges for this pact only', () => {
  const r = W.compute(richInput());
  assert.equal(r.me.reactionsReceived, 3);
  assert.equal(r.me.reactionsGiven, 1);
  assert.deepEqual(r.me.topAdmirer, { userId: 'u2', count: 2 });
  assert.deepEqual(r.me.mostLiked, { reps: 80, day: W.helpers.dayNum('2026-03-10'), count: 2 });
  assert.equal(r.me.commentsReceived, 2);
  assert.equal(r.me.commentsGiven, 1);
  assert.equal(r.me.nudgesReceived, 1);
  assert.equal(r.me.nudgeFrom, 'u2');
});

test('surprises are ranked and use real numbers', () => {
  const r = W.compute(richInput());
  const keys = r.me.surprises.map(x => x.key);
  assert.equal(keys[0], 'lastday');
  assert.ok(keys.includes('word'));
  assert.ok(keys.includes('gap'));
  assert.ok(keys.includes('overtake'));
  assert.ok(!keys.includes('latenight'), 'only 2 late logs');
  assert.ok(!keys.includes('weekend'));
  for (let i = 1; i < r.me.surprises.length; i++) assert.ok(r.me.surprises[i - 1].score >= r.me.surprises[i].score);
});

test('tied best days resolve to the earliest day', () => {
  const sets = [
    s(1, 'u1', 50, '2026-03-02T10:00:00'), s(2, 'u1', 50, '2026-03-05T10:00:00'), s(3, 'u1', 10, '2026-03-06T10:00:00')
  ];
  const r = W.compute({ pact, meId: 'u1', members: [{ user_id: 'u1' }], sets });
  assert.equal(numToISO(r.me.bestDay.day), '2026-03-02');
  assert.equal(r.me.bestDay.total, 50);
});

test('single-member pact has no movement stats', () => {
  const r = W.compute({ pact, meId: 'u1', members: [{ user_id: 'u1' }], sets: baseSets().filter(x => x.user_id === 'u1') });
  assert.equal(r.pact.crew, 1);
  assert.equal(r.me.rank, 1);
  assert.equal(r.me.of, 1);
  assert.equal(r.me.startRank, null);
  assert.equal(r.me.overtake, null);
  assert.equal(r.me.passedBy, null);
  assert.equal(r.me.shareOfPact, 1);
});

test('zero logs: nothing crashes, everything is zero or null', () => {
  const r = W.compute({ pact, meId: 'u1', members, sets: [], reactions: [], comments: [], notifications: [] });
  assert.equal(r.me.total, 0);
  assert.equal(r.me.entries, 0);
  assert.equal(r.me.activeDays, 0);
  assert.equal(r.me.bestDay, null);
  assert.equal(r.me.bestEntry, null);
  assert.equal(r.me.longestStreak.days, 0);
  assert.equal(r.me.longestGap.days, 0);
  assert.equal(r.me.word, null);
  assert.equal(r.me.bestWeek, null);
  assert.equal(r.me.hitDays, 0);
  assert.equal(r.me.missedDays, 10);
  assert.equal(r.me.rank, 1);
  assert.equal(r.me.shareOfPact, 0);
  assert.equal(r.me.surprises.length, 0);
  assert.equal(r.pact.total, 0);
  assert.equal(r.pact.goalHit, false);
  assert.equal(r.me.mostLiked, null);
  assert.equal(r.me.topAdmirer, null);
});

test('pact window filters stray logs and honours a missing start date', () => {
  const sets = baseSets().concat([s(90, 'u1', 999, '2026-02-27T10:00:00'), s(91, 'u1', 999, '2026-03-11T10:00:00')]);
  const r = W.compute({ pact, meId: 'u1', members, names, sets });
  assert.equal(r.me.total, 260);
  assert.equal(r.pact.total, 790);
  const nostart = W.compute({ pact: { ...pact, starts_on: null }, meId: 'u1', members, names, sets: baseSets() });
  assert.equal(nostart.pact.days, 10);
  assert.equal(numToISO(nostart.pact.startNum), '2026-03-01');
});

test('weekend warrior and night owl surprises fire when the data says so', () => {
  const sets = [
    s(1, 'u1', 30, '2026-03-07T23:10:00'), s(2, 'u1', 30, '2026-03-08T22:00:00'),
    s(3, 'u1', 30, '2026-03-01T23:30:00'), s(4, 'u1', 30, '2026-03-02T23:40:00'),
    s(5, 'u1', 30, '2026-03-09T23:20:00'), s(6, 'u1', 30, '2026-03-10T22:20:00')
  ];
  const r = W.compute({ pact, meId: 'u1', members: [{ user_id: 'u1' }], sets });
  const keys = r.me.surprises.map(x => x.key);
  assert.ok(keys.includes('weekend'));
  assert.ok(keys.includes('latenight'));
  assert.equal(Math.round(r.me.weekendShare * 100), 50);
  assert.equal(r.me.lateCount, 6);
});
