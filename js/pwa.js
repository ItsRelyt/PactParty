/* Pact Party — The Anywhere Drop (frontend).
   Install UX, offline log queue, push client, notification preferences, app badge.
   Loaded with a plain <script> after the app script; it only adds behaviour and never
   changes how the existing app renders. Talks to the app through window.PACT_APP. */
(function () {
  'use strict';
  var A = window.PACT_APP || {};
  var CFG = window.PACT_CONFIG || {};
  var $ = function (s) { return document.querySelector(s); };

  var LS_INSTALL = 'pp-install', LS_ASKED = 'pp-push-asked', LS_LOGGED = 'pp-logged', LS_VAPID = 'pp-vapid';
  var UA = navigator.userAgent || '';
  var ios = /iP(hone|ad|od)/.test(UA) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  var android = /Android/i.test(UA);
  // in-app browsers (Instagram, Facebook, TikTok…) cannot install a PWA
  var webview = /(FBAN|FBAV|FB_IAB|Instagram|Line\/|MicroMessenger|TikTok|Twitter|Snapchat|; wv\))/i.test(UA) || (ios && !/Safari\//.test(UA));
  // browsers that can fire beforeinstallprompt (Chrome, Edge, Samsung Internet, Opera — not iOS flavours)
  var chromium = !ios && /(Chrome|Chromium|Edg|SamsungBrowser|OPR)\//.test(UA) && !/Firefox|FxiOS/.test(UA);
  var store = {
    get: function (k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set: function (k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) {} }
  };
  function isStandalone() {
    // An installed desktop Chrome app runs in window-controls-overlay (first in the manifest's
    // display_override), where display-mode: standalone does not match — the install gate
    // would then cover the installed app and tell the person to install it.
    return matchMedia('(display-mode: standalone)').matches
      || matchMedia('(display-mode: window-controls-overlay)').matches
      || matchMedia('(display-mode: minimal-ui)').matches
      || navigator.standalone === true;
  }
  function uuid() {
    try { if (crypto && crypto.randomUUID) return crypto.randomUUID(); } catch (e) {}
    var b = new Uint8Array(16); (crypto || { getRandomValues: function (x) { for (var i = 0; i < x.length; i++) x[i] = Math.floor(Math.random() * 256); return x; } }).getRandomValues(b);
    b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
    var h = []; for (var i = 0; i < 16; i++) h.push((b[i] + 256).toString(16).slice(1));
    return h.slice(0, 4).join('') + '-' + h.slice(4, 6).join('') + '-' + h.slice(6, 8).join('') + '-' + h.slice(8, 10).join('') + '-' + h.slice(10, 16).join('');
  }

  var state = {
    user: null,
    deferredPrompt: null,
    gate: false,            // install gate is open
    gateMode: '',           // 'prompt' | 'waiting' | 'ios' | 'manual'
    pushPrompt: false,
    pending: [],
    prefs: { nudges: true, deadline: true, last_day: true, activity: true, chat: true, quiet_hours: true },
    prefsAvailable: true,
    serverReady: true,
    pushStatus: 'unknown',
    busy: false,
    updating: false,
    updateDismissed: false,
    refreshing: false,
    refreshPending: false,
    registeredEndpoint: ''
  };

  /* ---------- tiny safe wrapper around supabase-js (via the app) ---------- */
  function db() { return A.sb; }
  function errText(e) { return String((e && (e.message || e.error_description)) || e || ''); }
  function isNetworkError(e) {
    if (navigator.onLine === false) return true;
    return /failed to fetch|networkerror|load failed|network request failed|fetch failed|err_network|err_internet|timeout|network connection/i.test(errText(e));
  }
  function isMissingTable(e) {
    var t = errText(e) + ' ' + String((e && e.code) || '');
    return /42P01|PGRST205|does not exist|could not find the table|schema cache|relation .* does not exist/i.test(t);
  }
  function isMissingClientId(e) {
    return /PGRST204/i.test(String((e && e.code) || '')) || /client_id/i.test(errText(e));
  }
  function isDuplicate(e) {
    return /23505/i.test(String((e && e.code) || '')) || /duplicate key|unique constraint|already exists/i.test(errText(e));
  }
  function isMissingFunction(e) {
    var t = errText(e) + ' ' + String((e && e.code) || '');
    return /PGRST202|42883|could not find the function|function public\.register_device_token/i.test(t);
  }

  /* ---------- IndexedDB: queue + meta (same stores the service worker uses) ---------- */
  var dbp = null;
  var memQueue = [];
  function idb() {
    if (dbp) return dbp;
    dbp = new Promise(function (resolve, reject) {
      if (!window.indexedDB) return reject(new Error('no indexedDB'));
      var r = indexedDB.open('pactparty', 1);
      r.onupgradeneeded = function () {
        var d = r.result;
        if (!d.objectStoreNames.contains('queue')) d.createObjectStore('queue', { keyPath: 'client_id' });
        if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta', { keyPath: 'k' });
      };
      r.onsuccess = function () { resolve(r.result); };
      r.onerror = function () { reject(r.error); };
    }).catch(function (e) { dbp = null; throw e; });
    return dbp;
  }
  function idbOp(storeName, mode, fn) {
    return idb().then(function (d) {
      return new Promise(function (resolve, reject) {
        var tx = d.transaction(storeName, mode);
        var req = fn(tx.objectStore(storeName));
        tx.oncomplete = function () { resolve(req && req.result); };
        tx.onerror = function () { reject(tx.error); };
        tx.onabort = function () { reject(tx.error); };
      });
    });
  }
  function queueAll() {
    return idbOp('queue', 'readonly', function (s) { return s.getAll(); }).catch(function () { return memQueue.slice(); });
  }
  function metaGet(k) {
    return idbOp('meta', 'readonly', function (s) { return s.get(k); }).catch(function () { return null; });
  }
  function metaPut(k, value) {
    return idbOp('meta', 'readwrite', function (s) { return s.put({ k: k, value: value }); }).catch(function () {});
  }
  function queuePut(item) {
    return idbOp('queue', 'readwrite', function (s) { return s.put(item); }).catch(function () { memQueue.push(item); });
  }
  function queueDel(id) {
    memQueue = memQueue.filter(function (x) { return x.client_id !== id; });
    return idbOp('queue', 'readwrite', function (s) { return s.delete(id); }).catch(function () {});
  }

  var QUEUE_MAX = 200;
  async function enqueue(item) {
    var items = await queueAll();
    items.sort(function (a, b) { return (a.queued_at || 0) - (b.queued_at || 0); });
    var over = items.length + 1 - QUEUE_MAX;
    for (var i = 0; i < over; i++) await queueDel(items[i].client_id);
    if (over > 0) A.toast && A.toast('Saved log queue was full — the oldest entries were dropped', 3600);
    await queuePut(item);
    await writeSessionMeta();
    await refreshPending();
    registerSync();
  }
  async function refreshPending() {
    var items = await queueAll();
    items.sort(function (a, b) { return (b.queued_at || 0) - (a.queued_at || 0); });
    state.pending = items.filter(function (it) { return !A.me || it.user_id === A.me.id; });
  }

  /* The service worker flushes the queue when the tab is closed, so it needs the anon
     client details and (same trust level as supabase-js's own localStorage session) the
     current access token. It never leaves the origin. */
  async function writeSessionMeta() {
    if (!A.me || !A.sb) return;
    try {
      var r = await A.sb.auth.getSession();
      var s = r && r.data && r.data.session;
      if (!s) return;
      await metaPut('session', {
        access_token: s.access_token, expires_at: s.expires_at,
        supabaseUrl: CFG.supabaseUrl, anonKey: CFG.supabaseAnonKey, user_id: s.user && s.user.id
      });
    } catch (e) {}
  }

  /* ---------- logging: direct insert, or queue when the signal is bad ---------- */
  function insertRow(row, clientId) {
    var withId = clientId ? Object.assign({}, row, { client_id: clientId }) : row;
    return A.sb.from('sets').insert(withId).select().single().then(function (res) {
      if (res && res.error && clientId && isMissingClientId(res.error)) {
        // migration_push.sql has not been applied yet — still log, just without idempotency
        return A.sb.from('sets').insert(row).select().single();
      }
      return res;
    });
  }

  async function log(payload, pact) {
    var client_id = uuid();
    var created_at = new Date().toISOString();
    var row = { user_id: payload.user_id, pact_id: payload.pact_id, reps: payload.reps, note: payload.note || null, created_at };
    var res = null;
    if (navigator.onLine !== false) {
      try { res = await insertRow(row, client_id); }
      catch (e) { res = { error: e }; }
    }
    if (res && res.error) {
      if (!isNetworkError(res.error)) return { error: errText(res.error) || 'Could not log that' };
    } else if (res && res.data) {
      afterLog();
      return { data: res.data };
    }
    await enqueue(Object.assign({ client_id: client_id, queued_at: Date.now() }, row, {
      pact_name: (pact && pact.name) || '', unit: (pact && pact.unit) || ''
    }));
    afterLog();
    return { queued: true };
  }

  function afterLog() {
    if (!store.get(LS_LOGGED)) store.set(LS_LOGGED, '1');
    maybePushPrompt();
  }
  async function maybePushPrompt() {
    if (!pushSupported() || !vapidOk() || store.get(LS_ASKED)) { state.pushPrompt = false; return; }
    // Never stack the push ask on top of the install gate or another dialog.
    if (state.gate || anyDialogOpen()) { state.pushPrompt = false; return; }
    await refreshPushState();
    state.pushPrompt = (state.pushStatus === 'default' || state.pushStatus === 'granted');
    if (state.pushPrompt && A.me && window.__v === 'home') paintHome();
  }

  /* ---------- flushing the queue ---------- */
  var flushing = false;
  function reasonOf(err) {
    var code = String((err && err.code) || '');
    if (code === '42501' || /row-level security|permission denied/i.test(errText(err))) return 'you no longer have access to that pact';
    if (code === '23503' || /foreign key/i.test(errText(err))) return 'that pact no longer exists';
    if (code === '23514' || /violates check constraint/i.test(errText(err))) return (err && err.message) || 'the server rejected that amount';
    return errText(err) || 'the server rejected it';
  }

  async function flush() {
    if (flushing || !A.me || navigator.onLine === false) return;
    flushing = true;
    var sent = 0, dropped = 0, added = [];
    try {
      var items = await queueAll();
      items = items.filter(function (it) { return it.user_id === A.me.id; }).sort(function (a, b) { return (a.queued_at || 0) - (b.queued_at || 0); });
      if (!items.length) { drainSwDropped(); return; }
      for (var i = 0; i < items.length; i++) {
        var it = items[i];
        if (navigator.onLine === false) break;
        var res;
        try {
          res = await insertRow({ user_id: it.user_id, pact_id: it.pact_id, reps: it.reps, note: it.note == null ? null : it.note, created_at: it.created_at }, it.client_id);
        } catch (e) { res = { error: e }; }
        if (res && res.error) {
          if (isNetworkError(res.error)) { break; }
          if (isDuplicate(res.error)) { await queueDel(it.client_id); sent++; continue; }
          if (/PGRST301|JWT|401|403/i.test(String(res.error.code || '') + errText(res.error))) { break; }
          await queueDel(it.client_id);
          dropped++;
          A.toast && A.toast("Couldn't send a saved log — " + reasonOf(res.error), 4600);
          continue;
        }
        await queueDel(it.client_id);
        sent++;
        if (res && res.data) added.push(res.data);
      }
    } finally {
      flushing = false;
    }
    if (sent) {
      for (var j = 0; j < added.length; j++) {
        var row = added[j];
        if (!A.S.sets.some(function (s) { return s.id === row.id; })) {
          try { A.applyRealtime('sets', 'INSERT', Object.assign({}, row, { reps: +row.reps }), null); } catch (e) {}
        }
      }
      if (added.length) A.toast && A.toast(added.length === 1 ? 'Saved log sent' : added.length + ' saved logs sent');
    }
    if (sent || dropped) await afterQueueChange();
    else drainSwDropped();
  }
  async function afterQueueChange() {
    await refreshPending();
    if (A.me && A.render) A.render();
    drainSwDropped();
  }
  function drainSwDropped() {
    metaGet('sw_dropped').then(function (row) {
      if (!row || !row.value || !row.value.length || !A.toast) return;
      row.value.forEach(function (d) { A.toast("Couldn't send a saved log — " + (d.reason || 'the server rejected it'), 4600); });
      return idbOp('meta', 'readwrite', function (s) { return s.delete('sw_dropped'); }).catch(function () {});
    }).catch(function () {});
  }
  function registerSync() {
    if (!('serviceWorker' in navigator)) return;
    navigator.serviceWorker.getRegistration().then(function (reg) {
      if (reg && reg.sync && reg.sync.register) reg.sync.register('log-queue').catch(function () {});
    }).catch(function () {});
  }

  /* ---------- push client ---------- */
  function pushSupported() { return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window; }
  function urlB64ToUint8Array(b64) {
    var padding = '='.repeat((4 - (b64.length % 4)) % 4);
    var base64 = (b64 + padding).replace(/-/g, '+').replace(/_/g, '/');
    var raw = atob(base64), out = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }
  function vapidOk() {
    var k = CFG.vapidPublicKey;
    return typeof k === 'string' && k.length > 40 && !/REPLACE|PLACEHOLDER|YOUR/i.test(k);
  }
  async function getSW() {
    try { return await navigator.serviceWorker.getRegistration(); } catch (e) { return null; }
  }
  async function swReady() {
    try {
      var reg = await getSW();
      if (reg) return reg;
      if (!('serviceWorker' in navigator)) return null;
      return await Promise.race([
        navigator.serviceWorker.ready,
        new Promise(function (res) { setTimeout(function () { res(null); }, 5000); })
      ]);
    } catch (e) { return null; }
  }
  /* Does this browser subscription belong to the current VAPID key? A subscription made
     with an older key is rejected by the push service with 403 forever, so it has to be
     replaced. Chrome exposes the key it used; elsewhere we compare with the key we
     recorded when we created the subscription. */
  function subMatchesVapid(sub) {
    try {
      var opt = sub && sub.options && sub.options.applicationServerKey;
      if (opt) {
        var want = urlB64ToUint8Array(CFG.vapidPublicKey);
        var have = new Uint8Array(opt);
        if (have.length !== want.length) return false;
        for (var i = 0; i < want.length; i++) if (have[i] !== want[i]) return false;
        return true;
      }
    } catch (e) {}
    var used = store.get(LS_VAPID);
    return !used || used === CFG.vapidPublicKey;
  }
  async function refreshPushState() {
    if (!pushSupported()) { state.pushStatus = 'unsupported'; return; }
    var perm = Notification.permission;
    if (perm === 'denied') { state.pushStatus = 'denied'; return; }
    if (perm !== 'granted') { state.pushStatus = 'default'; return; }
    var reg = await getSW();
    var sub = null;
    try { if (reg) sub = await reg.pushManager.getSubscription(); } catch (e) {}
    state.sub = sub;
    state.pushStatus = sub && subMatchesVapid(sub) ? 'subscribed' : 'granted';
  }
  /* One push subscription row per endpoint. A second account signing in on the same
     browser cannot delete or read the previous owner's row (RLS "own devices"), so
     the takeover goes through register_device_token(): a SECURITY DEFINER RPC that
     upserts on endpoint and reassigns user_id to auth.uid(). Falls back to the old
     direct delete+insert only when that migration has not been applied yet. */
  async function writeToken(keys) {
    var row = {
      user_id: A.me.id, endpoint: keys.endpoint, p256dh: keys.p256dh, auth: keys.auth,
      user_agent: (navigator.userAgent || '').slice(0, 240), last_seen: new Date().toISOString(), enabled: true
    };
    try {
      var rpc = await db().rpc('register_device_token', {
        p_endpoint: keys.endpoint, p_p256dh: keys.p256dh, p_auth: keys.auth, p_user_agent: row.user_agent
      });
      if (!rpc || !rpc.error) return 'ok';
      if (!isMissingFunction(rpc.error)) {
        if (isMissingTable(rpc.error)) { state.serverReady = false; return 'missing'; }
        console.debug('register_device_token', rpc.error.message);
        return 'fail';
      }
    } catch (e) { return 'fail'; }
    try {
      await db().from('device_tokens').delete().eq('endpoint', keys.endpoint);
      var res = await db().from('device_tokens').insert(row);
      if (res && res.error) {
        if (isMissingTable(res.error)) { state.serverReady = false; return 'missing'; }
        // A unique conflict here means another account owns this endpoint and the
        // takeover RPC is not deployed yet: pushes would still go to that account,
        // so never report this as success.
        console.debug('device_tokens', res.error.message);
        return 'fail';
      }
      return 'ok';
    } catch (e) { return 'fail'; }
  }
  /* a failed write (offline, flaky) is parked in IndexedDB and retried on the next start / reconnect */
  async function saveToken(keys) {
    if (!A.me || !keys || !keys.endpoint) return false;
    var r = await writeToken(keys);
    if (r === 'ok') {
      state.registeredEndpoint = keys.endpoint;
      await idbOp('meta', 'readwrite', function (s) { return s.delete('pending_token'); }).catch(function () {});
      return true;
    }
    if (r === 'fail') await metaPut('pending_token', { endpoint: keys.endpoint, p256dh: keys.p256dh, auth: keys.auth, user_id: A.me.id });
    return false;
  }
  async function flushPendingToken() {
    if (!A.me || navigator.onLine === false || Notification.permission !== 'granted') return;
    var row = await metaGet('pending_token');
    var p = row && row.value;
    if (!p || !p.endpoint || p.user_id !== A.me.id) return;
    await saveToken({ endpoint: p.endpoint, p256dh: p.p256dh, auth: p.auth });
  }
  /* the service worker re-subscribes in the background and leaves the new subscription here */
  async function consumePendingSubscription() {
    if (!A.me || navigator.onLine === false) return;
    var row = await metaGet('pending_subscription');
    var p = row && row.value;
    if (!p || !p.endpoint) return;
    await saveToken({ endpoint: p.endpoint, p256dh: p.p256dh, auth: p.auth });
    await idbOp('meta', 'readwrite', function (s) { return s.delete('pending_subscription'); }).catch(function () {});
  }
  function endpointKey(endpoint) {
    var h = 2166136261, s = String(endpoint || '');
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return (h >>> 0).toString(16);
  }
  /* one-time "notifications are on" push. Never blocks or fails the subscribe flow. */
  async function sendWelcome(endpoint) {
    try {
      if (!endpoint || !CFG.supabaseUrl) return;
      var se = await db().auth.getSession();
      var tok = se && se.data && se.data.session && se.data.session.access_token;
      if (!tok) return;
      await fetch(String(CFG.supabaseUrl).replace(/\/$/, '') + '/functions/v1/send-push', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok },
        body: JSON.stringify({
          kind: 'welcome',
          title: 'Notifications are on',
          body: "We'll ping you when a pact-mate nudges or comments, and when a deadline is close.",
          url: '/#notifications',
          refKey: 'welcome-' + endpointKey(endpoint)
        })
      });
    } catch (e) {}
  }
  async function pruneEndpoint(endpoint) {
    if (!endpoint || !A.sb) return false;
    try {
      var res = await db().from('device_tokens').delete().eq('endpoint', endpoint);
      return !(res && res.error);
    } catch (e) { return false; }
  }
  /* Turning push off must stick even if the delete fails offline: park the endpoint
     and remove its server-side token as soon as we are back online. */
  async function queuePrune(endpoint) {
    if (!endpoint) return;
    if (!(await pruneEndpoint(endpoint))) await metaPut('pending_prune', { endpoint: endpoint, at: Date.now() });
  }
  async function flushPendingPrune() {
    if (navigator.onLine === false) return;
    var row = await metaGet('pending_prune');
    var p = row && row.value;
    if (!p || !p.endpoint) return;
    if (await pruneEndpoint(p.endpoint)) {
      await idbOp('meta', 'readwrite', function (s) { return s.delete('pending_prune'); }).catch(function () {});
    }
  }
  /* Reuse a healthy subscription, replace one made with an older VAPID key, or create
     a new one. Permission has already been granted by the caller. */
  async function getOrCreateSubscription(reg) {
    var sub = null;
    try { sub = await reg.pushManager.getSubscription(); } catch (e) { sub = null; }
    if (sub && !subMatchesVapid(sub)) {
      var stale = sub.endpoint;
      try { await sub.unsubscribe(); } catch (e) {}
      await pruneEndpoint(stale);
      sub = null;
    }
    if (!sub) {
      sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64ToUint8Array(CFG.vapidPublicKey) });
      store.set(LS_VAPID, CFG.vapidPublicKey);
    } else if (!store.get(LS_VAPID)) {
      store.set(LS_VAPID, CFG.vapidPublicKey);
    }
    return sub;
  }
  async function subscribe() {
    if (state.busy) return false;
    if (!pushSupported()) { A.toast && A.toast("This browser can't show notifications"); return false; }
    if (!vapidOk()) { A.toast && A.toast('Push is not configured yet', 3200); return false; }
    state.busy = true;
    try {
      var perm = Notification.permission;
      if (perm !== 'granted') { try { perm = await Notification.requestPermission(); } catch (e) { perm = 'denied'; } }
      if (perm !== 'granted') { store.set(LS_ASKED, '1'); state.pushPrompt = false; await refreshPushState(); paintDialog(); onRender(); return false; }
      store.set(LS_ASKED, '');                 // the person turned push on again
      var reg = await swReady();
      if (!reg || !reg.pushManager) throw new Error('no push manager');
      var sub = await getOrCreateSubscription(reg);
      var j = sub.toJSON();
      var keys = { endpoint: j.endpoint, p256dh: j.keys && j.keys.p256dh, auth: j.keys && j.keys.auth };
      var saved = await saveToken(keys);
      state.sub = sub;
      store.set(LS_ASKED, '1');
      state.pushPrompt = false;
      await refreshPushState();
      paintDialog(); onRender();
      if (!saved) {
        A.toast && A.toast("Couldn't register this device for notifications — we'll retry when you're back online", 4600);
        return false;
      }
      A.toast && A.toast('Notifications on for this device');
      sendWelcome(keys.endpoint);
      return true;
    } catch (e) {
      await refreshPushState();
      paintDialog(); onRender();
      A.toast && A.toast('Could not turn on notifications on this device', 3600);
      return false;
    } finally { state.busy = false; }
  }
  async function unsubscribe() {
    if (state.busy) return;
    state.busy = true;
    try {
      var endpoint = null;
      try {
        var reg = await getSW();
        var sub = reg && reg.pushManager ? await reg.pushManager.getSubscription() : null;
        if (sub) { endpoint = sub.endpoint; try { await sub.unsubscribe(); } catch (e) {} }
      } catch (e) {}
      if (endpoint) await queuePrune(endpoint);
      await idbOp('meta', 'readwrite', function (s) { return s.delete('pending_token'); }).catch(function () {});
      state.sub = null;
      state.registeredEndpoint = '';
      // An explicit "off" sticks: no re-subscribe on the next start and no prompt on the next log.
      store.set(LS_ASKED, 'off');
      await refreshPushState();
      paintDialog(); onRender();
      A.toast && A.toast('Notifications off for this device');
    } finally { state.busy = false; }
  }
  /* Signing out must stop pushes reaching this browser: drop the device row and the
     browser subscription. The next sign-in re-creates both if permission is granted. */
  async function pruneDevice() {
    try {
      var reg = await getSW();
      var sub = reg && reg.pushManager ? await reg.pushManager.getSubscription() : null;
      if (sub) {
        var endpoint = sub.endpoint;
        await queuePrune(endpoint);
        try { await sub.unsubscribe(); } catch (e) {}
      }
    } catch (e) {}
    await idbOp('meta', 'readwrite', function (s) { return s.delete('pending_token'); }).catch(function () {});
    state.sub = null;
    state.registeredEndpoint = '';
  }
  /* Keep the browser subscription and its device token row in step on every start,
     login/session restore, reconnect and return to the tab. A missing token row (or a
     subscription made with an older VAPID key) is repaired here rather than waiting
     for the next reminder. */
  async function ensureSubscription() {
    if (!pushSupported() || !vapidOk() || !A.me || navigator.onLine === false) return false;
    if (Notification.permission !== 'granted') return false;
    if (store.get(LS_ASKED) === 'off') return false;   // the person turned push off on this device
    var reg = await swReady();
    if (!reg || !reg.pushManager) return false;
    var before = state.pushStatus;
    var sub = null;
    try {
      sub = await getOrCreateSubscription(reg);
    } catch (e) { return false; }
    state.sub = sub;
    var j = sub.toJSON();
    var saved = true;
    if (j.endpoint !== state.registeredEndpoint) {
      saved = await saveToken({ endpoint: j.endpoint, p256dh: j.keys && j.keys.p256dh, auth: j.keys && j.keys.auth });
      if (saved) state.registeredEndpoint = j.endpoint;
    }
    await refreshPushState();
    if (before !== state.pushStatus) { paintDialog(); onRender(); }
    return saved;
  }

  /* ---------- notification preferences ---------- */
  function isMissingPrefs(e) { return isMissingTable(e); }
  var prefsTouched = false, prefsWrite = Promise.resolve();
  async function loadPrefs() {
    prefsTouched = false;
    state.prefs = { nudges: true, deadline: true, last_day: true, activity: true, chat: true, quiet_hours: true };
    state.prefsAvailable = true;
    if (!A.me) return;
    try {
      var res = await db().from('notification_prefs').select('nudges,deadline,last_day,activity,chat,quiet_hours').eq('user_id', A.me.id).maybeSingle();
      if (prefsTouched) return;                 // the user toggled something while this was in flight
      if (res.error) { if (isMissingPrefs(res.error)) state.prefsAvailable = false; return; }
      var d = res.data;
      if (d) state.prefs = {
        nudges: d.nudges !== false, deadline: d.deadline !== false, last_day: d.last_day !== false,
        activity: d.activity !== false, chat: d.chat !== false, quiet_hours: d.quiet_hours !== false
      };
    } catch (e) { state.prefsAvailable = false; }
  }
  function savePrefs(patch) {
    prefsTouched = true;
    state.prefs = Object.assign({}, state.prefs, patch);
    paintDialog();
    if (!A.me || !state.prefsAvailable) return Promise.resolve();
    var row = Object.assign({ user_id: A.me.id, updated_at: new Date().toISOString() }, state.prefs);
    // one write at a time, newest values last, so quick toggles cannot land out of order
    prefsWrite = prefsWrite.catch(function () {}).then(async function () {
      try {
        var res = await db().from('notification_prefs').upsert(row, { onConflict: 'user_id' });
        if (res && res.error) {
          if (isMissingPrefs(res.error)) { state.prefsAvailable = false; paintDialog(); }
          else A.toast && A.toast("Couldn't save that setting", 3000);
        }
      } catch (e) { A.toast && A.toast("Couldn't save that setting", 3000); }
    });
    return prefsWrite;
  }

  /* ---------- UI: banner, update toast, cards, settings dialog ---------- */
  var IC = {
    bell: '<svg viewBox="0 0 24 24"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0"/></svg>',
    share: '<svg class="share-glyph" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15V3M8 7l4-4 4 4M4 13v6a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6"/></svg>',
    check: '<svg viewBox="0 0 24 24"><path d="M20 6L9 17l-5-5"/></svg>',
    chev: '<svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>',
    plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>'
  };

  function gateHtml() {
    return '<dialog id="pwaGate" class="pwa-gate" aria-labelledby="pwaGateTitle">' +
      '<div class="gate-card">' +
        '<div class="gate-art"><img src="icons/icon-192.png" alt="" width="72" height="72"></div>' +
        '<h2 id="pwaGateTitle">Install Pact Party</h2>' +
        '<p class="gate-why" id="pwaGateWhy">Instant one-tap logging, works offline, and pings you when a deadline is close.</p>' +
        '<div id="pwaGateSteps"></div>' +
        '<div class="gate-acts" id="pwaGateActs"></div>' +
        '<p class="pwa-note" id="pwaGateNote"></p>' +
      '</div>' +
    '</dialog>';
  }

  function dialogHtml() {
    return '<dialog id="pwaNotifDlg" aria-labelledby="pwaNotifTitle">' +
      '<h3 id="pwaNotifTitle">Notifications</h3>' +
      '<div class="dlg-scroll">' +
        '<div class="pwa-row"><div><b>Push on this device</b><span class="sub" id="pwaPushState">Checking…</span></div>' +
          '<input type="checkbox" id="pwaPushToggle" aria-label="Push on this device"></div>' +
        '<div class="pwa-row"><div><b>Nudges</b><span class="sub">When a pact-mate nudges you</span></div>' +
          '<input type="checkbox" id="pwaPrefNudges" data-pref="nudges" aria-label="Nudges"></div>' +
        '<div class="pwa-row"><div><b>Comments &amp; reactions</b><span class="sub">When someone comments on, replies to or likes your log, or passes you on the board</span></div>' +
          '<input type="checkbox" id="pwaPrefActivity" data-pref="activity" aria-label="Comments and reactions"></div>' +
        '<div class="pwa-row"><div><b>Pact chat</b><span class="sub">When someone posts in your pact chat</span></div>' +
          '<input type="checkbox" id="pwaPrefChat" data-pref="chat" aria-label="Pact chat"></div>' +
        '<div class="pwa-row"><div><b>Deadline reminders</b><span class="sub">When your pact ends in 3 days</span></div>' +
          '<input type="checkbox" id="pwaPrefDeadline" data-pref="deadline" aria-label="Deadline reminders"></div>' +
        '<div class="pwa-row"><div><b>Last day</b><span class="sub">On the final day if you haven\'t logged</span></div>' +
          '<input type="checkbox" id="pwaPrefLastDay" data-pref="last_day" aria-label="Last day reminders"></div>' +
        '<div class="pwa-row"><div><b>Quiet hours</b><span class="sub">Hold notifications between 9pm and 8am</span></div>' +
          '<input type="checkbox" id="pwaPrefQuiet" data-pref="quiet_hours" aria-label="Quiet hours"></div>' +
        '<div class="pwa-row"><div><b>This device</b><span class="sub" id="pwaDeviceState">Checking…</span></div>' +
          '<button type="button" class="btn sm ghost" id="pwaUnsub">Unsubscribe</button></div>' +
        '<p class="pwa-note" id="pwaNotifNote"></p>' +
      '</div>' +
      '<div class="acts"><button type="button" class="btn sm" id="pwaNotifClose">Done</button></div>' +
    '</dialog>';
  }

  function ensureUi() {
    if ($('#pwaOffline')) return;
    document.body.insertAdjacentHTML('beforeend',
      '<div id="pwaOffline" class="pwa-offline" role="status" aria-live="polite">Offline — logs will send when you\'re back.</div>' +
      '<div id="pwaUpdate" class="pwa-update" role="status" aria-live="polite"><span>New version ready</span><button type="button" id="pwaUpdateBtn">Refresh</button><button type="button" id="pwaUpdateDismiss" class="pwa-x" aria-label="Not now">×</button></div>' +
      dialogHtml() + gateHtml());

    $('#pwaUpdateBtn').onclick = function () { doRefresh(); };
    $('#pwaUpdateDismiss').onclick = function () { dismissUpdate(); };
    $('#pwaNotifClose').onclick = function () { var d = $('#pwaNotifDlg'); if (d) d.close(); };
    $('#pwaUnsub').onclick = function () { unsubscribe(); };
    $('#pwaPushToggle').onchange = function (e) {
      if (e.target.checked) subscribe(); else unsubscribe();
      e.target.blur();
    };
    Array.prototype.forEach.call(document.querySelectorAll('#pwaNotifDlg [data-pref]'), function (el) {
      el.onchange = function () { var p = {}; p[el.dataset.pref] = el.checked; savePrefs(p); };
    });
    var dlg = $('#pwaNotifDlg');
    if (dlg) dlg.addEventListener('close', function () { updateToast(); });
    var gate = $('#pwaGate');
    if (gate) gate.addEventListener('cancel', function (e) { e.preventDefault(); });   // Esc never skips the install step
    document.addEventListener('toggle', function (e) {
      if (e.target && e.target.tagName === 'DIALOG') updateToast();
    }, true);
  }

  function setAttr(el, cls, on) { if (el) el.classList.toggle(cls, !!on); }
  function removeEl(sel) { var el = $(sel); if (el) el.remove(); }

  /* offline banner + toast visibility */
  function syncOnline() {
    var off = navigator.onLine === false;
    document.documentElement.dataset.pwaOffline = off ? '1' : '';
    if (off) ensureUi();
    if ($('#pwaOffline')) $('#pwaOffline').classList.toggle('show', off);
  }
  function anyDialogOpen() { return !!document.querySelector('dialog[open]'); }
  function updateToast() {
    var el = $('#pwaUpdate');
    if (!el) return;
    var show = state.updating && !state.updateDismissed && !state.refreshing && !anyDialogOpen();
    el.classList.toggle('show', show);
  }
  function markUpdateAvailable() {
    if (!state.updating) state.updateDismissed = false;
    state.updating = true;
    ensureUi();
    updateToast();
  }
  function dismissUpdate() {
    state.updateDismissed = true;
    updateToast();
  }
  var reloading = false;
  /* Save any half-filled form before the reload so the new shell comes back to the same place. */
  function reloadNow() {
    if (reloading) return;
    reloading = true;
    state.refreshing = true;
    try { A.saveFormDrafts && A.saveFormDrafts(); } catch (e) {}
    location.reload();
  }
  function paintUpdateBtn(busy) {
    var b = $('#pwaUpdateBtn');
    if (!b) return;
    b.disabled = !!busy;
    b.textContent = busy ? 'Refreshing…' : 'Refresh';
  }
  /* Ask the waiting worker to take over; controllerchange reloads as soon as it does.
     The timeout is a fallback so a missed message can never leave the app on a stale shell. */
  function applyUpdate() {
    if (reloading) return;
    var waiting = swReg && swReg.waiting;
    if (waiting) {
      state.refreshing = true;
      try { waiting.postMessage({ type: 'SKIP_WAITING' }); } catch (e) {}
      setTimeout(function () { if (!reloading) reloadNow(); }, 4000);
    } else {
      reloadNow();
    }
  }
  function doRefresh() {
    if (reloading || state.refreshPending) return;
    state.refreshPending = true;
    paintUpdateBtn(true);
    var started = Date.now();
    (function waitForIdle() {
      var busy = false;
      try { busy = !!(A.busy); } catch (e) {}
      if (busy && Date.now() - started < 5000) { setTimeout(waitForIdle, 100); return; }
      state.refreshPending = false;
      applyUpdate();
    })();
  }

  /* home view extras: push prompt, pending rows (installing is handled by the gate) */
  function paintHome() {
    if (!A.me || window.__v !== 'home') return;

    if (!A.P) return;

    if (state.pushPrompt && pushSupported() && $('#logCard') && !$('#pwaPushPrompt')) {
      $('#logCard').insertAdjacentHTML('afterend',
        '<div class="card pwa-card" id="pwaPushPrompt">' +
          '<div class="pwa-ic">' + IC.bell + '</div>' +
          '<div class="pwa-txt"><b>Get a ping when it matters</b>' +
          '<span class="sub">Get a ping when someone nudges you or your pact\'s deadline is close.</span></div>' +
          '<div class="pwa-acts"><button type="button" class="btn sm hi" id="pwaPushGo">Turn on</button>' +
          '<button type="button" class="btn sm ghost" id="pwaPushNo">Not now</button></div>' +
        '</div>');
      $('#pwaPushGo').onclick = function () { subscribe(); };
      $('#pwaPushNo').onclick = function () { store.set(LS_ASKED, '1'); state.pushPrompt = false; removeEl('#pwaPushPrompt'); };
    } else if (!state.pushPrompt && $('#pwaPushPrompt')) removeEl('#pwaPushPrompt');

    // pending ("sending…") rows at the top of the feed
    var list = $('#feedCard .feedlist');
    if (list) {
      Array.prototype.forEach.call(list.querySelectorAll('.row-item.pending'), function (el) { el.remove(); });
      var q = (A.feedQ || '').trim();
      var items = state.pending.filter(function (it) { return it.pact_id === A.P.id && it.user_id === A.me.id; });
      if (items.length && !q) {
        list.insertAdjacentHTML('afterbegin', items.map(function (it, i) { return pendingRow(it, A.P, i); }).join(''));
      }
    }
  }

  function pendingRow(it, pact, i) {
    var phrase = '';
    try { phrase = A.phrase(pact, it.reps); } catch (e) { phrase = A.fmt(it.reps); }
    return '<div class="row-item pending" style="--n:' + Math.min(i, 10) + '" data-pending="' + A.esc(it.client_id) + '">' +
      A.avatar(A.me.id, 'md') +
      '<div class="who"><div class="top"><span><b>' + A.esc(A.me.name) + '</b> ' + phrase + '</span>' +
      '<span class="pchip" title="Waiting to send">sending…</span></div>' +
      (it.note ? '<div class="nt">' + A.esc(it.note) + '</div>' : '') +
      '</div></div>';
  }

  /* You view: a Notifications settings row */
  function paintYou() {
    if (!A.me || window.__v !== 'you') return;
    if ($('#pwaYouCard')) { paintYouCard(); return; }
    var host = $('#signOut2') || $('#main .ygrid .a-s');
    var html =
      '<div class="card pwa-setcard" id="pwaYouCard">' +
        '<button type="button" class="pwa-setrow" id="pwaNotifOpen" aria-haspopup="dialog">' +
          '<span class="pwa-set-ic">' + IC.bell + '</span>' +
          '<span class="pwa-set-txt"><b>Notifications</b><span class="sub" id="pwaYouTxt">Tap to turn on notifications for this device.</span></span>' +
          '<span class="pill" id="pwaYouPill">Off</span>' + IC.chev +
        '</button>' +
      '</div>';
    var wide = false;
    try { wide = matchMedia('(min-width:1024px)').matches; } catch (e) {}
    var anchor = wide ? null : $('#main .ygrid > .a-p');
    if (anchor) anchor.insertAdjacentHTML('afterend', html);
    else if (host) host.insertAdjacentHTML('beforebegin', html);
    else return;
    $('#pwaNotifOpen').onclick = openDialog;
    paintYouCard();
  }
  function paintYouCard() {
    var pill = $('#pwaYouPill'), txt = $('#pwaYouTxt');
    if (!pill) return;
    var s = state.pushStatus;
    var label = s === 'subscribed' ? 'On' : s === 'denied' ? 'Blocked' : s === 'unsupported' ? 'Unavailable' : 'Off';
    pill.textContent = label;
    pill.classList.toggle('up', s === 'subscribed');
    if (txt) txt.textContent = s === 'subscribed'
      ? 'On for this device. Tap to choose nudges, deadlines and quiet hours.'
      : s === 'denied' ? 'Blocked in your browser. Turn them back on for this site to get pings again.'
      : s === 'unsupported' ? 'This browser doesn\'t support push notifications — the app still works normally.'
      : 'Tap to turn on pings for nudges and deadlines.';
  }

  /* Alerts view: a prominent "Turn on notifications" banner until it is on */
  function paintAlerts() {
    if (!A.me || window.__v !== 'notifications') return;
    var s = state.pushStatus;
    var kind = (s === 'default' || s === 'granted') ? 'cta' : s === 'subscribed' ? 'on' : s === 'denied' ? 'blocked' : '';
    var el = $('#pwaAlertsBanner');
    if (!kind) { if (el) el.remove(); return; }
    if (el && el.dataset.k === kind) return;
    if (el) el.remove();
    var html = '';
    if (kind === 'cta') {
      html = '<div class="card pwa-card pwa-alert" id="pwaAlertsBanner" data-k="cta">' +
        '<div class="pwa-ic">' + IC.bell + '</div>' +
        '<div class="pwa-txt"><b>Turn on notifications</b><span class="sub">Get a ping when a pact-mate nudges you or your pact\'s deadline is close.</span></div>' +
        '<div class="pwa-acts"><button type="button" class="btn sm hi" id="pwaAlertsGo">Turn on notifications</button></div>' +
        '</div>';
    } else if (kind === 'on') {
      html = '<div class="card pwa-card pwa-alert" id="pwaAlertsBanner" data-k="on">' +
        '<div class="pwa-ic">' + IC.check + '</div>' +
        '<div class="pwa-txt"><b>Notifications are on</b><span class="sub">Nudges, comments, chat and deadline reminders will show up on this device.</span></div>' +
        '<div class="pwa-acts"><button type="button" class="btn sm ghost" id="pwaAlertsManage">Manage</button></div>' +
        '</div>';
    } else {
      html = '<div class="card pwa-card pwa-alert" id="pwaAlertsBanner" data-k="blocked">' +
        '<div class="pwa-ic">' + IC.bell + '</div>' +
        '<div class="pwa-txt"><b>Notifications are blocked</b><span class="sub">Allow notifications for this site in your browser settings to get pings.</span></div>' +
        '</div>';
    }
    var head = $('#main .page-title');
    if (head) head.insertAdjacentHTML('afterend', html);
    else if ($('#main .view')) $('#main .view').insertAdjacentHTML('afterbegin', html);
    else return;
    var go = $('#pwaAlertsGo'); if (go) go.onclick = function () { subscribe(); };
    var mg = $('#pwaAlertsManage'); if (mg) mg.onclick = openDialog;
  }

  function deviceLine() {
    var s = state.pushStatus;
    if (s === 'unsupported') return 'This browser does not support push notifications.';
    if (s === 'denied') return 'Blocked in your browser. Re-enable notifications for this site in your device settings.';
    if (s === 'subscribed') return state.serverReady ? 'Subscribed · notifications allowed' : 'Subscribed on this device · server setup pending';
    if (s === 'granted') return 'Allowed, but not subscribed on this device yet';
    if (s === 'default') return 'Not turned on yet';
    return 'Checking…';
  }
  function pushLine() {
    var s = state.pushStatus;
    if (s === 'unsupported') return 'Push is not supported in this browser.';
    if (s === 'denied') return 'Blocked — enable notifications for this site in settings.';
    if (s === 'subscribed') return 'On for this device';
    if (s === 'granted') return 'Allowed — flip this on to subscribe';
    if (s === 'default') return 'Off — we only ask after you log';
    return 'Checking…';
  }
  function paintDialog() {
    var d = $('#pwaNotifDlg'); if (!d) return;
    var t = $('#pwaPushToggle'); if (t) { t.checked = state.pushStatus === 'subscribed'; t.disabled = state.pushStatus === 'unsupported' || state.pushStatus === 'denied'; }
    var ps = $('#pwaPushState'); if (ps) ps.textContent = pushLine();
    var ds = $('#pwaDeviceState'); if (ds) ds.textContent = deviceLine();
    var un = $('#pwaUnsub'); if (un) un.classList.toggle('hidden', state.pushStatus !== 'subscribed');
    var prefs = state.prefs;
    var map = { pwaPrefNudges: 'nudges', pwaPrefActivity: 'activity', pwaPrefChat: 'chat', pwaPrefDeadline: 'deadline', pwaPrefLastDay: 'last_day', pwaPrefQuiet: 'quiet_hours' };
    Object.keys(map).forEach(function (id) {
      var el = document.getElementById(id);
      if (el) { el.checked = !!prefs[map[id]]; el.disabled = !A.me; }
    });
    var note = $('#pwaNotifNote');
    if (note) {
      note.textContent = !vapidOk() ? 'Push keys have not been added to config.js yet, so notifications cannot be switched on.'
        : !state.prefsAvailable ? 'Notification preferences will start saving after the next server update.'
        : '';
    }
  }
  async function openDialog() {
    ensureUi();
    paintDialog();
    await refreshPushState();
    paintDialog();
    var d = $('#pwaNotifDlg');
    if (d && !d.open) d.showModal();
    updateToast();
  }

  /* ---------- install gate ---------- */
  var PROMPT_WAIT = 6000;
  var gateTimer = null;
  function gateBlocked() {
    if (isStandalone()) return false;
    var v = store.get(LS_INSTALL);
    return v !== 'done' && v !== 'skipped';
  }
  /* how this browser has to be installed */
  function installPlatform() {
    if (state.deferredPrompt) return 'prompt';       // Chrome/Edge: native install prompt
    if (ios) return webview ? 'manual' : 'ios';      // Safari: Share -> Add to Home Screen
    if (webview) return 'manual';                    // in-app browsers cannot install at all
    if (chromium) return 'waiting';                  // Chrome/Edge/Samsung: prompt may still arrive
    return 'manual';                                 // Firefox and other browsers that cannot install
  }
  function armGateTimer() {
    clearTimeout(gateTimer);
    if (state.gateMode !== 'waiting' || state.deferredPrompt) return;
    gateTimer = setTimeout(function () {
      if (!state.gate || state.deferredPrompt || state.gateMode !== 'waiting') return;
      state.gateMode = 'manual';
      renderGate();
    }, PROMPT_WAIT);
  }
  function paintGate() {
    var g = $('#pwaGate');
    if (!g) return;
    if (!gateBlocked()) {
      clearTimeout(gateTimer);
      state.gate = false;
      if (g.open) { try { g.close(); } catch (e) {} }
      return;
    }
    if (!state.gateMode) { state.gate = true; state.gateMode = installPlatform(); }
    if (state.gateMode === 'waiting' && state.deferredPrompt) state.gateMode = 'prompt';
    state.gate = true;
    renderGate();
    if (!g.open) { try { g.showModal(); } catch (e) { try { g.show(); } catch (e2) {} } }
    armGateTimer();
  }
  function renderGate() {
    var steps = $('#pwaGateSteps'), acts = $('#pwaGateActs'), note = $('#pwaGateNote');
    var title = $('#pwaGateTitle'), why = $('#pwaGateWhy');
    if (!steps || !acts || !title || !why) return;
    var mode = state.gateMode || 'manual';
    var pitch = 'Instant one-tap logging, works offline, and pings you when a deadline is close.';
    if (mode === 'prompt' || mode === 'waiting') {
      title.textContent = 'Install Pact Party';
      why.textContent = pitch;
      steps.innerHTML = '';
      acts.innerHTML = '<button type="button" class="btn block hi" id="pwaGateInstall"' + (mode === 'waiting' ? ' disabled' : '') + '>' +
        (mode === 'waiting' ? 'Getting the installer ready…' : 'Install Pact Party') + '</button>';
      note.textContent = mode === 'waiting'
        ? 'Hang on a second — your browser is preparing the install.'
        : 'Free, and it opens like a normal app from your home screen.';
      var b = $('#pwaGateInstall');
      if (b) b.onclick = doInstall;
      return;
    }
    if (mode === 'ios') {
      title.textContent = 'Add Pact Party to your Home Screen';
      why.textContent = pitch;
      steps.innerHTML =
        '<ol class="gate-steps">' +
          '<li><span class="snum">1</span><span>Tap the <b>Share</b> button ' + IC.share + ' in Safari\'s toolbar</span></li>' +
          '<li><span class="snum">2</span><span>Scroll down and tap <b>Add to Home Screen</b></span></li>' +
          '<li><span class="snum">3</span><span>Tap <b>Add</b>, then open Pact Party from your home screen</span></li>' +
        '</ol>';
      acts.innerHTML = '';
      note.textContent = 'Safari installs apps this way — the home-screen app is Pact Party.';
      return;
    }
    // 'manual': the browser cannot offer an install prompt — explain, then let them through
    title.textContent = 'Install Pact Party';
    why.textContent = pitch;
    if (chromium && !webview) {
      steps.innerHTML =
        '<ol class="gate-steps">' +
          '<li><span class="snum">1</span><span>Open your browser menu <b>⋮</b> — or the install icon in the address bar</span></li>' +
          '<li><span class="snum">2</span><span>Choose <b>Install app</b> or <b>Add to Home screen</b></span></li>' +
        '</ol>';
      note.textContent = 'You can carry on in the browser if you\'d rather install later.';
    } else if (ios && webview) {
      steps.innerHTML =
        '<ol class="gate-steps">' +
          '<li><span class="snum">1</span><span>Tap <b>•••</b> and choose <b>Open in Safari</b></span></li>' +
          '<li><span class="snum">2</span><span>In Safari tap <b>Share</b> ' + IC.share + ', then <b>Add to Home Screen</b></span></li>' +
        '</ol>';
      note.textContent = 'In-app browsers can\'t install apps — Safari can.';
    } else {
      steps.innerHTML = '<p class="gate-manual">This browser can\'t install Pact Party. Open it in <b>Chrome</b> (Android or desktop) or <b>Safari</b> (iPhone), then install it there.</p>';
      note.textContent = 'You can keep using this browser tab for now.';
    }
    acts.innerHTML = '<button type="button" class="btn block ghost" id="pwaGateContinue">Continue in browser</button>';
    var c = $('#pwaGateContinue');
    if (c) c.onclick = continueInBrowser;
  }
  function continueInBrowser() {
    store.set(LS_INSTALL, 'skipped');
    clearTimeout(gateTimer);
    state.gate = false;
    var g = $('#pwaGate');
    if (g && g.open) { try { g.close(); } catch (e) {} }
  }
  async function doInstall() {
    var dp = state.deferredPrompt;
    if (!dp) return;
    var btn = $('#pwaGateInstall');
    if (btn) btn.disabled = true;
    var accepted = false;
    try {
      dp.prompt();
      var choice = await dp.userChoice;
      accepted = !!(choice && choice.outcome === 'accepted');
    } catch (e) {}
    state.deferredPrompt = null;                    // the same prompt object can only be used once
    if (accepted) {
      store.set(LS_INSTALL, 'done');
      clearTimeout(gateTimer);
      state.gate = false;
      var g = $('#pwaGate');
      if (g && g.open) { try { g.close(); } catch (e) {} }
      return;
    }
    // the browser won't show that prompt again: fall back to manual instructions
    state.gateMode = 'manual';
    renderGate();
  }
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    state.deferredPrompt = e;
    if (state.gate && state.gateMode !== 'prompt') { state.gateMode = 'prompt'; renderGate(); }
  });
  window.addEventListener('appinstalled', function () {
    store.set(LS_INSTALL, 'done');
    clearTimeout(gateTimer);
    state.gate = false;
    state.deferredPrompt = null;
    var g = $('#pwaGate');
    if (g && g.open) { try { g.close(); } catch (e) {} }
  });

  /* ---------- service worker ---------- */
  var swReg = null;
  function wireWaiting(reg) {
    if (!reg || !reg.waiting) return;
    if (navigator.serviceWorker.controller) {
      markUpdateAvailable();
    } else {
      // No worker is controlling this page yet (rare first-run edge where an older worker is
      // still waiting). Let it take over silently so the app is never stuck on a stale shell.
      try { reg.waiting.postMessage({ type: 'SKIP_WAITING' }); } catch (e) {}
    }
  }
  /* The browser only checks for a new worker on navigation; an installed app or a long-lived
     tab would otherwise not notice a deploy for hours. Check when the person comes back. */
  function checkForUpdate() {
    if (!swReg || navigator.onLine === false || document.hidden) return;
    if (swReg.waiting) { wireWaiting(swReg); return; }
    try { swReg.update().catch(function () {}); } catch (e) {}
  }
  function registerSW() {
    if (!('serviceWorker' in navigator)) return;
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(function (reg) {
      swReg = reg;
      wireWaiting(reg);
      reg.addEventListener('updatefound', function () {
        var nw = reg.installing;
        if (!nw) return;
        nw.addEventListener('statechange', function () {
          if (nw.state === 'installed' && navigator.serviceWorker.controller) markUpdateAvailable();
        });
      });
    }).catch(function () { /* the app works fine without a worker */ });
    var hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (reloading) return;
      // The first install claims this page too (clients.claim), so a reload here would throw
      // away a fresh visitor's typing. Remember it and treat the next change as an update.
      if (!hadController) { hadController = true; return; }
      if (state.refreshing || state.refreshPending) { reloadNow(); return; }
      // Another tab (or the browser) activated the update. Never blow away typing here:
      // show the refresh prompt so it is applied when the person is ready.
      markUpdateAvailable();
    });
    navigator.serviceWorker.addEventListener('message', function (e) {
      var d = (e && e.data) || {};
      if (d.type === 'pwa-navigate' && d.url) { try { location.href = d.url; } catch (err) {} }
      else if (d.type === 'pwa-flush-queue') flush();
      else if (d.type === 'pwa-queue-changed') { if (A.me) afterQueueChange(); }
      else if (d.type === 'pwa-resubscribe' && d.subscription) {
        var j = d.subscription;
        saveToken({ endpoint: j.endpoint, p256dh: j.keys && j.keys.p256dh, auth: j.keys && j.keys.auth });
      }
    });
    if (navigator.serviceWorker.controller) { drainSwDropped(); }
  }

  /* ---------- badge + tab title ---------- */
  function setUnread(n) {
    var count = (window.__v === 'notifications') ? 0 : (n | 0);
    var title = count > 0 ? '(' + count + ') Pact Party' : 'Pact Party';
    if (document.title !== title) document.title = title;
    try {
      if (count > 0) { if (typeof navigator.setAppBadge === 'function') { var p = navigator.setAppBadge(count); if (p && p.catch) p.catch(function () {}); } }
      else if (typeof navigator.clearAppBadge === 'function') { var q = navigator.clearAppBadge(); if (q && q.catch) q.catch(function () {}); }
    } catch (e) {}
  }

  /* ---------- render hook (called at the end of the app's render) ---------- */
  function onRender() {
    if (!A.me) { setUnread(0); return; }
    ensureUi();
    syncOnline();
    paintHome();
    paintAlerts();
    paintYou();
    updateToast();
  }

  /* ---------- app lifecycle hooks ---------- */
  async function setUser(user) {
    state.user = user || null;
    if (!user) {
      state.pending = []; state.pushPrompt = false; state.registeredEndpoint = '';
      var d = $('#pwaNotifDlg'); if (d && d.open) d.close();
      setUnread(0);
      // The service worker must not keep uploading this person's queued logs after sign-out.
      await idbOp('meta', 'readwrite', function (s) { return s.delete('session'); }).catch(function () {});
      await pruneDevice();
      await refreshPushState();
      return;
    }
    ensureUi();
    await refreshPending();
    await refreshPushState();
    paintAlerts(); paintYouCard(); paintGate();
    writeSessionMeta();
    consumePendingSubscription();
    flushPendingPrune();
    ensureSubscription().then(flushPendingToken);
    loadPrefs().then(function () { paintDialog(); });
    syncOnline();
    flush();
  }

  async function onVisible() {
    syncOnline();
    if (navigator.onLine !== false) flush();
    paintGate();
    checkForUpdate();
    if (!A.me) return;
    var before = state.pushStatus;
    await flushPendingPrune();
    await flushPendingToken();
    await ensureSubscription();
    await refreshPushState();
    if (before !== state.pushStatus) { paintDialog(); onRender(); }
  }

  /* ---------- boot ---------- */
  ensureUi();
  paintGate();
  syncOnline();
  // Register the worker once the first screen has had the connection to itself.
  if (document.readyState === 'complete') setTimeout(registerSW, 400);
  else window.addEventListener('load', function () { setTimeout(registerSW, 400); }, { once: true });
  window.addEventListener('online', function () { syncOnline(); flush(); flushPendingPrune(); ensureSubscription().then(flushPendingToken); checkForUpdate(); });
  window.addEventListener('offline', function () { syncOnline(); });
  window.addEventListener('focus', checkForUpdate);
  setInterval(checkForUpdate, 15 * 60 * 1000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) onVisible(); });
  if (A.me) setUser(A.me);

  window.PACT_PWA = {
    log: log,
    onRender: onRender,
    setUnread: setUnread,
    setUser: setUser,
    flush: flush,
    subscribe: subscribe,
    unsubscribe: unsubscribe,
    state: state
  };
})();
