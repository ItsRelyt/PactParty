/* Pact Party service worker — shell cache, push, background sync for the offline log queue.
   Bump V on every deploy that changes the shell. The page shows a "New version ready" toast
   and posts SKIP_WAITING; this worker never calls skipWaiting() on its own. */
const V = 'pact-v10';
const CORE = V + '-core';

const PRECACHE = [
  '/',
  '/index.html',
  '/styles.css',
  '/config.js',
  '/manifest.webmanifest',
  '/js/app.js',
  '/js/pwa.js',
  '/js/wrapped-stats.js',
  '/js/vendor/supabase.min.js',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
  '/icons/apple-touch-icon-180.png',
  '/icons/badge-72.png',
  '/icons/favicon.ico'
];

/* ---------- install / activate ---------- */
self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const cache = await caches.open(CORE);
    await Promise.all(PRECACHE.map(async u => {
      try {
        const res = await fetch(new Request(u, { cache: 'reload' }));
        if (res && res.ok) await cache.put(u, res);
      } catch (err) { /* a missing optional asset must not block install */ }
    }));
  })());
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k.startsWith('pact-') && k !== CORE).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', e => {
  const d = e.data || {};
  if (d.type === 'SKIP_WAITING') e.waitUntil(self.skipWaiting());
  if (d.type === 'GET_VERSION' && e.source) e.source.postMessage({ type: 'PWA_VERSION', version: V });
  if (d.type === 'FLUSH_QUEUE') e.waitUntil(flushQueue().catch(() => {}));
});

/* ---------- fetch ---------- */
const SHELL_KEY = '/index.html';

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;                       // POSTs (log inserts) are never intercepted
  let url;
  try { url = new URL(req.url); } catch (err) { return; }
  if (url.origin !== self.location.origin) return;        // Supabase API, Storage, fonts, CDN — untouched

  if (req.mode === 'navigate') { e.respondWith(staleWhileRevalidate(e, SHELL_KEY)); return; }

  const p = url.pathname;
  if (p.startsWith('/icons/')) { e.respondWith(cacheFirst(e, p)); return; }
  if (p === '/js/vendor/supabase.min.js') { e.respondWith(cacheFirst(e, p)); return; }
  if (p === '/' || p === '/index.html' || p === '/styles.css' || p === '/config.js' || p === '/manifest.webmanifest' || p === '/js/app.js' || p === '/js/pwa.js' || p === '/js/wrapped-stats.js') {
    e.respondWith(staleWhileRevalidate(e, p === '/' ? SHELL_KEY : p));
    return;
  }
  // Anything else same-origin: let the network answer it.
});

async function cacheFirst(e, key) {
  const cache = await caches.open(CORE);
  const hit = await cache.match(key);
  if (hit) return hit;
  try {
    const res = await fetch(e.request);
    if (res && res.ok) cache.put(key, res.clone()).catch(() => {});
    return res;
  } catch (err) {
    return new Response('', { status: 504, statusText: 'Offline' });
  }
}

async function staleWhileRevalidate(e, key) {
  const cache = await caches.open(CORE);
  const hit = await cache.match(key);
  const net = fetch(e.request).then(res => {
    if (res && res.ok && res.type === 'basic') cache.put(key, res.clone()).catch(() => {});
    return res;
  });
  if (hit) {
    e.waitUntil(net.catch(() => {}));
    return hit;
  }
  try {
    return await net;
  } catch (err) {
    if (key === SHELL_KEY) {
      const shell = await cache.match('/') || await cache.match(SHELL_KEY);
      if (shell) return shell;
    }
    return new Response('Offline', { status: 503, headers: { 'Content-Type': 'text/plain' } });
  }
}

/* ---------- push ---------- */
self.addEventListener('push', e => {
  let d = {};
  try { d = (e.data ? e.data.json() : {}) || {}; } catch (err) { d = { body: e.data ? e.data.text() : '' }; }
  const title = d.title || 'Pact Party';
  const opts = {
    body: d.body || '',
    icon: '/icons/icon-192.png',
    badge: '/icons/badge-72.png',
    data: { url: d.url || '/', tag: d.tag || '' }
  };
  // Same tag replaces an earlier notification for the same thing (e.g. a reminder
  // re-sent the same day) instead of stacking a second copy.
  if (d.tag) opts.tag = d.tag;
  e.waitUntil(self.registration.showNotification(title, opts).catch(() => {}));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  let target;
  try {
    const raw = new URL((e.notification.data && e.notification.data.url) || '/', self.location.origin);
    target = raw.origin === self.location.origin ? raw.href : new URL('/', self.location.origin).href;
  } catch (err) { target = new URL('/', self.location.origin).href; }
  e.waitUntil((async () => {
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of list) {
      let same = false;
      try { same = new URL(c.url).origin === self.location.origin; } catch (err) {}
      if (!same) continue;
      try { await c.focus(); } catch (err) {}
      if (c.url === target) return;
      if ('navigate' in c) { try { await c.navigate(target); return; } catch (err) {} }
      c.postMessage({ type: 'pwa-navigate', url: target });
      return;
    }
    if (self.clients.openWindow) await self.clients.openWindow(target);
  })());
});

self.addEventListener('pushsubscriptionchange', e => {
  e.waitUntil((async () => {
    try {
      const key = await vapidKey();
      if (!key) return;
      const oldEndpoint = e.oldSubscription && e.oldSubscription.endpoint;
      const sub = await self.registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlB64ToUint8Array(key)
      });
      const json = sub.toJSON();
      const entry = { endpoint: json.endpoint, p256dh: json.keys.p256dh, auth: json.keys.auth, at: Date.now() };
      await idbPut('meta', { k: 'pending_subscription', value: entry });
      // Register straight from the worker: the new endpoint is live even when no tab is open.
      await registerTokenFromWorker(entry);
      if (oldEndpoint && oldEndpoint !== entry.endpoint) await pruneEndpointFromWorker(oldEndpoint);
      const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      list.forEach(c => c.postMessage({ type: 'pwa-resubscribe', subscription: json }));
    } catch (err) { /* the app re-subscribes on next start */ }
  })());
});

async function workerSession() {
  const row = await idbGet('meta', 'session').catch(() => null);
  const s = row && row.value;
  if (!s || !s.access_token || !s.supabaseUrl || !s.anonKey) return null;
  if (s.expires_at && Date.now() / 1000 > s.expires_at - 60) return null;
  return s;
}

async function registerTokenFromWorker(entry) {
  try {
    const s = await workerSession();
    if (!s) return false;
    const res = await fetch(s.supabaseUrl.replace(/\/$/, '') + '/rest/v1/rpc/register_device_token', {
      method: 'POST',
      headers: { apikey: s.anonKey, Authorization: 'Bearer ' + s.access_token, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        p_endpoint: entry.endpoint,
        p_p256dh: entry.p256dh,
        p_auth: entry.auth,
        p_user_agent: ((self.navigator && self.navigator.userAgent) || '').slice(0, 240)
      })
    });
    return res.ok;
  } catch (err) { return false; }
}

async function pruneEndpointFromWorker(endpoint) {
  try {
    const s = await workerSession();
    if (!s || !endpoint) return;
    await fetch(s.supabaseUrl.replace(/\/$/, '') + '/rest/v1/device_tokens?endpoint=eq.' + encodeURIComponent(endpoint), {
      method: 'DELETE',
      headers: { apikey: s.anonKey, Authorization: 'Bearer ' + s.access_token }
    });
  } catch (err) {}
}

async function vapidKey() {
  const match = (txt) => { const m = txt && txt.match(/vapidPublicKey\s*:\s*['"]([^'"]+)['"]/); return m ? m[1] : ''; };
  try {
    const key = match(await (await fetch('/config.js', { cache: 'no-store' })).text());
    if (key) return key;
  } catch (err) {}
  try {
    const hit = await caches.match('/config.js');
    if (hit) return match(await hit.text());
  } catch (err) {}
  return '';
}

function urlB64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/* ---------- background sync for the offline log queue ---------- */
self.addEventListener('sync', e => {
  if (e.tag === 'log-queue') e.waitUntil(flushQueue());
});

/* ---------- IndexedDB (shared with js/pwa.js: db pactparty, stores queue + meta) ---------- */
function idb() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open('pactparty', 1);
    r.onupgradeneeded = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains('queue')) db.createObjectStore('queue', { keyPath: 'client_id' });
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'k' });
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function idbAll(store) {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const r = db.transaction(store, 'readonly').objectStore(store).getAll();
    r.onsuccess = () => resolve(r.result || []);
    r.onerror = () => reject(r.error);
  });
}
async function idbGet(store, key) {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const r = db.transaction(store, 'readonly').objectStore(store).get(key);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function idbPut(store, value) {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const r = db.transaction(store, 'readwrite').objectStore(store).put(value);
    r.onsuccess = () => resolve();
    r.onerror = () => reject(r.error);
  });
}
async function idbDel(store, key) {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const r = db.transaction(store, 'readwrite').objectStore(store).delete(key);
    r.onsuccess = () => resolve();
    r.onerror = () => reject(r.error);
  });
}

async function notifyClients(type) {
  const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  list.forEach(c => c.postMessage({ type: type }));
}

async function flushQueue() {
  let items = [];
  try { items = await idbAll('queue'); } catch (err) { return; }
  if (!items.length) return;
  items.sort((a, b) => (a.queued_at || 0) - (b.queued_at || 0));

  const sess = await idbGet('meta', 'session').catch(() => null);
  if (!sess || !sess.access_token || !sess.supabaseUrl || !sess.anonKey) { await notifyClients('pwa-flush-queue'); return; }
  if (sess.expires_at && Date.now() / 1000 > sess.expires_at - 60) { await notifyClients('pwa-flush-queue'); return; }

  const dropped = [];
  for (const it of items) {
    const body = {
      user_id: it.user_id, pact_id: it.pact_id, reps: it.reps, note: it.note ?? null,
      created_at: it.created_at, client_id: it.client_id
    };
    let res;
    try {
      res = await fetch(sess.supabaseUrl.replace(/\/$/, '') + '/rest/v1/sets', {
        method: 'POST',
        headers: {
          apikey: sess.anonKey,
          Authorization: 'Bearer ' + sess.access_token,
          'Content-Type': 'application/json',
          Prefer: 'return=representation'
        },
        body: JSON.stringify(body)
      });
    } catch (err) {
      throw err; // network still down — let the browser retry the sync later
    }
    if (res.ok || res.status === 409) { await idbDel('queue', it.client_id); continue; }
    if (res.status === 401 || res.status === 403) { await notifyClients('pwa-flush-queue'); break; }
    if (res.status >= 500) throw new Error('server error ' + res.status);
    let reason = '';
    try { const j = await res.json(); reason = j.message || j.hint || ''; } catch (err) {}
    await idbDel('queue', it.client_id);
    dropped.push({ reps: it.reps, reason: reason || 'the server rejected this log' });
  }
  if (dropped.length) {
    const prevRow = await idbGet('meta', 'sw_dropped').catch(() => null);
    const prev = (prevRow && prevRow.value) || [];
    await idbPut('meta', { k: 'sw_dropped', value: prev.concat(dropped).slice(-10) });
    await notifyClients('pwa-flush-queue');
  }
  if (items.length) await notifyClients('pwa-queue-changed');
}
