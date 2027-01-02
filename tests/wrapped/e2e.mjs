/* Headless-Chrome end-to-end harness for Pact Recap.
   Zero npm dependencies: starts a static server for the repo, stubs the Supabase CDN with
   tests/wrapped/mock-supabase.js, drives real Chrome over CDP, and screenshots the slides.
   Run: node tests/wrapped/e2e.mjs
   Screenshots land in ~/.capy/artifacts/captain-pactparty/renders/PACT-13 (override WRAPPED_RENDERS). */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const WP = require('../../js/wrapped-stats.js');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const OUT = process.env.WRAPPED_RENDERS || path.join(os.homedir(), '.capy', 'artifacts', 'captain-pactparty', 'renders', 'PACT-13');
fs.mkdirSync(OUT, { recursive: true });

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

/* ---------------- fixture ---------------- */
const ME = 'u-me', SAM = 'u-sam', PRIYA = 'u-priya', JACK = 'u-jack';
const P1 = 'p-holiday', P2 = 'p-running', P3 = 'p-solo';
const T = (day, hm) => `2026-12-${String(day).padStart(2, '0')}T${hm}:00`;

function makeFixture(extra = {}) {
  const tables = {
    profiles: [
      { id: ME, name: 'Tyler', bio: '', avatar_url: null, tz: null, created_at: '2026-01-01T00:00:00Z' },
      { id: SAM, name: 'Sam', bio: '', avatar_url: null, tz: null, created_at: '2026-01-02T00:00:00Z' },
      { id: PRIYA, name: 'Priya', bio: '', avatar_url: null, tz: null, created_at: '2026-01-03T00:00:00Z' },
      { id: JACK, name: 'Jack', bio: '', avatar_url: null, tz: null, created_at: '2026-01-04T00:00:00Z' }
    ],
    pacts: [
      { id: P1, name: 'Holiday Push-up Party', activity: 'pushups', unit: 'push-ups', target: 10000, starts_on: '2026-12-01', ends_on: '2026-12-24', is_public: false, code: 'PUSH01', icon: '💪', owner_id: ME, rules_items: [{ t: 'Log within 24 hours', d: 'Keep it honest' }, { t: 'No zero days', d: '' }], created_at: '2026-10-01T00:00:00Z' },
      { id: P2, name: 'January Running Club', activity: 'running', unit: 'km', target: 200, starts_on: '2027-01-01', ends_on: '2027-01-31', is_public: true, code: 'RUN001', icon: '🏃', owner_id: ME, rules_items: [], created_at: '2026-12-30T00:00:00Z' },
      { id: P3, name: 'Solo Study Sprint', activity: 'study', unit: 'hours', target: 40, starts_on: '2026-11-01', ends_on: '2026-11-14', is_public: false, code: 'SOLO01', icon: '📖', owner_id: ME, rules_items: [], created_at: '2026-11-20T00:00:00Z' }
    ],
    pact_members: [
      { pact_id: P1, user_id: ME, role: 'owner', joined_at: '2026-11-01T00:00:00Z', signed_at: '2026-11-01T10:00:00Z' },
      { pact_id: P1, user_id: SAM, role: 'member', joined_at: '2026-11-02T00:00:00Z', signed_at: '2026-11-02T10:00:00Z' },
      { pact_id: P1, user_id: PRIYA, role: 'member', joined_at: '2026-11-03T00:00:00Z', signed_at: null },
      { pact_id: P1, user_id: JACK, role: 'member', joined_at: '2026-11-04T00:00:00Z', signed_at: null },
      { pact_id: P2, user_id: ME, role: 'owner', joined_at: '2026-12-30T00:00:00Z', signed_at: null },
      { pact_id: P2, user_id: SAM, role: 'member', joined_at: '2026-12-30T10:00:00Z', signed_at: null },
      { pact_id: P3, user_id: ME, role: 'owner', joined_at: '2026-10-30T00:00:00Z', signed_at: null }
    ],
    sets: [], reactions: [], comments: [], messages: [], notifications: [], bans: [], admins: [], wrapped_views: []
  };
  let sid = 1;
  const add = (uid, pact, reps, ts, note) => { const row = { id: sid++, user_id: uid, pact_id: pact, reps, note: note || null, created_at: ts }; tables.sets.push(row); return row.id; };
  const mine = {};
  const myP1 = [
    [1, '09:10', 40, 'sore already'], [2, '21:30', 60, 'sore legs'], [3, '21:05', 50, 'sore again'], [4, '20:40', 80, 'sore but strong'],
    [7, '22:10', 30, 'back at it'], [8, '21:20', 70, 'sore'], [9, '23:05', 100, 'big one'], [10, '21:15', 60, 'sore'],
    [11, '19:50', 45, 'tired'], [12, '12:00', 55, 'tired'], [15, '22:30', 65, 'late session'], [16, '21:10', 50, 'sore'],
    [17, '21:00', 75, 'pushing'], [18, '20:30', 40, 'tired'], [21, '22:15', 90, 'monster set'], [22, '21:25', 55, 'sore'],
    [23, '23:40', 100, 'one more'], [24, '08:05', 110, 'final day push']
  ];
  myP1.forEach(([d, hm, reps, note]) => { (mine.p1 = mine.p1 || []).push(add(ME, P1, reps, T(d, hm), note)); });
  const samP1 = [[1, '08:00', 100], [2, '08:00', 80], [3, '08:00', 90], [5, '08:00', 60], [6, '08:00', 70], [8, '08:00', 110], [10, '08:00', 80], [12, '08:00', 90], [15, '08:00', 70], [18, '08:00', 60], [21, '08:00', 90], [23, '08:00', 50]];
  const sam = samP1.map(([d, hm, r]) => add(SAM, P1, r, T(d, hm)));
  const priyaP1 = [[4, '07:30', 120], [9, '07:30', 100], [11, '07:30', 110], [13, '07:30', 90], [16, '07:30', 100], [19, '07:30', 130], [22, '07:30', 140], [24, '07:30', 150]];
  const priya = priyaP1.map(([d, hm, r]) => add(PRIYA, P1, r, T(d, hm)));
  const jackP1 = [[2, '19:00', 30], [3, '19:00', 40], [6, '19:00', 50], [7, '19:00', 35], [9, '19:00', 45], [14, '19:00', 60], [17, '19:00', 55], [20, '19:00', 40], [23, '19:00', 70]];
  jackP1.forEach(([d, hm, r]) => add(JACK, P1, r, T(d, hm)));
  add(ME, P2, 5, '2027-01-01T09:00:00');
  add(SAM, P2, 8, '2027-01-01T09:05:00');

  let rid = 1, cid = 1, mid = 1, nid = 1;
  mine.p1.forEach((setId, i) => {
    if (i % 2 === 0) tables.reactions.push({ set_id: setId, user_id: SAM });
    if (i % 3 === 0) tables.reactions.push({ set_id: setId, user_id: PRIYA });
    if (i % 5 === 0) tables.reactions.push({ set_id: setId, user_id: JACK });
  });
  tables.reactions.push({ set_id: sam[3], user_id: ME });
  tables.comments.push({ id: cid++, set_id: mine.p1[16], user_id: SAM, body: 'Huge finish!', created_at: '2026-12-24T09:00:00' });
  tables.comments.push({ id: cid++, set_id: mine.p1[16], user_id: PRIYA, body: 'What a send-off', created_at: '2026-12-24T09:30:00' });
  tables.comments.push({ id: cid++, set_id: sam[2], user_id: ME, body: 'Monster', created_at: '2026-12-03T09:00:00' });
  tables.messages.push({ id: mid++, user_id: ME, pact_id: P1, body: 'Final week — let’s finish strong', created_at: '2026-12-21T09:00:00' });
  tables.messages.push({ id: mid++, user_id: SAM, pact_id: P1, body: 'Did my last set early', created_at: '2026-12-23T09:00:00' });
  tables.notifications.push({ id: nid++, user_id: ME, kind: 'nudge', pact_id: P1, actor_id: SAM, set_id: null, preview: null, meta: null, created_at: '2026-12-06T10:00:00' });
  tables.notifications.push({ id: nid++, user_id: ME, kind: 'nudge', pact_id: P1, actor_id: PRIYA, set_id: null, preview: null, meta: null, created_at: '2026-12-14T10:00:00' });
  tables.notifications.push({ id: nid++, user_id: ME, kind: 'nudge', pact_id: P2, actor_id: SAM, set_id: null, preview: null, meta: null, created_at: '2026-12-30T10:00:00' });

  Object.assign(tables, { profiles: tables.profiles, pacts: tables.pacts, pact_members: tables.pact_members, sets: tables.sets, reactions: tables.reactions, comments: tables.comments, messages: tables.messages, notifications: tables.notifications, bans: [], admins: [], wrapped_views: [] });
  return { tables: tables, user: { id: ME, email: 'tyler@example.com', user_metadata: { name: 'Tyler', tutorial: 'done' } }, wrappedMissing: false, wrappedWrites: [], rpcs: [], ...extra, _ids: { mine: mine.p1, sam, priya }, _sets: tables.sets };
}

function expectedStats(fx) {
  const p = fx.tables.pacts.find(x => x.id === P1);
  return WP.compute({
    pact: p, meId: ME,
    members: fx.tables.pact_members.filter(m => m.pact_id === P1),
    sets: fx.tables.sets.filter(s => s.pact_id === P1),
    reactions: fx.tables.reactions, comments: fx.tables.comments,
    messages: fx.tables.messages.filter(m => m.pact_id === P1),
    notifications: fx.tables.notifications,
    names: new Map(fx.tables.profiles.map(x => [x.id, x.name]))
  });
}

/* ---------------- tiny CDP client ---------------- */
class CDP {
  constructor(wsUrl) { this.wsUrl = wsUrl; this.id = 0; this.pending = new Map(); this.handlers = new Map(); }
  connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.wsUrl);
      this.ws.onopen = () => resolve(this);
      this.ws.onerror = e => reject(new Error('ws error ' + (e && e.message)));
      this.ws.onmessage = ev => {
        const msg = JSON.parse(ev.data);
        if (msg.id && this.pending.has(msg.id)) {
          const { resolve: res, reject: rej } = this.pending.get(msg.id); this.pending.delete(msg.id);
          if (msg.error) rej(new Error(msg.error.message || JSON.stringify(msg.error))); else res(msg.result);
        } else if (msg.method) {
          const hs = this.handlers.get(msg.method) || [];
          hs.forEach(h => { try { h(msg.params); } catch (e) { console.error('handler', msg.method, e); } });
        }
      };
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((res, rej) => { this.pending.set(id, { resolve: res, reject: rej }); this.ws.send(JSON.stringify({ id, method, params })); });
  }
  on(method, fn) { const a = this.handlers.get(method) || []; a.push(fn); this.handlers.set(method, a); }
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---------------- static server ---------------- */
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.ico': 'image/x-icon', '.css': 'text/css', '.svg': 'image/svg+xml' };
function startServer() {
  return new Promise(resolve => {
    const srv = http.createServer((req, res) => {
      let u = decodeURIComponent(req.url.split('?')[0]);
      if (u === '/config.js') {
        res.writeHead(200, { 'Content-Type': MIME['.js'] });
        res.end("window.PACT_CONFIG={supabaseUrl:'http://127.0.0.1:1/mock',supabaseAnonKey:'mock-anon-key',vapidPublicKey:''};");
        return;
      }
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

/* ---------------- chrome ---------------- */
async function launchChrome() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wrapped-chrome-'));
  const proc = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--mute-audio', '--remote-debugging-port=0', '--user-data-dir=' + dir, 'about:blank'], { stdio: ['ignore', 'pipe', 'pipe'] });
  let errBuf = ''; proc.stderr.on('data', d => { errBuf += d; });
  const portFile = path.join(dir, 'DevToolsActivePort');
  for (let i = 0; i < 300; i++) {
    if (fs.existsSync(portFile)) {
      const txt = fs.readFileSync(portFile, 'utf8').split('\n');
      const port = +txt[0];
      if (port) return { proc, dir, port };
    }
    await sleep(100);
  }
  throw new Error('Chrome did not start: ' + errBuf.slice(0, 500));
}

/* ---------------- test body ---------------- */
const results = [];
function check(name, cond, detail) {
  results.push({ name, ok: !!cond, detail: detail === undefined ? '' : String(detail) });
  console.log((cond ? '  ✔ ' : '  ✖ ') + name + (cond || detail === undefined ? '' : '  — ' + detail));
}
const errors = [];

async function main() {
  const { srv, port } = await startServer();
  const base = `http://127.0.0.1:${port}`;
  const { proc, dir, port: cdpPort } = await launchChrome();
  const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
  const pageT = targets.find(t => t.type === 'page');
  const cdp = await new CDP(pageT.webSocketDebuggerUrl).connect();
  await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('DOM.enable'); await cdp.send('Network.enable');

  const mockSrc = fs.readFileSync(path.join(HERE, 'mock-supabase.js'), 'utf8');
  cdp.on('Fetch.requestPaused', p => {
    cdp.send('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'application/javascript' }], body: Buffer.from(mockSrc).toString('base64') }).catch(() => {});
  });
  await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*supabase.min.js*', requestStage: 'Request' }] });
  cdp.on('Runtime.exceptionThrown', p => errors.push('exception: ' + (p.exceptionDetails.exception && p.exceptionDetails.exception.description || p.exceptionDetails.text)));
  cdp.on('Runtime.consoleAPICalled', p => { if (p.type === 'error') errors.push('console.error: ' + p.args.map(a => a.value || a.description || '').join(' ')); });

  const ev = async (expression) => {
    const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error('eval failed: ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text) + ' :: ' + expression.slice(0, 120));
    return r.result.value;
  };
  const waitFor = async (expr, timeout = 9000, label) => {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      try { if (await ev(`!!(${expr})`)) return true; } catch (e) { /* page mid-navigation */ }
      await sleep(90);
    }
    throw new Error('waitFor timeout: ' + (label || expr));
  };
  const shot = async (name) => {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(OUT, name), Buffer.from(data, 'base64'));
  };
  const key = async (k, code, vk) => {
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
  };
  const press = async (which) => {
    const map = { right: ['ArrowRight', 'ArrowRight', 39], left: ['ArrowLeft', 'ArrowLeft', 37], esc: ['Escape', 'Escape', 27], home: ['Home', 'Home', 36], end: ['End', 'End', 35] };
    const [k, c, v] = map[which];
    await key(k, c, v);
  };
  const viewport = async (w, h, mobile, dpr = 2) => cdp.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: dpr, mobile });
  const setMedia = async (features) => cdp.send('Emulation.setEmulatedMedia', { features });
  let preScriptId = null;
  const setFixture = async (fx) => {
    if (preScriptId) await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: preScriptId });
    const src = `window.__MOCK=${JSON.stringify(fx)};
      (function(){ var mm=window.matchMedia.bind(window); window.matchMedia=function(q){ if(/display-mode:\\s*(standalone|window-controls-overlay|minimal-ui)/.test(q)) return {matches:true,media:q,addEventListener:function(){},removeEventListener:function(){},addListener:function(){},removeListener:function(){}}; return mm(q); }; })();`;
    preScriptId = (await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: src })).identifier;
  };
  const gotoHome = async () => {
    await cdp.send('Page.navigate', { url: base + '/?t=' + Date.now() + '#home' });
    await waitFor(`window.PACT_APP && window.PACT_APP.me && document.querySelector('#main .hero')`, 12000, 'app booted');
  };
  const clearLocal = async () => { try { await cdp.send('Storage.clearDataForOrigin', { origin: base, storageTypes: 'local_storage' }); } catch (e) {} };
  const slideInfo = () => ev(`(()=>{const w=WR.open;return w?{idx:w.idx,id:w.slides[w.idx].id,n:w.slides.length,text:document.getElementById('wrBody').innerText.replace(/\\s+/g,' ').trim()}:null})()`);
  const settleSlide = async (i) => {
    await waitFor(`WR.open && WR.open.idx===${i} && !WR.open.busy`, 5000, 'slide ' + i);
    await sleep(1350);
  };

  let st = null;
  try {
    /* ============ Scenario A: ended pact, mobile, auto-open once ============ */
    console.log('\nScenario A — ended pact auto-opens once, full story, replay, close');
    const fx = makeFixture();
    st = expectedStats(fx);
    await viewport(390, 844, true, 2);
    await setMedia([{ name: 'prefers-reduced-motion', value: 'no-preference' }]);
    await setFixture(fx);
    await clearLocal();
    await gotoHome();
    await waitFor(`document.getElementById('wrappedDlg') && document.getElementById('wrappedDlg').open`, 6000, 'auto-open');
    check('recap auto-opens once on an ended pact', await ev(`!!(WR.open && WR.open.pid==='${P1}')`));
    const ids = await ev(`WR.open.slides.map(s=>s.id)`);
    check('slide order', JSON.stringify(ids) === JSON.stringify(['cover', 'total', 'bestday', 'streak', 'rhythm', 'rank', 'slice', 'love', 'unknown', 'final']), JSON.stringify(ids));
    await sleep(950);
    await shot('01-cover-mobile.png');
    let m = await slideInfo();
    check('cover names the pact', /holiday push-up party/i.test(m.text) && /recap/i.test(m.text), m.text);

    /* total */
    await press('right'); await settleSlide(1);
    m = await slideInfo();
    check('total slide shows the real total', m.text.indexOf(st.me.total.toLocaleString()) >= 0, `expected ${st.me.total} in "${m.text}"`);
    check('total slide mentions entries and days', m.text.includes(String(st.me.entries)), m.text);
    check('count-up finishes on the final number', (await ev(`document.querySelector('#wrBody [data-wrcount]').textContent`)).replace(/\D/g, '') === String(st.me.total));
    await shot('02-total-mobile.png');

    /* best day */
    await press('right'); await settleSlide(2);
    m = await slideInfo();
    check('best day slide shows date and value', m.text.includes(String(st.me.bestDay.total)) && /dec 24/i.test(m.text), m.text);
    await shot('03-bestday-mobile.png');

    /* streak */
    await press('right'); await settleSlide(3);
    m = await slideInfo();
    check('streak slide shows the longest streak', m.text.includes(String(st.me.longestStreak.days)) && /days straight/.test(m.text), m.text);
    check('day grid rendered for the pact window', (await ev(`document.querySelectorAll('#wrBody .wr-days i').length`)) === st.pact.days);
    await shot('04-streak-mobile.png');

    /* rhythm */
    await press('right'); await settleSlide(4);
    m = await slideInfo();
    check('rhythm slide shows hour + weekday + 7 bars', /\d(am|pm)/.test(m.text) && (await ev(`document.querySelectorAll('#wrBody .wr-bar').length`)) === 7, m.text);
    await shot('05-rhythm-mobile.png');

    /* rank */
    await press('right'); await settleSlide(5);
    m = await slideInfo();
    check('rank slide shows placement', m.text.includes('#' + st.me.rank) && m.text.includes('of 4'), m.text);
    check('podium rendered with 3+ bars', (await ev(`document.querySelectorAll('#wrBody .wr-pod').length`)) >= 3);
    check('overtake copy is real', st.me.overtake ? (m.text.includes('overtook') && m.text.includes('Sam') && /dec 17/i.test(m.text)) : true, m.text);
    await shot('06-rank-mobile.png');

    /* slice */
    await press('right'); await settleSlide(6);
    m = await slideInfo();
    check('slice slide shows share of pact', m.text.includes('%') && m.text.includes('of the pact'), m.text);
    await shot('07-slice-mobile.png');

    /* love */
    await press('right'); await settleSlide(7);
    m = await slideInfo();
    check('crew love shows reactions received', m.text.includes(String(st.me.reactionsReceived)) && /reaction/i.test(m.text), m.text);
    await shot('08-love-mobile.png');

    /* unknown */
    await press('right'); await settleSlide(8);
    m = await slideInfo();
    check('nobody-knew slide shows the top surprise', m.text.includes(st.me.surprises[0].title.slice(0, 30)), m.text);
    await shot('09-unknown-mobile.png');

    /* final */
    await press('right'); await settleSlide(9);
    m = await slideInfo();
    check('final slide closes the story', /that’s a wrap/i.test(m.text) && m.text.includes('Back to the pact'), m.text);
    check('final slide marks seen=done locally', (await ev(`localStorage.getItem('pp-wrapped-${ME}-${P1}')`)) === 'done');
    check('seen state written to server', await ev(`window.__MOCK.wrappedWrites.some(w=>w.pact_id==='${P1}'&&w.completed_at)`));
    await shot('10-final-mobile.png');
    check('next button disabled on the last slide', await ev(`document.getElementById('wrNext').disabled===true`));

    /* close via Escape */
    await press('esc');
    await waitFor(`!document.getElementById('wrappedDlg').open`, 3000, 'closed');
    check('Escape closes and cleans up', await ev(`WR.open===null`));
    await sleep(1500);
    check('never re-opens after being seen', await ev(`!document.getElementById('wrappedDlg').open`));
    check('home shows replay banner', await ev(`!!document.querySelector('#main .wr-banner [data-wrapp="${P1}"]') && /Replay your Recap/.test(document.querySelector('#main .wr-banner').innerText)`), await ev(`document.querySelector('#main .wr-banner')?.innerText`));
    await shot('22-ended-home-banner-mobile.png');

    /* replay from banner */
    await ev(`document.querySelector('#main [data-wrapp="${P1}"]').click()`);
    await waitFor(`document.getElementById('wrappedDlg').open && WR.open.idx===0`, 3000, 'replay open');
    check('replay opens at the cover', (await slideInfo()).id === 'cover');
    await sleep(700);
    await ev(`document.getElementById('wrNext').click()`); await settleSlide(1);
    await ev(`document.getElementById('wrNext').click()`); await waitFor(`WR.open.idx===2 && !WR.open.busy`, 3000); await sleep(400);
    await ev(`document.getElementById('wrPrev').click()`); await waitFor(`WR.open.idx===1 && !WR.open.busy`, 3000); await sleep(300);
    check('next/prev buttons move the story', (await slideInfo()).idx === 1);
    /* click stage to advance (not on a button) */
    const stageBox = await ev(`(()=>{const r=document.getElementById('wrStage').getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height*0.45}})()`);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: stageBox.x, y: stageBox.y, button: 'left', clickCount: 1 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: stageBox.x, y: stageBox.y, button: 'left', clickCount: 1 });
    await waitFor(`WR.open.idx===2 && !WR.open.busy`, 3000, 'tap advance');
    check('tap/click advances one slide', (await slideInfo()).idx === 2);
    await ev(`document.getElementById('wrClose').click()`);
    await waitFor(`!document.getElementById('wrappedDlg').open`, 3000, 'closed by X');
    check('X button closes the recap', await ev(`WR.open===null`));

    /* back arrow (keyboard) + keyboard Home/End */
    await ev(`document.querySelector('#main [data-wrapp="${P1}"]').click()`);
    await waitFor(`document.getElementById('wrappedDlg').open && WR.open.idx===0`, 3000);
    await sleep(300); await press('right'); await waitFor(`WR.open.idx===1 && !WR.open.busy`, 3000);
    check('ArrowRight advances', (await slideInfo()).idx === 1);
    await sleep(300); await press('left'); await waitFor(`WR.open.idx===0 && !WR.open.busy`, 3000);
    check('ArrowLeft goes back', (await slideInfo()).idx === 0);
    await sleep(300); await press('end'); await waitFor(`WR.open.idx===9 && !WR.open.busy`, 3000);
    check('End jumps to the final slide', (await slideInfo()).id === 'final');
    await sleep(300); await press('esc'); await waitFor(`!document.getElementById('wrappedDlg').open`, 3000);
    check('keyboard flow closed cleanly', await ev(`WR.open===null`));

    /* ============ Scenario B: pact page + deep link + active pact ============ */
    console.log('\nScenario B — pact page entry, deep link, active pact untouched');
    await ev(`location.hash='#pact/${P1}'`);
    await waitFor(`document.querySelector('#main .wr-banner.compact [data-wrapp="${P1}"]')`, 5000, 'pact page banner');
    await shot('23-pact-page-banner-mobile.png');
    await ev(`document.querySelector('#main .wr-banner.compact [data-wrapp="${P1}"]').click()`);
    await waitFor(`document.getElementById('wrappedDlg').open && WR.open.idx===0`, 3000);
    check('pact page button opens the recap', true);
    await ev(`location.hash='#pacts'`);
    await waitFor(`!document.getElementById('wrappedDlg').open`, 3000, 'route closes recap');
    check('navigating away closes it', await ev(`WR.open===null`));
    await ev(`location.hash='#wrapped/${P1}'`);
    await waitFor(`document.getElementById('wrappedDlg').open && WR.open.idx===0`, 4000, 'deep link');
    check('deep link #wrapped/<id> opens the recap', await ev(`location.hash==='#wrapped/${P1}'`), await ev('location.hash'));
    await sleep(300); await press('esc');
    await waitFor(`!document.getElementById('wrappedDlg').open`, 3000);
    await waitFor(`location.hash==='#home'`, 3000, 'hash reset on close');
    check('closing a deep link returns to #home', await ev(`location.hash==='#home' && !!document.querySelector('#main .hero')`));

    await ev(`selectPact('${P2}'); if(location.hash!=='#home')location.hash='#home'; else render(true)`);
    await waitFor(`document.querySelector('#main .hero') && window.PACT_APP.P.id==='${P2}'`, 4000);
    await sleep(1300);
    check('active pact shows no wrapped banner', await ev(`!document.querySelector('#main .wr-banner')`));
    check('active pact does not auto-open the recap', await ev(`!document.getElementById('wrappedDlg').open`));
    await ev(`openWrapped('${P2}')`);
    await sleep(250);
    check('active pact refuses to open (toast)', await ev(`WR.open===null && /hasn’t ended|hasn't ended/.test(document.getElementById('toast').textContent)`), await ev(`document.getElementById('toast').textContent`));

    /* ============ Scenario C: zero-log solo pact ============ */
    console.log('\nScenario C — single-member pact with zero logs');
    await ev(`selectPact('${P3}'); if(location.hash!=='#home')location.hash='#home'; else render(true)`);
    await waitFor(`document.getElementById('wrappedDlg').open && WR.open && WR.open.pid==='${P3}'`, 6000, 'solo auto-open');
    const soloIds = await ev(`WR.open.slides.map(s=>s.id)`);
    check('zero-log recap keeps cover + total + final', JSON.stringify(soloIds) === JSON.stringify(['cover', 'total', 'final']), JSON.stringify(soloIds));
    await sleep(600); await press('right'); await settleSlide(1);
    m = await slideInfo();
    check('zero-log headline is honest', /0/.test(m.text) && /didn’t log anything/i.test(m.text) && /quiet pact|crew still logged/i.test(m.text), m.text);
    await shot('20-zero-logs-total-mobile.png');
    await sleep(200); await press('right'); await settleSlide(2);
    m = await slideInfo();
    check('zero-log final card is graceful', /here for the ride/.test(m.text), m.text);
    await shot('21-zero-logs-final-mobile.png');
    await press('esc'); await waitFor(`!document.getElementById('wrappedDlg').open`, 3000);
    check('solo recap closes', await ev(`WR.open===null`));

    /* ============ Scenario D: desktop screenshots ============ */
    console.log('\nScenario D — desktop layout screenshots');
    await viewport(1280, 900, false, 1);
    await ev(`selectPact('${P1}'); if(location.hash!=='#home')location.hash='#home'; else render(true)`);
    await waitFor(`document.querySelector('#main .hero')`, 4000);
    await sleep(300);
    await ev(`openWrapped('${P1}')`);
    await waitFor(`document.getElementById('wrappedDlg').open && WR.open.idx===0`, 3000);
    await sleep(1000); await shot('11-cover-desktop.png');
    await press('right'); await settleSlide(1); await shot('12-total-desktop.png');
    await press('end'); await settleSlide(9); await shot('13-final-desktop.png');
    await press('esc'); await waitFor(`!document.getElementById('wrappedDlg').open`, 3000);

    /* ============ Scenario E: cross-device seen state ============ */
    console.log('\nScenario E — seen on another device (server-backed) does not nag');
    await viewport(390, 844, true, 2);
    const fx2 = makeFixture();
    fx2.tables.wrapped_views = [{ pact_id: P1, user_id: ME, opened_at: '2026-12-28T10:00:00Z', completed_at: '2026-12-28T10:05:00Z' }];
    await setMedia([{ name: 'prefers-reduced-motion', value: 'no-preference' }]);
    await setFixture(fx2);
    await clearLocal();
    await gotoHome();
    await sleep(1800);
    check('server-seen recap does not auto-open', await ev(`!document.getElementById('wrappedDlg').open`));
    check('banner offers replay instead', await ev(`/Replay your Recap/.test(document.querySelector('#main .wr-banner').innerText)`), await ev(`document.querySelector('#main .wr-banner')?.innerText`));

    /* ============ Scenario F: missing migration degrades gracefully ============ */
    console.log('\nScenario F — wrapped_views table missing (migration not applied)');
    const fx3 = makeFixture({ wrappedMissing: true });
    await setFixture(fx3);
    await clearLocal();
    await gotoHome();
    await waitFor(`document.getElementById('wrappedDlg') && document.getElementById('wrappedDlg').open`, 6000, 'auto-open without table');
    check('still auto-opens when the table is missing', await ev(`!!WR.open`));
    check('marks the server path unavailable', await ev(`WR.srvOk===false && WR.srvChecked===true`));
    await sleep(400); await press('esc'); await waitFor(`!document.getElementById('wrappedDlg').open`, 3000);
    await sleep(1400);
    check('localStorage fallback prevents nagging', await ev(`!document.getElementById('wrappedDlg').open && localStorage.getItem('pp-wrapped-${ME}-${P1}')==='opened'`));

    /* ============ Scenario G: prefers-reduced-motion ============ */
    console.log('\nScenario G — prefers-reduced-motion');
    const fx4 = makeFixture();
    await setMedia([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
    await setFixture(fx4);
    await clearLocal();
    await gotoHome();
    await waitFor(`document.getElementById('wrappedDlg') && document.getElementById('wrappedDlg').open`, 6000, 'reduced auto-open');
    check('reduced motion detected', await ev(`REDUCED===true`));
    await sleep(200); await press('right');
    await waitFor(`WR.open.idx===1 && !WR.open.busy`, 3000);
    const immediate = await ev(`document.querySelector('#wrBody [data-wrcount]').textContent`);
    await sleep(1200);
    const later = await ev(`document.querySelector('#wrBody [data-wrcount]').textContent`);
    check('count-up is instant under reduced motion', immediate.replace(/\D/g, '') === String(st.me.total) && immediate === later, immediate + ' / ' + later);
    check('no particle bursts under reduced motion', (await ev(`document.querySelectorAll('#wrPops .cd-pop').length`)) === 0);
    check('slide animation disabled under reduced motion', /animationName.*none|none/.test(await ev(`getComputedStyle(document.querySelector('#wrBody .wr-slide')).animationName`)), await ev(`getComputedStyle(document.querySelector('#wrBody .wr-slide')).animationName`));
    await shot('24-reduced-motion-total-mobile.png');
    await press('esc'); await waitFor(`!document.getElementById('wrappedDlg').open`, 3000);

    /* ============ consistency with the pure engine ============ */
    console.log('\nScenario H — compatibility checks');
    check('page has no uncaught errors or console errors', errors.length === 0, errors.slice(0, 5).join(' | '));
    check('stats engine and UI agree on total', st.me.total === fx._ids.mine.reduce((a, id) => a + fx._sets.find(s => s.id === id).reps, 0));

  } finally {
    try { await cdp.send('Browser.close'); } catch (e) {}
    try { proc.kill(); } catch (e) {}
    try { srv.close(); } catch (e) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {}
  }

  const failed = results.filter(r => !r.ok);
  fs.writeFileSync(path.join(OUT, 'e2e-results.json'), JSON.stringify({ results, errors, expected: { total: st.me.total, entries: st.me.entries, rank: st.me.rank, streak: st.me.longestStreak.days, bestDay: st.me.bestDay, surprises: st.me.surprises.map(s => s.title) } }, null, 2));
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) { console.log('FAILED:\n' + failed.map(f => ' - ' + f.name + (f.detail ? ' :: ' + f.detail : '')).join('\n')); process.exitCode = 1; }
}

main().catch(e => { console.error('HARNESS ERROR', e); try { process.exit(1); } catch (x) {} });
