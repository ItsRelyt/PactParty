/* Headless-Chrome end-to-end test for the Board period tabs.
   Zero npm dependencies: serves the repo, stubs @supabase/supabase-js with
   tests/wrapped/mock-supabase.js, drives real Chrome over CDP.
   Run: node tests/board/e2e.mjs
   Optional: BOARD_RENDERS=<dir> saves screenshots of each period. */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const OUT = process.env.BOARD_RENDERS || '';
if (OUT) fs.mkdirSync(OUT, { recursive: true });

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
].filter(Boolean);
const CHROME = CHROME_CANDIDATES.find(p => fs.existsSync(p));
if (!CHROME) { console.error('No Chrome/Edge binary found; set CHROME_PATH'); process.exit(1); }

const sleep = ms => new Promise(r => setTimeout(r, ms));
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.ico': 'image/x-icon', '.css': 'text/css', '.svg': 'image/svg+xml' };

/* ---------------- local-time window math (mirrors the app) ---------------- */
const startOfDay = d => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
const weekStart = d => { const x = startOfDay(d); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; };
const monthStart = d => { const x = startOfDay(d); x.setDate(1); return x; };
const at = (d, mins = 0) => new Date(d.getTime() + mins * 60000).toISOString();

const ME = 'u-me', SAM = 'u-sam', PRIYA = 'u-priya', P1 = 'p-board';
const TARGET = 1000;

function buildFixture(now) {
  const t0 = startOfDay(now), ws0 = weekStart(now), ms0 = monthStart(now);
  const sets = [];
  let id = 1;
  const add = (uid, reps, iso) => sets.push({ id: id++, user_id: uid, pact_id: P1, reps, note: null, created_at: iso });
  // Today: just after local midnight (a UTC-day boundary would put this in "yesterday").
  add(ME, 100, at(t0, 10));
  // Yesterday late: just before local midnight — inside this week (unless today is Monday), never today.
  add(ME, 50, at(t0, -10));
  // Start of the current week.
  add(SAM, 200, at(ws0, 5));
  // Start of the current month (may coincide with the week).
  add(SAM, 25, at(ms0, 5));
  // Long ago: only counted by All time.
  const old = new Date(now); old.setDate(old.getDate() - 40);
  add(PRIYA, 400, at(startOfDay(old), 600));
  const tables = {
    profiles: [
      { id: ME, name: 'Tyler', bio: '', avatar_url: null, created_at: '2026-01-01T00:00:00Z' },
      { id: SAM, name: 'Sam', bio: '', avatar_url: null, created_at: '2026-01-02T00:00:00Z' },
      { id: PRIYA, name: 'Priya', bio: '', avatar_url: null, created_at: '2026-01-03T00:00:00Z' }
    ],
    pacts: [{ id: P1, name: 'Board Test', activity: 'pushups', unit: 'push-ups', target: TARGET, starts_on: '2026-01-01', ends_on: '2027-12-31', is_public: false, code: 'BOARD1', icon: '💪', created_by: ME, rules_items: [], created_at: '2026-01-01T00:00:00Z' }],
    pact_members: [
      { pact_id: P1, user_id: ME, role: 'owner', joined_at: '2026-01-01T00:00:00Z', signed_at: '2026-01-01T00:00:00Z' },
      { pact_id: P1, user_id: SAM, role: 'member', joined_at: '2026-01-01T00:00:00Z', signed_at: '2026-01-01T00:00:00Z' },
      { pact_id: P1, user_id: PRIYA, role: 'member', joined_at: '2026-01-01T00:00:00Z', signed_at: '2026-01-01T00:00:00Z' }
    ],
    sets, reactions: [], comments: [], messages: [], notifications: [], pact_bans: [], admins: []
  };
  return { tables, user: { id: ME, email: 'tyler@example.com', user_metadata: { name: 'Tyler', tutorial: 'done' } }, wrappedMissing: true, wrappedWrites: [], rpcs: [] };
}

function expected(now, fixture) {
  const t0 = startOfDay(now), ws0 = weekStart(now), ms0 = monthStart(now);
  const windows = { today: d => d >= t0, week: d => d >= ws0, month: d => d >= ms0, all: () => true };
  const sets = fixture.tables.sets;
  const out = {};
  for (const k of Object.keys(windows)) {
    const by = {};
    let total = 0;
    for (const s of sets) { if (!windows[k](new Date(s.created_at))) continue; by[s.user_id] = (by[s.user_id] || 0) + s.reps; total += s.reps; }
    out[k] = { by, total, pct: (Math.min(100, total / TARGET * 100)).toFixed(1) };
  }
  return out;
}

/* ---------------- static server + CDP ---------------- */
function startServer() {
  return new Promise(resolve => {
    const srv = http.createServer((req, res) => {
      let u = decodeURIComponent(req.url.split('?')[0]);
      if (u === '/config.js') { res.writeHead(200, { 'Content-Type': MIME['.js'] }); res.end("window.PACT_CONFIG={supabaseUrl:'http://127.0.0.1:1/mock',supabaseAnonKey:'mock-anon-key',vapidPublicKey:''};"); return; }
      if (u === '/js/vendor/supabase.min.js') { res.writeHead(200, { 'Content-Type': MIME['.js'], 'Cache-Control': 'no-store' }); res.end(fs.readFileSync(path.join(ROOT, 'tests/wrapped/mock-supabase.js'), 'utf8')); return; }
      if (u === '/') u = '/index.html';
      const fp = path.join(ROOT, u);
      if (!fp.startsWith(ROOT) || !fs.existsSync(fp) || fs.statSync(fp).isDirectory()) { res.writeHead(404); res.end('not found'); return; }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(fp)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      fs.createReadStream(fp).pipe(res);
    });
    srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port }));
  });
}
async function launchChrome() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-chrome-'));
  const proc = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--mute-audio', '--remote-debugging-port=0', '--user-data-dir=' + dir, 'about:blank'], { stdio: ['ignore', 'pipe', 'pipe'] });
  const portFile = path.join(dir, 'DevToolsActivePort');
  for (let i = 0; i < 300; i++) {
    if (fs.existsSync(portFile)) { const port = +fs.readFileSync(portFile, 'utf8').split('\n')[0]; if (port) return { proc, dir, port }; }
    await sleep(100);
  }
  throw new Error('Chrome did not start');
}
class CDP {
  constructor(u) { this.wsUrl = u; this.id = 0; this.pending = new Map(); this.handlers = new Map(); }
  connect() {
    return new Promise((res, rej) => {
      this.ws = new WebSocket(this.wsUrl);
      this.ws.onopen = () => res(this);
      this.ws.onerror = e => rej(new Error('ws error ' + (e && e.message)));
      this.ws.onmessage = ev => {
        const m = JSON.parse(ev.data);
        if (m.id && this.pending.has(m.id)) { const { resolve, reject } = this.pending.get(m.id); this.pending.delete(m.id); m.error ? reject(new Error(m.error.message)) : resolve(m.result); }
        else if (m.method) (this.handlers.get(m.method) || []).forEach(h => { try { h(m.params); } catch (e) {} });
      };
    });
  }
  send(method, params = {}) { const id = ++this.id; return new Promise((res, rej) => { this.pending.set(id, { resolve: res, reject: rej }); this.ws.send(JSON.stringify({ id, method, params })); }); }
  on(method, fn) { const a = this.handlers.get(method) || []; a.push(fn); this.handlers.set(method, a); }
}

const results = [];
function check(name, cond, detail) {
  results.push({ name, ok: !!cond });
  console.log((cond ? '  ✔ ' : '  ✖ ') + name + (cond || detail === undefined ? '' : '  — ' + detail));
}

async function main() {
  const now = new Date();
  const fx = buildFixture(now);
  const exp = expected(now, fx);
  const { srv, port } = await startServer();
  const base = `http://127.0.0.1:${port}`;
  const { proc, port: cdpPort } = await launchChrome();
  const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
  const cdp = await new CDP(targets.find(t => t.type === 'page').webSocketDebuggerUrl).connect();
  await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Network.enable');
  await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*supabase.min.js*', requestStage: 'Request' }] });
  const mockSrc = fs.readFileSync(path.join(ROOT, 'tests/wrapped/mock-supabase.js'), 'utf8');
  cdp.on('Fetch.requestPaused', p => { cdp.send('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'application/javascript' }], body: Buffer.from(mockSrc).toString('base64') }).catch(() => {}); });
  const errors = [];
  cdp.on('Runtime.exceptionThrown', p => errors.push('exception: ' + (p.exceptionDetails.exception && p.exceptionDetails.exception.description || p.exceptionDetails.text)));
  cdp.on('Runtime.consoleAPICalled', p => { if (p.type === 'error') errors.push('console.error: ' + p.args.map(a => a.value || a.description || '').join(' ')); });

  const ev = async expression => {
    const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error('eval failed: ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text));
    return r.result.value;
  };
  const waitFor = async (expr, timeout = 9000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) { try { if (await ev(`!!(${expr})`)) return true; } catch (e) {} await sleep(90); }
    throw new Error('waitFor timeout: ' + expr);
  };
  const shot = async name => { if (!OUT) return; const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(OUT, name), Buffer.from(data, 'base64')); };

  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__MOCK=${JSON.stringify(fx)};localStorage.setItem('pp-pact',${JSON.stringify(P1)});(function(){var mm=window.matchMedia.bind(window);window.matchMedia=function(q){if(/display-mode:\\s*(standalone|window-controls-overlay|minimal-ui)/.test(q))return{matches:true,media:q,addEventListener:function(){},removeEventListener:function(){},addListener:function(){},removeListener:function(){}};return mm(q);};})();` });
  await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cdp.send('Page.navigate', { url: base + '/?t=' + Date.now() + '#board' });
  await waitFor(`window.PACT_APP && window.PACT_APP.me && document.querySelector('#main .seg')`);

  const read = () => ev(`(()=>{
    const q=s=>document.querySelector(s), qa=s=>[...document.querySelectorAll(s)];
    const ranks=qa('#main .rank').map(r=>({
      text:r.innerText.replace(/\\s+/g,' ').trim(),
      href:r.getAttribute('href')
    }));
    const cards=qa('#main .bgrid .card');
    const share=cards[1], chart=cards[2];
    return {
      on:q('#main .seg button.on')?.textContent||'',
      selected:qa('#main .seg button').map(b=>b.getAttribute('aria-selected')),
      winbar:q('#main .winbar')?.innerText.replace(/\\s+/g,' ').trim()||'',
      ranks,
      sharePill:share?.querySelector('.pill')?.textContent||'',
      shareSub:share?.querySelector('.bsub')?.textContent||'',
      legend:qa('#main .legend > div').map(d=>d.innerText.replace(/\\s+/g,' ').trim()),
      shareEmpty:!!share?.querySelector('.empty'),
      chartPill:chart?.querySelector('.pill')?.textContent||'',
      ranksEmpty:!!q('#main .ranks .empty')
    };
  })()`);

  const clickWin = async w => { await ev(`document.querySelector('#main [data-win="${w}"]').click()`); await sleep(220); };

  console.log('\nBoard period tabs — reads scoped to the chosen window');
  const first = await read();
  check('defaults to Today', first.on === 'Today' && first.selected[0] === 'true', JSON.stringify(first.selected));

  const WIN5 = ['today', 'week', 'month', 'all'];
  const seen = {};
  for (const w of WIN5) {
    await clickWin(w);
    const got = await read();
    seen[w] = got;
    const want = exp[w];
    const names = { [ME]: 'Tyler', [SAM]: 'Sam', [PRIYA]: 'Priya' };
    const ranked = Object.entries(want.by).sort((a, b) => b[1] - a[1]);
    const okRanks = got.ranks.length === ranked.length && ranked.every(([id, v], i) => {
      const row = got.ranks[i];
      return row && row.text.includes(names[id]) && row.text.includes(v.toLocaleString(undefined, { maximumFractionDigits: 2 })) && row.href === '#u/' + id;
    });
    check(`${w}: ranking matches sets in window`, okRanks, `got ${JSON.stringify(got.ranks.map(r => r.text))} want ${JSON.stringify(ranked)}`);
    check(`${w}: share-of-goal % matches window total (${want.pct}%)`, got.sharePill.trim() === want.pct + '%', `got "${got.sharePill}"`);
    const wantLegend = ranked.map(([id, v]) => `${names[id]} ${(v / TARGET * 100).toFixed(1)}%`);
    check(`${w}: legend matches window`, JSON.stringify(got.legend) === JSON.stringify(wantLegend), `got ${JSON.stringify(got.legend)} want ${JSON.stringify(wantLegend)}`);
    const FULL = { today: 'Today', week: 'This week', month: 'This month', all: 'All time' };
    check(`${w}: share card shows the window`, got.shareSub.startsWith(FULL[w]), `got "${got.shareSub}"`);
    check(`${w}: caption names the window and a date`, got.winbar && got.winbar.length > 4, `got "${got.winbar}"`);
    check(`${w}: chart total does not change with the period`, got.chartPill === first.chartPill, `got "${got.chartPill}"`);
    await shot(`period-${w}.png`);
  }

  const fmtNum = n => n.toLocaleString(undefined, { maximumFractionDigits: 2 });
  check('Today excludes yesterday evening (local midnight boundary)', seen.today.ranks.length === 1 && seen.today.ranks[0].text.includes('Tyler') && seen.today.ranks[0].text.includes(fmtNum(exp.today.by[ME])), JSON.stringify(seen.today.ranks));
  check('All time includes the 40-day-old entry', seen.all.ranks.some(r => r.text.includes('Priya') && r.text.includes('400')), JSON.stringify(seen.all.ranks));
  check('Today and All time show different totals', seen.today.ranks[0]?.text !== seen.all.ranks[0]?.text, `${seen.today.ranks[0]?.text} vs ${seen.all.ranks[0]?.text}`);

  // Searching a member filters the ranking list only — the goal share stays the whole window's.
  await clickWin('all');
  const beforeSearch = await read();
  await ev(`(()=>{const i=document.querySelector('#boardSearch'); i.value='sam'; i.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await sleep(350);
  const afterSearch = await read();
  check('search narrows the ranking list', afterSearch.ranks.length === 1 && afterSearch.ranks[0].text.includes('Sam'), JSON.stringify(afterSearch.ranks));
  check('search does not change Share of goal', afterSearch.sharePill === beforeSearch.sharePill && JSON.stringify(afterSearch.legend) === JSON.stringify(beforeSearch.legend), `${beforeSearch.sharePill} → ${afterSearch.sharePill}`);
  await ev(`document.querySelector('[data-clearq="board"]')?.click()`);
  await sleep(250);

  // The empty state must name the period, not say "this window".
  await ev(`window.PACT_APP.S.sets.forEach(s=>{ if(new Date(s.created_at)>=new Date(new Date().setHours(0,0,0,0))) s.created_at='2020-01-01T00:00:00.000Z'; }); window.PACT_APP.view;`);
  await clickWin('today');
  const emptyToday = await read();
  check('empty Today state says "today"', emptyToday.ranksEmpty && (await ev(`document.querySelector('#main .ranks .empty p')?.textContent||''`)).toLowerCase().includes('today'), await ev(`document.querySelector('#main .ranks .empty p')?.textContent||''`));

  check('no uncaught page errors', errors.length === 0, errors.slice(0, 3).join(' | '));

  const failed = results.filter(r => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  proc.kill(); srv.close();
  process.exit(failed.length ? 1 : 0);
}

main().catch(e => { console.error(e); process.exit(1); });
