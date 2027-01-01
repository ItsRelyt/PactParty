/* Pact Party — The Anywhere Drop (frontend).
   Install UX, offline log queue, push client, notification preferences, app badge.
   Loaded with a plain <script> after the app script; it only adds behaviour and never
   changes how the existing app renders. Talks to the app through window.PACT_APP. */
(function () {
  'use strict';
  var A = window.PACT_APP || {};
  var CFG = window.PACT_CONFIG || {};
  var $ = function (s) { return document.querySelector(s); };

  var LS_INSTALL = 'pp-install', LS_IOS = 'pp-ios', LS_ASKED = 'pp-push-asked', LS_LOGGED = 'pp-logged';
  var ios = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  var store = {
    get: function (k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set: function (k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  };
  function isStandalone() { return matchMedia('(display-mode: standalone)').matches || navigator.standalone === true; }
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
    installCard: false,
    iosCard: false,
    pushPrompt: false,
    pending: [],
    prefs: { nudges: true, deadline: true, last_day: true, quiet_hours: true },
    prefsAvailable: true,
    serverReady: true,
    pushStatus: 'unknown',
    updating: false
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
    if (!store.get(LS_LOGGED)) {
      store.set(LS_LOGGED, '1');
    }
    if (ios && !isStandalone() && !store.get(LS_IOS)) state.iosCard = true;
    maybePushPrompt();
  }
  async function maybePushPrompt() {
    if (!pushSupported() || !vapidOk() || store.get(LS_ASKED)) { state.pushPrompt = false; return; }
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
    var items = await queueAll();
    items = items.filter(function (it) { return it.user_id === A.me.id; }).sort(function (a, b) { return (a.queued_at || 0) - (b.queued_at || 0); });
    if (!items.length) { drainSwDropped(); return; }
    flushing = true;
    var sent = 0, dropped = 0, added = [];
    try {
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
  async function refreshPushState() {
    if (!pushSupported()) { state.pushStatus = 'unsupported'; return; }
    var perm = Notification.permission;
    if (perm === 'denied') { state.pushStatus = 'denied'; return; }
    if (perm !== 'granted') { state.pushStatus = 'default'; return; }
    var reg = await getSW();
    var sub = null;
    try { if (reg) sub = await reg.pushManager.getSubscription(); } catch (e) {}
    state.sub = sub;
    state.pushStatus = sub ? 'subscribed' : 'granted';
  }
  async function saveToken(keys) {
    if (!A.me || !keys || !keys.endpoint) return;
    var row = {
      user_id: A.me.id, endpoint: keys.endpoint, p256dh: keys.p256dh, auth: keys.auth,
      user_agent: (navigator.userAgent || '').slice(0, 240), last_seen: new Date().toISOString(), enabled: true
    };
    try {
      await db().from('device_tokens').delete().eq('endpoint', keys.endpoint);
      var res = await db().from('device_tokens').insert(row);
      if (res && res.error) {
        if (isMissingTable(res.error)) state.serverReady = false;
        else if (!isDuplicate(res.error)) console.debug('device_tokens', res.error.message);
      }
    } catch (e) { state.serverReady = false; }
  }
  async function subscribe() {
    if (!pushSupported()) { A.toast && A.toast("This browser can't show notifications"); return false; }
    if (!vapidOk()) { A.toast && A.toast('Push is not configured yet', 3200); return false; }
    var perm = Notification.permission;
    if (perm !== 'granted') { try { perm = await Notification.requestPermission(); } catch (e) { perm = 'denied'; } }
    if (perm !== 'granted') { store.set(LS_ASKED, '1'); state.pushPrompt = false; await refreshPushState(); paintDialog(); onRender(); return false; }
    try {
      var reg = await navigator.serviceWorker.ready;
      var sub = await reg.pushManager.getSubscription();
      if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64ToUint8Array(CFG.vapidPublicKey) });
      var j = sub.toJSON();
      await saveToken({ endpoint: j.endpoint, p256dh: j.keys && j.keys.p256dh, auth: j.keys && j.keys.auth });
      state.sub = sub;
      store.set(LS_ASKED, '1');
      state.pushPrompt = false;
      await refreshPushState();
      paintDialog(); onRender();
      A.toast && A.toast('Notifications on for this device');
      return true;
    } catch (e) {
      await refreshPushState();
      paintDialog(); onRender();
      A.toast && A.toast('Could not turn on notifications on this device', 3600);
      return false;
    }
  }
  async function unsubscribe() {
    var endpoint = null;
    try {
      var reg = await getSW();
      var sub = reg ? await reg.pushManager.getSubscription() : null;
      if (sub) { endpoint = sub.endpoint; try { await sub.unsubscribe(); } catch (e) {} }
    } catch (e) {}
    if (endpoint) { try { await db().from('device_tokens').delete().eq('endpoint', endpoint); } catch (e) {} }
    state.sub = null;
    store.set(LS_ASKED, '');               // the prompt can come back on the next log
    await refreshPushState();
    paintDialog(); onRender();
    A.toast && A.toast('Notifications off for this device');
  }
  async function refreshLastSeen() {
    if (!pushSupported() || Notification.permission !== 'granted' || !A.me) return;
    var reg = await getSW();
    if (!reg) return;
    try {
      var sub = await reg.pushManager.getSubscription();
      if (!sub) return;
      state.sub = sub;
      await db().from('device_tokens').update({ last_seen: new Date().toISOString(), enabled: true }).eq('endpoint', sub.endpoint);
    } catch (e) {}
  }

  /* ---------- notification preferences ---------- */
  function isMissingPrefs(e) { return isMissingTable(e); }
  async function loadPrefs() {
    state.prefs = { nudges: true, deadline: true, last_day: true, quiet_hours: true };
    state.prefsAvailable = true;
    if (!A.me) return;
    try {
      var res = await db().from('notification_prefs').select('nudges,deadline,last_day,quiet_hours').eq('user_id', A.me.id).maybeSingle();
      if (res.error) { if (isMissingPrefs(res.error)) state.prefsAvailable = false; return; }
      var d = res.data;
      if (d) state.prefs = { nudges: !!d.nudges, deadline: !!d.deadline, last_day: !!d.last_day, quiet_hours: !!d.quiet_hours };
    } catch (e) { state.prefsAvailable = false; }
  }
  async function savePrefs(patch) {
    state.prefs = Object.assign({}, state.prefs, patch);
    paintDialog();
    if (!A.me || !state.prefsAvailable) return;
    try {
      var res = await db().from('notification_prefs').upsert(Object.assign({
        user_id: A.me.id, updated_at: new Date().toISOString()
      }, state.prefs), { onConflict: 'user_id' });
      if (res && res.error) {
        if (isMissingPrefs(res.error)) { state.prefsAvailable = false; paintDialog(); }
        else A.toast && A.toast("Couldn't save that setting", 3000);
      }
    } catch (e) { A.toast && A.toast("Couldn't save that setting", 3000); }
  }

  /* ---------- UI: banner, update toast, cards, settings dialog ---------- */
  var IC = {
    bell: '<svg viewBox="0 0 24 24"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0"/></svg>',
    share: '<svg class="share-glyph" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15V3M8 7l4-4 4 4M4 13v6a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6"/></svg>',
    plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>'
  };

  function dialogHtml() {
    return '<dialog id="pwaNotifDlg" aria-labelledby="pwaNotifTitle">' +
      '<h3 id="pwaNotifTitle">Notifications</h3>' +
      '<div class="dlg-scroll">' +
        '<div class="pwa-row"><div><b>Push on this device</b><span class="sub" id="pwaPushState">Checking…</span></div>' +
          '<input type="checkbox" id="pwaPushToggle" aria-label="Push on this device"></div>' +
        '<div class="pwa-row"><div><b>Nudges</b><span class="sub">When a pact-mate nudges you</span></div>' +
          '<input type="checkbox" id="pwaPrefNudges" data-pref="nudges" aria-label="Nudges"></div>' +
        '<div class="pwa-row"><div><b>Deadline reminders</b><span class="sub">When your pact ends in 3 days</span></div>' +
          '<input type="checkbox" id="pwaPrefDeadline" data-pref="deadline" aria-label="Deadline reminders"></div>' +
        '<div class="pwa-row"><div><b>Last day</b><span class="sub">On the final day if you haven\'t logged</span></div>' +
          '<input type="checkbox" id="pwaPrefLastDay" data-pref="last_day" aria-label="Last day reminders"></div>' +
        '<div class="pwa-row"><div><b>Quiet hours</b><span class="sub">Hold notifications between 10pm and 7am</span></div>' +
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
      '<div id="pwaUpdate" class="pwa-update" role="status"><span>New version ready</span><button type="button" id="pwaUpdateBtn">Refresh</button></div>' +
      dialogHtml());

    $('#pwaUpdateBtn').onclick = function () { doRefresh(); };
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
    var show = state.updating && !anyDialogOpen();
    el.classList.toggle('show', show);
  }
  function showUpdate() {
    state.updating = true;
    ensureUi();
    updateToast();
  }
  var reloading = false;
  function doRefresh() {
    var waiting = swReg && swReg.waiting;
    if (waiting) {
      try { waiting.postMessage({ type: 'SKIP_WAITING' }); } catch (e) {}
      setTimeout(function () { if (!reloading) { reloading = true; location.reload(); } }, 1500);
    } else {
      reloading = true;
      location.reload();
    }
  }

  /* home view extras: install card, iOS card, push prompt, pending rows */
  function homeInsert(html) {
    var hero = $('#main .hero');
    if (hero) { hero.insertAdjacentHTML('afterend', html); return true; }
    var view = $('#main .view');
    if (view) { view.insertAdjacentHTML('afterbegin', html); return true; }
    return false;
  }
  function paintHome() {
    if (!A.me || window.__v !== 'home') return;

    if (state.installCard && !isStandalone() && !store.get(LS_INSTALL) && !$('#pwaInstall')) {
      if (homeInsert(
        '<div class="card pwa-card" id="pwaInstall" style="order:-1">' +
          '<div class="pwa-ic"><img src="icons/icon-192.png" alt="" width="44" height="44"></div>' +
          '<div class="pwa-txt"><b>Install Pact Party for quick logging</b><span class="sub">One tap from your home screen — works offline.</span></div>' +
          '<div class="pwa-acts"><button type="button" class="btn sm hi" id="pwaInstallGo">Install</button>' +
          '<button type="button" class="btn sm ghost" id="pwaInstallNo">Not now</button></div>' +
        '</div>')) {
        $('#pwaInstallGo').onclick = doInstall;
        $('#pwaInstallNo').onclick = function () { store.set(LS_INSTALL, 'dismissed'); state.installCard = false; state.deferredPrompt = null; removeEl('#pwaInstall'); };
      }
    }

    if (state.iosCard && !isStandalone() && !store.get(LS_IOS) && !$('#pwaIos')) {
      if (homeInsert(
        '<div class="card pwa-card" id="pwaIos" style="order:-1">' +
          '<div class="pwa-ic"><img src="icons/apple-touch-icon-180.png" alt="" width="44" height="44"></div>' +
          '<div class="pwa-txt"><b>Add Pact Party to your home screen</b>' +
          '<span class="sub">Tap ' + IC.share + ' Share, then <b>Add to Home Screen</b>.</span></div>' +
          '<div class="pwa-acts"><button type="button" class="btn sm hi" id="pwaIosGot">Got it</button>' +
          '<button type="button" class="btn sm ghost" id="pwaIosNo">Don\'t remind me</button></div>' +
        '</div>')) {
        var done = function (v) { store.set(LS_IOS, v); state.iosCard = false; removeEl('#pwaIos'); };
        $('#pwaIosGot').onclick = function () { done('done'); };
        $('#pwaIosNo').onclick = function () { done('never'); };
      }
    }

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

  /* You view: a Notifications card */
  function paintYou() {
    if (!A.me || window.__v !== 'you') return;
    if ($('#pwaYouCard')) { paintYouCard(); return; }
    var host = $('#signOut2') || $('#main .ygrid .a-s');
    if (!host) return;
    host.insertAdjacentHTML('beforebegin',
      '<div class="card" id="pwaYouCard">' +
        '<div class="row"><h3>Notifications</h3><span class="pill" id="pwaYouPill">Off</span></div>' +
        '<p class="sub" style="margin-top:8px" id="pwaYouTxt">Get a ping when someone nudges you or your pact\'s deadline is close.</p>' +
        '<div class="btnrow" style="margin-top:14px"><button type="button" class="btn sm" id="pwaNotifOpen">Notification settings</button></div>' +
      '</div>');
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
      ? 'Push is on for this device. You get nudges, and deadline reminders you asked for.'
      : s === 'denied' ? 'Notifications are blocked for this site. Turn them back on in your browser\'s site settings.'
      : s === 'unsupported' ? 'This browser doesn\'t support push notifications — the app still works normally.'
      : 'Get a ping when someone nudges you or your pact\'s deadline is close.';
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
    var map = { pwaPrefNudges: 'nudges', pwaPrefDeadline: 'deadline', pwaPrefLastDay: 'last_day', pwaPrefQuiet: 'quiet_hours' };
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

  /* ---------- install ---------- */
  async function doInstall() {
    var dp = state.deferredPrompt;
    state.installCard = false;
    removeEl('#pwaInstall');
    if (!dp) return;
    try {
      dp.prompt();
      var choice = await dp.userChoice;
      store.set(LS_INSTALL, choice && choice.outcome === 'accepted' ? 'done' : 'dismissed');
    } catch (e) {}
    state.deferredPrompt = null;
  }
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    state.deferredPrompt = e;
    if (store.get(LS_INSTALL) || isStandalone()) return;
    state.installCard = true;
    if (A.me) { ensureUi(); paintHome(); }
  });
  window.addEventListener('appinstalled', function () {
    store.set(LS_INSTALL, 'done');
    state.installCard = false;
    removeEl('#pwaInstall');
  });

  /* ---------- service worker ---------- */
  var swReg = null;
  function registerSW() {
    if (!('serviceWorker' in navigator)) return;
    navigator.serviceWorker.register('sw.js').then(function (reg) {
      swReg = reg;
      if (reg.waiting && navigator.serviceWorker.controller) showUpdate();
      reg.addEventListener('updatefound', function () {
        var nw = reg.installing;
        if (!nw) return;
        nw.addEventListener('statechange', function () {
          if (nw.state === 'installed' && navigator.serviceWorker.controller) showUpdate();
        });
      });
    }).catch(function () { /* the app works fine without a worker */ });
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (reloading) return;
      reloading = true;
      location.reload();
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
    paintYou();
    updateToast();
  }

  /* ---------- app lifecycle hooks ---------- */
  async function setUser(user) {
    state.user = user || null;
    if (!user) {
      state.pending = []; state.pushPrompt = false; state.iosCard = false; state.installCard = false;
      var d = $('#pwaNotifDlg'); if (d && d.open) d.close();
      setUnread(0);
      return;
    }
    ensureUi();
    await refreshPending();
    await refreshPushState();
    writeSessionMeta();
    refreshLastSeen();
    loadPrefs().then(function () { paintDialog(); });
    if (isStandalone() && !store.get(LS_INSTALL)) store.set(LS_INSTALL, 'done');
    if (store.get(LS_INSTALL) === 'done' || isStandalone()) state.installCard = false;
    syncOnline();
    flush();
  }

  /* ---------- boot ---------- */
  ensureUi();
  syncOnline();
  registerSW();
  window.addEventListener('online', function () { syncOnline(); flush(); });
  window.addEventListener('offline', function () { syncOnline(); });
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) return;
    syncOnline();
    if (navigator.onLine !== false) flush();
  });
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
