/* Pact Wrapped stats engine.
   Pure functions over one pact's data: no DOM, no fetch. The app calls compute() once when the
   recap opens; tests call it directly in Node. Every number is derived from the rows passed in. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PactWrapped = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const DAY = 86400000;
  const WD_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const WD_LONG = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const STOP = new Set(('about above after again against all also and any are as at be because been before being below between both but by can could did do does doing done down during each few for from further had has have having her here hers herself him himself his how into its itself just like more most much must my myself no nor not now off once only or other our ours ourselves out over own same she should so some such than that their theirs them themselves then there these they this those through to too under until up very was we were what when where which while who whom why will with would you your yours yourself yourselves got get gets going really still even back lot bit little make made im ive dont thats didint didnt wasnt isnt wont cant thats some thing things today one two three time times day days').split(/\s+/));

  function r2(n) { return Math.round((Number(n) || 0) * 100) / 100; }
  function parseDay(s) {
    if (s instanceof Date) { const x = new Date(s); x.setHours(0, 0, 0, 0); return x; }
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || ''));
    if (!m) return null;
    return new Date(+m[1], +m[2] - 1, +m[3]);
  }
  function dayNum(d) {
    const x = new Date(d);
    return Math.round(Date.UTC(x.getFullYear(), x.getMonth(), x.getDate()) / DAY);
  }
  function dateOfNum(n) {
    const x = new Date(n * DAY);
    return new Date(x.getUTCFullYear(), x.getUTCMonth(), x.getUTCDate());
  }
  function weekdayOfNum(n) { return (new Date(n * DAY).getUTCDay() + 6) % 7; }
  function numToISO(n) {
    const d = dateOfNum(n);
    const p = v => String(v).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }
  function nf(n) { return Number(n || 0).toLocaleString(undefined, { maximumFractionDigits: 2 }); }
  function dateShort(n) { return dateOfNum(n).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); }

  function compute(inp) {
    inp = inp || {};
    const pact = inp.pact || {};
    const meId = inp.meId || null;
    const names = inp.names || new Map();
    const nameOf = id => {
      if (names instanceof Map) return names.get(id) || 'Someone';
      return (names && names[id]) || 'Someone';
    };
    const unit = pact.unit || 'units';
    const target = Number(pact.target) || 0;

    const rawSets = (inp.sets || [])
      .filter(s => s && s.created_at != null && isFinite(new Date(s.created_at).getTime()))
      .map(s => {
        const d = new Date(s.created_at);
        return { id: s.id, userId: s.user_id, reps: Number(s.reps) || 0, note: s.note || '', t: d.getTime(), day: dayNum(d), hour: d.getHours() };
      })
      .sort((a, b) => a.t - b.t || (a.id > b.id ? 1 : a.id < b.id ? -1 : 0));

    const endDate = parseDay(pact.ends_on) || new Date();
    const endNum = dayNum(endDate);
    let startNum = parseDay(pact.starts_on) ? dayNum(parseDay(pact.starts_on)) : null;
    if (startNum === null) startNum = rawSets.length ? Math.min(...rawSets.map(s => s.day)) : endNum;
    if (startNum > endNum) startNum = endNum;
    const pactDays = endNum - startNum + 1;
    const sets = rawSets.filter(s => s.day >= startNum && s.day <= endNum);

    const memberIds = new Set();
    (inp.members || []).forEach(m => { if (m && m.user_id) memberIds.add(m.user_id); });
    sets.forEach(s => memberIds.add(s.userId));
    if (meId) memberIds.add(meId);
    const crew = Math.max(1, memberIds.size);

    const totals = new Map(), entryCount = new Map();
    sets.forEach(s => {
      totals.set(s.userId, (totals.get(s.userId) || 0) + s.reps);
      entryCount.set(s.userId, (entryCount.get(s.userId) || 0) + 1);
    });
    const ranking = [...memberIds].map(id => ({ id, total: r2(totals.get(id) || 0), entries: entryCount.get(id) || 0 }))
      .sort((a, b) => b.total - a.total || b.entries - a.entries || String(a.id).localeCompare(String(b.id)));

    const pactTotal = r2(sets.reduce((a, s) => a + s.reps, 0));
    const goalPct = target > 0 ? pactTotal / target : null;

    let bestPactDay = null;
    {
      const pd = new Map();
      sets.forEach(s => pd.set(s.day, (pd.get(s.day) || 0) + s.reps));
      [...pd.keys()].sort((a, b) => a - b).forEach(d => {
        const v = r2(pd.get(d));
        if (!bestPactDay || v > bestPactDay.total) bestPactDay = { day: d, total: v };
      });
    }

    /* ----- me ----- */
    const mine = sets.filter(s => s.userId === meId);
    const total = r2(mine.reduce((a, s) => a + s.reps, 0));
    const entries = mine.length;

    const byDay = new Map();
    mine.forEach(s => {
      const d = byDay.get(s.day) || { total: 0, entries: 0 };
      d.total += s.reps; d.entries++;
      byDay.set(s.day, d);
    });
    const activeDayNums = [...byDay.keys()].sort((a, b) => a - b);
    const activeDays = activeDayNums.length;

    let bestDay = null;
    activeDayNums.forEach(d => {
      const v = byDay.get(d);
      v.total = r2(v.total);
      if (!bestDay || v.total > bestDay.total) bestDay = { day: d, total: v.total, entries: v.entries };
    });
    if (bestDay) {
      const dayAll = sets.filter(s => s.day === bestDay.day).reduce((a, s) => a + s.reps, 0);
      bestDay.pactDayTotal = r2(dayAll);
      bestDay.pactDayShare = dayAll > 0 ? bestDay.total / dayAll : 0;
      bestDay.dayShare = total > 0 ? bestDay.total / total : 0;
    }

    let bestEntry = null;
    mine.forEach(s => { if (!bestEntry || s.reps > bestEntry.reps) bestEntry = { reps: s.reps, day: s.day, hour: s.hour }; });
    const avgPerSession = entries ? total / entries : 0;

    let streak = { days: 0, start: null, end: null };
    for (let i = 0; i < activeDayNums.length; i++) {
      let j = i;
      while (j + 1 < activeDayNums.length && activeDayNums[j + 1] === activeDayNums[j] + 1) j++;
      const len = j - i + 1;
      if (len > streak.days) streak = { days: len, start: activeDayNums[i], end: activeDayNums[j] };
      i = j;
    }

    let gap = { days: 0, from: null, to: null };
    for (let i = 1; i < activeDayNums.length; i++) {
      const g = activeDayNums[i] - activeDayNums[i - 1] - 1;
      if (g > gap.days) gap = { days: g, from: activeDayNums[i - 1], to: activeDayNums[i] };
    }

    const dailyShare = target > 0 ? target / pactDays / crew : 0;
    let hitDays = 0;
    if (dailyShare > 0) activeDayNums.forEach(d => { if (r2(byDay.get(d).total) >= r2(dailyShare) - 1e-9) hitDays++; });
    else hitDays = activeDays;
    const missedDays = Math.max(0, pactDays - hitDays);
    const marks = [];
    for (let d = startNum; d <= endNum; d++) {
      const v = byDay.get(d);
      const t = r2(v ? v.total : 0);
      marks.push({ day: d, total: t, hit: t > 0 && (dailyShare > 0 ? t >= r2(dailyShare) - 1e-9 : true) });
    }

    const wdTotal = Array(7).fill(0), wdCount = Array(7).fill(0);
    mine.forEach(s => { const w = weekdayOfNum(s.day); wdTotal[w] += s.reps; wdCount[w]++; });
    let bestWd = 0;
    for (let w = 1; w < 7; w++) {
      if (wdCount[w] > wdCount[bestWd] || (wdCount[w] === wdCount[bestWd] && wdTotal[w] > wdTotal[bestWd])) bestWd = w;
    }

    const hrCount = Array(24).fill(0);
    mine.forEach(s => hrCount[s.hour]++);
    let bestHour = 0;
    for (let h = 1; h < 24; h++) if (hrCount[h] > hrCount[bestHour]) bestHour = h;
    const lateCount = mine.filter(s => s.hour >= 22 || s.hour < 4).length;
    const lateShare = entries ? lateCount / entries : 0;

    const weekendTotal = r2(wdTotal[5] + wdTotal[6]);
    const weekendShare = total > 0 ? weekendTotal / total : 0;

    const notes = mine.filter(s => s.note && String(s.note).trim());
    const wordCounts = new Map();
    notes.forEach(s => {
      String(s.note).toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).forEach(w => {
        if (w.length < 3 || /^\d+$/.test(w) || STOP.has(w)) return;
        wordCounts.set(w, (wordCounts.get(w) || 0) + 1);
      });
    });
    let word = null;
    wordCounts.forEach((c, w) => {
      if (!word || c > word.count || (c === word.count && w < word.word)) word = { word: w, count: c };
    });
    if (word && word.count < 2) word = null;

    const weekTotals = new Map();
    mine.forEach(s => {
      const ws = s.day - weekdayOfNum(s.day);
      weekTotals.set(ws, (weekTotals.get(ws) || 0) + s.reps);
    });
    let bestWeek = null;
    [...weekTotals.keys()].sort((a, b) => a - b).forEach(ws => {
      const v = r2(weekTotals.get(ws));
      if (!bestWeek || v > bestWeek.total) bestWeek = { start: ws, total: v };
    });
    if (bestWeek) bestWeek.share = total > 0 ? bestWeek.total / total : 0;

    const fwFrom = Math.max(startNum, endNum - 6);
    const fwDays = endNum - fwFrom + 1;
    const finalWeekTotal = r2(mine.filter(s => s.day >= fwFrom).reduce((a, s) => a + s.reps, 0));
    const finalWeekShare = total > 0 ? finalWeekTotal / total : 0;
    const finalWeekExpected = fwDays / pactDays;

    /* ----- rank + movement ----- */
    let rank = null;
    if (meId) rank = 1 + ranking.filter(r => r.id !== meId && r.total > r2(totals.get(meId) || 0)).length;
    let startRank = null, rankChange = 0, peak = { rank: null, day: null }, daysAtOne = 0, overtake = null, passedBy = null;
    if (crew > 1 && entries > 0 && sets.length) {
      const each = new Map([...memberIds].map(id => [id, 0]));
      const byDaySets = new Map();
      sets.forEach(s => { const a = byDaySets.get(s.day) || []; a.push(s); byDaySets.set(s.day, a); });
      const dayKeys = [...byDaySets.keys()].sort((a, b) => a - b);
      for (const d of dayKeys) {
        const prevMy = each.get(meId) || 0;
        const prev = new Map(each);
        byDaySets.get(d).forEach(s => each.set(s.userId, (each.get(s.userId) || 0) + s.reps));
        const myNow = each.get(meId) || 0;
        if (myNow <= 0) continue;
        const rk = 1 + [...memberIds].filter(id => id !== meId && (each.get(id) || 0) > myNow).length;
        if (startRank === null) startRank = rk;
        if (peak.rank === null || rk < peak.rank) peak = { rank: rk, day: d };
        if (rk === 1) daysAtOne++;
        let bestOv = null, bestPb = null;
        for (const id of memberIds) {
          if (id === meId) continue;
          const rNow = each.get(id) || 0, rPrev = prev.get(id) || 0;
          if (rPrev > 0 && prevMy <= rPrev && myNow > rNow) { if (!bestOv || rNow > bestOv.total) bestOv = { userId: id, day: d, total: rNow }; }
          if (prevMy > 0 && rPrev <= prevMy && rNow > myNow) { if (!bestPb || rNow > bestPb.total) bestPb = { userId: id, day: d, total: rNow }; }
        }
        if (bestOv) overtake = { userId: bestOv.userId, day: bestOv.day };
        if (bestPb) passedBy = { userId: bestPb.userId, day: bestPb.day };
      }
      rankChange = startRank !== null && rank !== null ? startRank - rank : 0;
    }

    const shareOfPact = pactTotal > 0 ? total / pactTotal : 0;

    /* ----- crew love ----- */
    const setIds = new Set(sets.map(s => s.id));
    const setOwner = new Map(sets.map(s => [s.id, s.userId]));
    const rx = (inp.reactions || []).filter(r => r && setIds.has(r.set_id));
    const rxRecv = rx.filter(r => setOwner.get(r.set_id) === meId && r.user_id !== meId);
    const rxGiven = rx.filter(r => r.user_id === meId);
    const admirerCount = new Map();
    rxRecv.forEach(r => admirerCount.set(r.user_id, (admirerCount.get(r.user_id) || 0) + 1));
    let topAdmirer = null;
    admirerCount.forEach((c, id) => { if (!topAdmirer || c > topAdmirer.count) topAdmirer = { userId: id, count: c }; });
    const likedBySet = new Map();
    rxRecv.forEach(r => likedBySet.set(r.set_id, (likedBySet.get(r.set_id) || 0) + 1));
    let mostLiked = null;
    mine.forEach(s => {
      const c = likedBySet.get(s.id) || 0;
      if (c > 0 && (!mostLiked || c > mostLiked.count)) mostLiked = { reps: s.reps, day: s.day, count: c };
    });

    const cms = (inp.comments || []).filter(c => c && setIds.has(c.set_id));
    const commentsReceived = cms.filter(c => setOwner.get(c.set_id) === meId).length;
    const commentsGiven = cms.filter(c => c.user_id === meId).length;

    const nudgeRows = (inp.notifications || []).filter(n => n && n.kind === 'nudge' && n.pact_id === pact.id && n.user_id === meId);
    const nudgesReceived = nudgeRows.length;
    let nudgeFrom = null;
    if (nudgesReceived) {
      const sorted = nudgeRows.slice().sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
      nudgeFrom = sorted[sorted.length - 1].actor_id || null;
    }

    /* ----- surprises ----- */
    const surprises = [];
    const add = (key, score, title, sub) => surprises.push({ key, score, title, sub });
    if (bestDay && bestDay.day === endNum && pactDays >= 3 && entries >= 3) {
      add('lastday', 82, 'You saved your biggest day for the very last day', nf(bestDay.total) + ' ' + unit + ' on ' + dateShort(bestDay.day));
    }
    if (total > 0 && fwDays < pactDays && finalWeekTotal > 0 && finalWeekShare >= Math.max(0.3, finalWeekExpected * 1.9)) {
      add('finalweek', 58 + (finalWeekShare / finalWeekExpected) * 6,
        Math.round(finalWeekShare * 100) + '% of your total came in the last ' + fwDays + ' days',
        nf(finalWeekTotal) + ' ' + unit + ' — ' + (finalWeekShare / finalWeekExpected).toFixed(1) + '× your usual pace');
    }
    if (total > 0 && weekendShare >= 0.5 && entries >= 4) {
      add('weekend', 68 + weekendShare * 20, Math.round(weekendShare * 100) + '% of your total was logged on weekends', 'Saturday and Sunday did the heavy lifting');
    } else if (total > 0 && weekendShare <= 0.08 && entries >= 6 && weekendTotal === 0) {
      add('weekend0', 64, 'You never touched a weekend', Math.round((1 - weekendShare) * 100) + '% of your total was Monday to Friday');
    }
    if (lateCount >= 3 && lateShare >= 0.3) {
      add('latenight', 72 + lateShare * 20, 'Night owl: ' + Math.round(lateShare * 100) + '% of your entries landed after 10pm', lateCount + ' late-night logs');
    }
    if (bestDay && entries >= 4 && total > 0 && bestDay.total / total >= 0.3) {
      add('oneday', 54 + (bestDay.total / total) * 40, 'One day did ' + Math.round(bestDay.total / total * 100) + '% of your total', dateShort(bestDay.day) + ': ' + nf(bestDay.total) + ' ' + unit);
    }
    if (gap.days >= 3) {
      add('gap', 50 + Math.min(gap.days, 10) * 2, 'Your longest disappearing act: ' + gap.days + ' days', 'You bounced back on ' + dateShort(gap.to));
    }
    if (word && word.count >= 3) {
      add('word', 55 + Math.min(word.count, 10) * 2, 'You wrote “' + word.word + '” in ' + word.count + ' notes', 'Your most-used note word');
    }
    if (bestEntry && entries >= 3 && avgPerSession > 0 && bestEntry.reps >= avgPerSession * 3) {
      add('singlebig', 52 + bestEntry.reps / avgPerSession, 'One entry was ' + (bestEntry.reps / avgPerSession).toFixed(1) + '× your average', nf(bestEntry.reps) + ' ' + unit + ' in a single log');
    }
    if (topAdmirer && topAdmirer.count >= 3) {
      add('admirer', 46 + topAdmirer.count * 2, nameOf(topAdmirer.userId) + ' reacted to your logs ' + topAdmirer.count + ' times', 'Your loudest hype fan');
    }
    if (overtake) {
      add('overtake', 60, 'You overtook ' + nameOf(overtake.userId) + ' on ' + dateShort(overtake.day), 'You passed them on the way to #' + rank);
    }
    if (streak.days >= 5) {
      add('streak', 40 + streak.days, streak.days + ' days in a row without a miss', dateShort(streak.start) + ' – ' + dateShort(streak.end));
    }
    surprises.sort((a, b) => b.score - a.score);

    return {
      me: {
        id: meId, name: nameOf(meId),
        total, entries, activeDays, avgPerSession,
        bestDay, bestEntry, longestStreak: streak, longestGap: gap,
        dailyShare, hitDays, missedDays, marks,
        weekday: { index: bestWd, count: wdCount[bestWd], total: r2(wdTotal[bestWd]), byCount: wdCount.slice(), byTotal: wdTotal.map(r2) },
        hour: { index: bestHour, count: hrCount[bestHour], byCount: hrCount.slice() },
        lateCount, lateShare, weekendTotal, weekendShare,
        word, noteCount: notes.length, bestWeek, finalWeek: { total: finalWeekTotal, share: finalWeekShare, expected: finalWeekExpected, days: fwDays },
        rank, of: crew, startRank, rankChange, peak, daysAtOne, overtake, passedBy,
        shareOfPact,
        reactionsReceived: rxRecv.length, reactionsGiven: rxGiven.length, topAdmirer, mostLiked,
        commentsReceived, commentsGiven, nudgesReceived, nudgeFrom,
        surprises
      },
      pact: {
        id: pact.id, name: pact.name || '', unit,
        startNum, endNum, days: pactDays, crew,
        total: pactTotal, entries: sets.length, target, goalPct, goalHit: goalPct !== null && goalPct >= 1,
        activeDays: new Set(sets.map(s => s.day)).size,
        avgPerMember: pactTotal / crew,
        bestDay: bestPactDay, ranking, memberIds: [...memberIds]
      }
    };
  }

  return {
    compute,
    helpers: { parseDay, dayNum, dateOfNum, weekdayOfNum, numToISO, dateShort, nf },
    WD_SHORT, WD_LONG
  };
});
