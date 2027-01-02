/* Headless-Chrome end-to-end test for the "new version ready" update path.
   Zero npm dependencies: serves the repo over localhost (a secure context, so the real
   service worker registers), stubs supabase-js with tests/wrapped/mock-supabase.js, then
   forces a second deploy by changing sw.js + the shell and drives the update refresh.
   Run: node tests/update/e2e.mjs */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const OUT = process.env.UPDATE_RENDERS || '';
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
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.ico': 'image/x-icon' };

let deploy = 1;
const shell = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const swSource = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
const mockSrc = fs.readFileSync(path.join(ROOT, 'tests/wrapped/mock-supabase.js'), 'utf8');

function shellFor(n) {
  return shell.replace('<head>', `<head><meta name="pp-build" content="b${n}">`).replace(/<script src="js\/vendor\/supabase\.min\.js"([^>]*)><\/script>/, '<script src="/js/vendor/supabase.min.js"$1></script>');
}
function swFor(n) {
  // A byte-different worker per deploy, with one shared cache version bump.
  return swSource.replace("const V = 'pact-v10';", `const V = 'pact-v${9 + n}';`) + `\n/* test deploy ${n} */\n`;
}

const pendingAssets = [];
const server = http.createServer((req, res) => {
  const u = decodeURIComponent(req.url.split('?')[0]);
  const send = (type, body) => { res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' }); res.end(body); };
  if (u === '/sw.js') return send(MIME['.js'], swFor(deploy));
  if (u === '/' || u === '/index.html') return send(MIME['.html'], shellFor(deploy));
  if (u === '/js/vendor/supabase.min.js') return send(MIME['.js'], mockSrc);
  if (u === '/config.js') return send(MIME['.js'], "window.PACT_CONFIG={supabaseUrl:'http://127.0.0.1:1/mock',supabaseAnonKey:'mock-anon-key',vapidPublicKey:''};");
  pendingAssets.push(u);
  const fp = path.join(ROOT, u);
  if (!fp.startsWith(ROOT) || !fs.existsSync(fp) || fs.statSync(fp).isDirectory()) { res.writeHead(404); res.end('not found'); return; }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(fp)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  fs.createReadStream(fp).pipe(res);
});

function fixture() {
  const ME = 'u-me', SAM = 'u-sam', P1 = 'p-upd';
  const now = new Date();
  const iso = m => new Date(now.getTime() - m * 60000).toISOString();
  return {
    tables: {
      profiles: [
        { id: ME, name: 'Tyler', bio: '', avatar_url: null, created_at: '2026-01-01T00:00:00Z' },
        { id: SAM, name: 'Sam', bio: '', avatar_url: null, created_at: '2026-01-02T00:00:00Z' }
      ],
      pacts: [{ id: P1, name: 'Update Test', activity: 'pushups', unit: 'push-ups', target: 1000, starts_on: '2026-01-01', ends_on: '2027-12-31', is_public: false, code: 'UPD1', icon: '💪', created_by: ME, rules_items: [], created_at: '2026-01-01T00:00:00Z' }],
      pact_members: [
        { pact_id: P1, user_id: ME, role: 'owner', joined_at: '2026-01-01T00:00:00Z', signed_at: '2026-01-01T00:00:00Z' },
        { pact_id: P1, user_id: SAM, role: 'member', joined_at: '2026-01-01T00:00:00Z', signed_at: '2026-01-01T00:00:00Z' }
      ],
      sets: [{ id: 1, user_id: ME, pact_id: P1, reps: 20, note: null, created_at: iso(30) }],
      reactions: [], comments: [], notifications: [], pact_bans: [], admins: [], wrapped_views: [],
      messages: [{ id: 1, user_id: SAM, pact_id: P1, body: 'hello crew', created_at: iso(50) }]
    },
    user: { id: ME, email: 'tyler@example.com', user_metadata: { name: 'Tyler', tutorial: 'done' } },
    wrappedMissing: true, wrappedWrites: [], rpcs: []
  };
}

class CDP {
  constructor(u) { this.wsUrl = u; this.id = 0; this.pending = new Map(); this.handlers = new Map(); }
  connect() {
    return new Promise((res, rej) => {
      this.ws = new WebSocket(this.wsUrl);
      this.ws.onopen = () => res(this);
      this.ws.onerror = e => rej(new Error('ws error'));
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
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-update-chrome-'));
  const proc = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--mute-audio', '--remote-debugging-port=0', '--user-data-dir=' + dir, 'about:blank'], { stdio: ['ignore', 'pipe', 'pipe'] });
  const portFile = path.join(dir, 'DevToolsActivePort');
  let cdpPort = 0;
  for (let i = 0; i < 300; i++) {
    if (fs.existsSync(portFile)) { cdpPort = +fs.readFileSync(portFile, 'utf8').split('\n')[0]; if (cdpPort) break; }
    await sleep(100);
  }
  if (!cdpPort) throw new Error('Chrome did not start');
  const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
  const cdp = await new CDP(targets.find(t => t.type === 'page').webSocketDebuggerUrl).connect();
  await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Network.enable');
  const errors = [];
  cdp.on('Runtime.exceptionThrown', p => errors.push('exception: ' + (p.exceptionDetails.exception && p.exceptionDetails.exception.description || p.exceptionDetails.text)));
  cdp.on('Runtime.consoleAPICalled', p => { if (p.type === 'error') errors.push('console.error: ' + p.args.map(a => a.value || a.description || '').join(' ')); });

  const ev = async expression => {
    const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error('eval failed: ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text));
    return r.result.value;
  };
  const waitFor = async (expr, timeout = 12000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) { try { if (await ev(`!!(${expr})`)) return true; } catch (e) {} await sleep(100); }
    throw new Error('waitFor timeout: ' + expr);
  };
  const fx = fixture();
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__MOCK=${JSON.stringify(fx)};try{localStorage.setItem('pp-pact','p-upd');localStorage.setItem('pp-install','done');}catch(e){}(function(){var mm=window.matchMedia.bind(window);window.matchMedia=function(q){if(/display-mode:\\s*(standalone|window-controls-overlay|minimal-ui)/.test(q))return{matches:true,media:q,addEventListener:function(){},removeEventListener:function(){},addListener:function(){},removeListener:function(){}};return mm(q);};})();` });
  await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });

  await cdp.send('Page.navigate', { url: base + '/#home' });
  await waitFor(`window.PACT_APP && window.PACT_APP.me && document.querySelector('#main .view')`, 15000);
  await waitFor(`navigator.serviceWorker && navigator.serviceWorker.controller`, 12000);
  await waitFor(`navigator.serviceWorker.getRegistration().then(r=>r&&r.active&&r.active.state==='activated')`, 8000);
  check('first deploy loads shell b1', await ev(`document.querySelector('meta[name=pp-build]').content==='b1'`));

  // Compute the active worker version via the SW message channel.
  const v1 = await ev(`new Promise(res=>{const ch=new MessageChannel();navigator.serviceWorker.addEventListener('message',function h(e){if(e.data&&e.data.type==='PWA_VERSION'){navigator.serviceWorker.removeEventListener('message',h);res(e.data.version);}});navigator.serviceWorker.controller.postMessage({type:'GET_VERSION'});setTimeout(()=>res('timeout'),3000);})`);
  check('service worker active on pact-v10', v1 === 'pact-v10', String(v1));

  // A new deploy lands while the app is open. Returning to the app triggers an update check.
  deploy = 2;
  await ev(`document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('focus'));`);
  await waitFor(`document.querySelector('#pwaUpdate') && document.querySelector('#pwaUpdate').classList.contains('show')`, 12000);
  check('toast appears after a new deploy is detected', true);
  await sleep(250);
  if (OUT) { const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(OUT, 'update-toast.png'), Buffer.from(data, 'base64')); }

  // Type an in-flight chat message, then refresh from the toast.
  await ev(`location.hash='#chat'`);
  await waitFor(`document.querySelector('#chatIn')`);
  await ev(`(()=>{const i=document.querySelector('#chatIn');i.value='half-typed message';i.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await ev(`document.querySelector('#pwaUpdateBtn').click()`);
  await sleep(400);

  // Wait for the reload to land the new shell.
  await waitFor(`document.querySelector('meta[name=pp-build]') && document.querySelector('meta[name=pp-build]').content==='b2'`, 15000);
  await waitFor(`window.PACT_APP && window.PACT_APP.me && document.querySelector('#main .view')`, 15000);
  check('refresh loads the new shell (b2)', true);
  await sleep(250);
  if (OUT) { const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(OUT, 'after-refresh-chat.png'), Buffer.from(data, 'base64')); }

  const v2 = await ev(`new Promise(res=>{const ch=new MessageChannel();navigator.serviceWorker.addEventListener('message',function h(e){if(e.data&&e.data.type==='PWA_VERSION'){navigator.serviceWorker.removeEventListener('message',h);res(e.data.version);}});navigator.serviceWorker.controller.postMessage({type:'GET_VERSION'});setTimeout(()=>res('timeout'),3000);})`);
  check('new service worker controls the page (pact-v11)', v2 === 'pact-v11', String(v2));

  const keys = await ev(`caches.keys()`);
  check('old shell cache is cleaned up', keys.filter(k => k.startsWith('pact-')).length === 1 && keys.includes('pact-v11-core'), JSON.stringify(keys));

  const draft = await ev(`document.querySelector('#chatIn') && document.querySelector('#chatIn').value`);
  check('in-flight chat draft survives the update reload', draft === 'half-typed message', JSON.stringify(draft));

  const toastHidden = await ev(`!document.querySelector('#pwaUpdate').classList.contains('show')`);
  check('toast is hidden once the new version is running', toastHidden);

  const stillWaiting = await ev(`navigator.serviceWorker.getRegistration().then(r=>!!(r&&r.waiting))`);
  check('no worker is left waiting after refresh', stillWaiting === false);

  check('no uncaught page errors', errors.length === 0, errors.join(' | '));

  try { proc.kill(); } catch (e) {}
  server.close();
  const ok = results.filter(r => r.ok).length;
  console.log(`\n${ok}/${results.length} checks passed`);
  process.exit(ok === results.length ? 0 : 1);
}
main().catch(e => { console.error(e); try { server.close(); } catch (_) {} process.exit(1); });
