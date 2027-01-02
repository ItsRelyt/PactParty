/* Zero-dep checks for the service-worker push handlers in sw.js.
   sw.js runs in a tiny vm sandbox with stubbed caches/registration/clients so the
   push display options and the notification-click deep link can be asserted without
   a browser (and without depending on an open tab — the worker path is the one that
   runs when the app is closed or in the background).
   Run: node tests/notifications/sw-handlers.mjs */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const ORIGIN = 'https://pactparty.pages.dev';
const code = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');

const listeners = new Map();
const shown = [];
const opened = [];
let clients = [];
let navigated = [];
let focused = 0;

const self = {
  location: { origin: ORIGIN },
  addEventListener: (type, fn) => listeners.set(type, fn),
  registration: {
    showNotification: async (title, opts) => {
      shown.push({ title, opts });
    },
  },
  clients: {
    matchAll: async () => clients,
    openWindow: async (url) => {
      opened.push(url);
    },
  },
  navigator: { userAgent: 'node-test' },
};
self.self = self;

vm.runInNewContext(code, {
  self,
  URL,
  Uint8Array,
  atob: (s) => Buffer.from(s, 'base64').toString('binary'),
  btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
  Promise,
  console,
  Date,
  JSON,
  Math,
  Set,
  Map,
  caches: { open: async () => ({ put: async () => {}, match: async () => null }) },
  indexedDB: {},
});

const results = [];
function check(name, cond, detail) {
  results.push({ name, ok: !!cond });
  console.log((cond ? '  ✔ ' : '  ✖ ') + name + (cond || detail === undefined ? '' : ' — ' + detail));
}

async function dispatch(type, event) {
  const fn = listeners.get(type);
  assert.ok(fn, `sw.js registers ${type}`);
  let waited;
  fn(Object.assign(event, {
    waitUntil: (p) => {
      waited = p;
    },
  }));
  if (waited) await waited;
}

async function push(payload) {
  await dispatch('push', {
    data: payload == null ? null : { json: () => payload, text: () => String(payload) },
  });
}

await push({
  title: 'Sam nudged you',
  body: "Pushup Pact — you haven't logged today — your 5-day streak is on the line.",
  url: '/#home/pact-1',
  tag: 'nudge-pact-1-2027-01-02',
});
const first = shown.at(-1);
check('push shows the notification title and body', first.title === 'Sam nudged you' && first.opts.body.includes('streak'));
check('push sets icon and badge', first.opts.icon === '/icons/icon-192.png' && first.opts.badge === '/icons/badge-72.png');
check('push carries the same-day tag so a repeat replaces it', first.opts.tag === 'nudge-pact-1-2027-01-02');
check('push deep-links to the exact route', first.opts.data.url === '/#home/pact-1');

await push({ title: 'Sam nudged you', body: 'again', url: '/#home/pact-1', tag: 'nudge-pact-1-2027-01-02' });
check('two pushes with one tag both use that tag (OS replaces, never stacks)', shown.at(-1).opts.tag === first.opts.tag);

await push({ title: 'Pact Party', body: 'plain' });
check('a payload without a tag still shows', shown.at(-1).opts.tag === undefined && shown.at(-1).opts.data.url === '/');

// Tap with a live tab: focus it and navigate to the notification's route.
let closed = false;
let client = { url: ORIGIN + '/#home', focus: async () => { focused++; }, navigate: async (u) => { navigated.push(u); } };
clients = [client];
await dispatch('notificationclick', {
  notification: { close: () => { closed = true; }, data: { url: '/#chat/pact-2' } },
});
check('tap closes the notification', closed);
check('tap focuses the existing tab', focused === 1);
check('tap navigates the open tab to the target route', navigated[0] === ORIGIN + '/#chat/pact-2', JSON.stringify(navigated));

// Tap with no tab open (cold start): opens a new window at the route.
clients = [];
opened.length = 0;
await dispatch('notificationclick', {
  notification: { close: () => {}, data: { url: '/#home/pact-9' } },
});
check('cold-start tap opens the app at the target route', opened[0] === ORIGIN + '/#home/pact-9', JSON.stringify(opened));

// A malicious payload can never send someone off-origin.
clients = [];
opened.length = 0;
await dispatch('notificationclick', {
  notification: { close: () => {}, data: { url: 'https://evil.example/phish' } },
});
check('external urls fall back to the app origin', opened[0] === ORIGIN + '/', JSON.stringify(opened));

check('the service worker cache version constant is left untouched', /const V = 'pact-v\d+';/.test(code));

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
