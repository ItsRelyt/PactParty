/* Test double for @supabase/supabase-js, served in place of the CDN bundle by the recap
   e2e harness. It implements only the query-builder surface the app (and js/pwa.js) uses,
   backed by window.__MOCK.tables. No network, no production writes. */
(function () {
  const M = window.__MOCK || (window.__MOCK = { tables: {}, user: null, wrappedMissing: false, wrappedWrites: [], rpcs: [] });
  let nextId = 50000;
  const clone = x => (x == null ? x : JSON.parse(JSON.stringify(x)));
  const cmp = (a, b) => (a === b ? 0 : a == null ? -1 : b == null ? 1 : a < b ? -1 : 1);

  function builder(table) {
    const st = { table, mode: 'select', filters: [], orders: [], range: null, limit: null, single: null, payload: null, returning: false, conflict: null, count: false };
    const q = {};
    const exec = () => {
      if (table === 'wrapped_views' && M.wrappedMissing) {
        return { data: null, count: null, error: { code: '42P01', message: 'relation "public.wrapped_views" does not exist' } };
      }
      if (!M.tables[table]) M.tables[table] = [];
      const arr = M.tables[table];
      const match = row => st.filters.every(f => {
        if (f.op === 'eq') return row[f.col] === f.val;
        if (f.op === 'neq') return row[f.col] !== f.val;
        if (f.op === 'in') return (f.val || []).includes(row[f.col]);
        return true;
      });
      if (st.mode === 'insert') {
        const rows = (Array.isArray(st.payload) ? st.payload : [st.payload]).map(r => {
          const row = clone(r);
          if (row.id == null) row.id = nextId++;
          if (row.created_at == null) row.created_at = new Date().toISOString();
          arr.push(row);
          return clone(row);
        });
        return { data: st.single ? rows[0] : rows, count: null, error: null };
      }
      if (st.mode === 'upsert') {
        if (table === 'wrapped_views') M.wrappedWrites.push(clone(st.payload));
        const keys = String(st.conflict || 'id').split(',').map(s => s.trim());
        const row = clone(st.payload);
        const i = arr.findIndex(r => keys.every(k => r[k] === row[k]));
        if (i >= 0) arr[i] = Object.assign({}, arr[i], row); else arr.push(row);
        return { data: null, count: null, error: null };
      }
      if (st.mode === 'update') {
        const rows = arr.filter(match);
        rows.forEach(r => Object.assign(r, clone(st.payload)));
        return { data: st.returning ? clone(rows) : null, count: null, error: null };
      }
      if (st.mode === 'delete') {
        for (let i = arr.length - 1; i >= 0; i--) if (match(arr[i])) arr.splice(i, 1);
        return { data: null, count: null, error: null };
      }
      let rows = arr.filter(match);
      for (const o of st.orders.slice().reverse()) {
        rows = rows.slice().sort((a, b) => (o.ascending === false ? -1 : 1) * cmp(a[o.col], b[o.col]));
      }
      const count = st.count ? rows.length : null;
      if (st.limit != null) rows = rows.slice(0, st.limit);
      if (st.range) rows = rows.slice(st.range[0], st.range[1] + 1);
      rows = clone(rows);
      if (st.single) return { data: rows[0] || null, count: null, error: null };
      return { data: rows, count, error: null };
    };
    q.then = (a, b) => Promise.resolve().then(exec).then(a, b);
    q.catch = b => q.then(undefined, b);
    q.finally = f => q.then(v => { f(); return v; });
    const chain = (k, fn) => { q[k] = (...a) => { fn(...a); return q; }; };
    chain('select', (cols, opts) => { if (opts && opts.count) st.count = true; if (st.mode !== 'select') st.returning = true; });
    chain('order', (col, opts) => st.orders.push({ col, ascending: !(opts && opts.ascending === false) }));
    chain('eq', (col, val) => st.filters.push({ op: 'eq', col, val }));
    chain('neq', (col, val) => st.filters.push({ op: 'neq', col, val }));
    chain('in', (col, val) => st.filters.push({ op: 'in', col, val: val || [] }));
    chain('match', o => Object.keys(o || {}).forEach(k => st.filters.push({ op: 'eq', col: k, val: o[k] })));
    chain('limit', n => { st.limit = n; });
    chain('range', (a, b) => { st.range = [a, b]; });
    chain('single', () => { st.single = 'single'; });
    chain('maybeSingle', () => { st.single = 'maybe'; });
    chain('insert', rows => { st.mode = 'insert'; st.payload = rows; });
    chain('update', o => { st.mode = 'update'; st.payload = o; });
    chain('delete', () => { st.mode = 'delete'; });
    chain('upsert', (row, opts) => { st.mode = 'upsert'; st.payload = row; st.conflict = opts && opts.onConflict; });
    return q;
  }

  function createClient() {
    const user = M.user || { id: 'u-me', email: 'tyler@example.com', user_metadata: { name: 'Tyler', tutorial: 'done' } };
    const session = { user, access_token: 'mock-token', expires_at: Math.floor(Date.now() / 1000) + 3600 };
    const channel = () => {
      const ch = {
        on() { return ch; },
        subscribe(cb) { M.channelCb = cb; if (cb) setTimeout(() => { try { cb('SUBSCRIBED'); } catch (e) {} }, 0); return ch; },
        unsubscribe() {}
      };
      return ch;
    };
    return {
      from: builder,
      rpc: async (name, args) => { M.rpcs.push({ name, args }); return { data: null, error: null }; },
      channel,
      removeChannel: async () => ({}),
      auth: {
        onAuthStateChange(cb) { setTimeout(() => { try { cb('SIGNED_IN', session); } catch (e) {} }, 0); return { data: { subscription: { unsubscribe() {} } } }; },
        getSession: async () => ({ data: { session }, error: null }),
        getUser: async () => ({ data: { user }, error: null }),
        signOut: async () => ({ error: null }),
        updateUser: async () => ({ data: { user }, error: null }),
        signInWithPassword: async () => ({ data: null, error: { message: 'mock auth' } }),
        signUp: async () => ({ data: null, error: { message: 'mock auth' } })
      },
      storage: {
        from: () => ({
          upload: async () => ({ data: { path: 'mock' }, error: null }),
          getPublicUrl: () => ({ data: { publicUrl: '' } }),
          remove: async () => ({ data: null, error: null })
        })
      }
    };
  }

  window.supabase = { createClient };
})();
