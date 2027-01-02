/* Headless-Chrome end-to-end test for in-app notification reliability:
   a notification inserted while the realtime socket is down must be picked up
   when the channel reconnects. Zero npm dependencies, same harness style as
   tests/board/e2e.mjs.
   Run: node tests/notifications/e2e.mjs */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');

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

const ME = 'u-me', SAM = 'u-sam', P1 = 'p-notify';

function buildFixture() {
  return {
    tables: {
      profiles: [
        { id: ME, name: 'Tyler', bio: '', avatar_url: null, created_at: '2026-01-01T00:00:00Z' },
        { id: SAM, name: 'Sam', bio: '', avatar_url: null, created_at: '2026-01-02T00:00:00Z' }
      ],
      pacts: [{ id: P1, name: 'Notify Pact', activity: 'pushups', unit: 'push-ups', target: 1000, starts_on: '2026-01-01', ends_on: '2027-12-31', is_public: false, code: 'NOTIF1', icon: '💪', created_by: ME, rules_items: [], created_at: '2026-01-01T00:00:00Z' }],
      pact_members: [
        { pact_id: P1, user_id: ME, role: 'owner', joined_at: '2026-01-01T00:00:00Z', signed_at: '2026-01-01T00:00:00Z' },
        { pact_id: P1, user_id: SAM, role: 'member', joined_at: '2026-01-01T00:00:00Z', signed_at: '2026-01-01T00:00:00Z' }
      ],
      sets: [], reactions: [], comments: [], messages: [], notifications: [], pact_bans: [], admins: []
    },
    user: { id: ME, email: 'tyler@example.com', user_metadata: { name: 'Tyler', tutorial: 'done' } },
    wrappedMissing: true, wrappedWrites: [], rpcs: []
  };
}

function startServer() {
  return new Promise(resolve => {
    const srv = http.createServer((req, res) => {
      let u = decodeURIComponent(req.url.split('?')[0]);
      if (u === '/config.js') {
        res.writeHead(200, { 'Content-Type': MIME['.js'] });
        res.end("window.PACT_CONFIG={supabaseUrl:'http://127.0.0.1:1/mock',supabaseAnonKey:'mock-anon-key',vapidPublicKey:'BCig5jdG_m1kOPpqP6DFBaQzt173aDgiFI3kppVT8yyLsO63eecQ4kaX9rAQSwvaXSZJHqgJorOd7FW3agtkrRk'};");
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
async function launchChrome() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notify-chrome-'));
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
  const fx = buildFixture();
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

  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `window.__MOCK=${JSON.stringify(fx)};localStorage.setItem('pp-pact',${JSON.stringify(P1)});(function(){var mm=window.matchMedia.bind(window);window.matchMedia=function(q){if(/display-mode:\\s*(standalone|window-controls-overlay|minimal-ui)/.test(q))return{matches:true,media:q,addEventListener:function(){},removeEventListener:function(){},addListener:function(){},removeListener:function(){}};return mm(q);};})();`
  });
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cdp.send('Page.navigate', { url: base + '/?t=' + Date.now() + '#notifications' });
  await waitFor(`window.PACT_APP && window.PACT_APP.me && document.querySelector('#main .page-title')`);

  console.log('\nRealtime notification catch-up');
  const initial = await ev(`({badge:(document.querySelector('#notifBadge')||{}).textContent||'', empty:!!document.querySelector('#main .empty')})`);
  check('starts with no notifications', initial.empty === true && (initial.badge === '' || initial.badge === '0'), JSON.stringify(initial));
  check('channel subscription callback is registered', await ev(`typeof window.__MOCK.channelCb === 'function'`));

  // Simulate a notification dropped while the socket was down, then a reconnect.
  await ev(`(()=>{
    window.__MOCK.channelCb('CHANNEL_ERROR');
    window.__MOCK.tables.notifications.push({
      id: 'n-1', user_id: '${ME}', kind: 'nudge', pact_id: '${P1}', set_id: null, actor_id: '${SAM}',
      preview: null, meta: null, created_at: new Date().toISOString()
    });
    window.__MOCK.channelCb('SUBSCRIBED');
  })()`);
  await waitFor(`document.querySelectorAll('#main .nitem').length === 1`);
  const caught = await ev(`({text:(document.querySelector('#main .nitem')||{}).innerText||'', badge:(document.querySelector('#notifBadge')||{}).textContent||''})`);
  check('missed notification appears after reconnect', caught.text.includes('Sam') && caught.text.includes('nudged'), JSON.stringify(caught));
  check('unread badge updates', caught.badge === '1', JSON.stringify(caught));

  // A second notification arriving while the socket is healthy still applies live.
  await ev(`(()=>{
    window.__MOCK.tables.notifications.push({
      id: 'n-2', user_id: '${ME}', kind: 'like', pact_id: '${P1}', set_id: null, actor_id: '${SAM}',
      preview: null, meta: null, created_at: new Date().toISOString()
    });
    window.__MOCK.channelCb('CHANNEL_ERROR');
    window.__MOCK.channelCb('SUBSCRIBED');
  })()`);
  await waitFor(`document.querySelectorAll('#main .nitem').length === 2`);
  check('reconnect also picks up later notifications', (await ev(`document.querySelectorAll('#main .nitem').length`)) === 2);

  console.log('\nNotification deep links');
  // A tap on a push that arrives while the app is open navigates via the hash route.
  await ev(`location.hash = '#home/${P1}'`);
  await waitFor(`window.__v === 'home' && window.PACT_APP.P && window.PACT_APP.P.id === '${P1}'`);
  check('home deep link selects the pact', await ev(`window.__v === 'home' && window.PACT_APP.P.id === '${P1}'`));

  // Cold start: open the app fresh straight at the notification's route.
  await cdp.send('Page.navigate', { url: base + '/?cold=' + Date.now() + '#home/' + P1 });
  await waitFor(`window.PACT_APP && window.PACT_APP.me && window.PACT_APP.P && window.PACT_APP.P.id === '${P1}'`);
  check('cold start at /#home/<pact> opens that pact', await ev(`window.__v === 'home' && window.PACT_APP.P.id === '${P1}'`));

  await cdp.send('Page.navigate', { url: base + '/?cold=' + Date.now() + '#chat/' + P1 });
  await waitFor(`window.PACT_APP && window.PACT_APP.me && window.__v === 'chat'`);
  check('cold start at /#chat/<pact> opens chat for that pact', await ev(`window.__v === 'chat' && window.PACT_APP.P.id === '${P1}'`));

  console.log('\nNotification preferences');
  await waitFor(`document.querySelector('#pwaPrefActivity') && window.PACT_PWA`);
  const prefRow = await ev(`(()=>{
    const a = document.querySelector('#pwaPrefActivity');
    a.checked = false;
    a.dispatchEvent(new Event('change'));
    return true;
  })()`);
  await waitFor(`(window.__MOCK.tables.notification_prefs || []).some(r => r.user_id === '${ME}' && r.activity === false)`);
  const saved = await ev(`window.__MOCK.tables.notification_prefs.find(r => r.user_id === '${ME}')`);
  check('turning off comments/reactions persists activity=false', !!prefRow && saved && saved.activity === false && saved.chat === true, JSON.stringify(saved));

  await ev(`(()=>{ const c = document.querySelector('#pwaPrefChat'); c.checked = false; c.dispatchEvent(new Event('change')); })()`);
  await waitFor(`(window.__MOCK.tables.notification_prefs || []).some(r => r.user_id === '${ME}' && r.chat === false)`);
  check('turning off chat persists chat=false', await ev(`window.__MOCK.tables.notification_prefs.some(r => r.user_id === '${ME}' && r.activity === false && r.chat === false)`));

  console.log('\nTurning push off sticks');
  await ev(`window.PACT_PWA.unsubscribe()`);
  await waitFor(`localStorage.getItem('pp-push-asked') === 'off'`);
  check('unsubscribe stores an explicit opt-out', await ev(`localStorage.getItem('pp-push-asked') === 'off' && window.PACT_PWA.state.pushPrompt === false`));
  check('toggles in the dialog are wired to the new prefs', await ev(`!!document.querySelector('#pwaPrefActivity') && !!document.querySelector('#pwaPrefChat')`));

  check('no uncaught page errors', errors.length === 0, errors.slice(0, 3).join(' | '));

  const failed = results.filter(r => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  proc.kill(); srv.close();
  process.exit(failed.length ? 1 : 0);
}

main().catch(e => { console.error(e); process.exit(1); });
