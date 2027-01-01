/* Pact Party docs — tiny, dependency-free behaviour: theme, nav, scrollspy, search, copy. */
(function () {
  'use strict';
  var doc = document.documentElement;
  var LS_THEME = 'ppdocs-theme';
  var root = document.getElementById('app');
  void root;

  /* ---------- theme ---------- */
  try { var t = localStorage.getItem(LS_THEME); if (t) doc.dataset.theme = t; } catch (e) {}
  var themeBtn = document.getElementById('themeBtn');
  function paintThemeBtn() {
    if (!themeBtn) return;
    var dark = doc.dataset.theme ? doc.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
    themeBtn.textContent = dark ? '☀ light' : '☾ dark';
  }
  if (themeBtn) {
    paintThemeBtn();
    themeBtn.onclick = function () {
      var dark = doc.dataset.theme ? doc.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
      var next = dark ? 'light' : 'dark';
      doc.dataset.theme = next;
      try { localStorage.setItem(LS_THEME, next); } catch (e) {}
      paintThemeBtn();
    };
  }

  /* ---------- mobile nav ---------- */
  var menuBtn = document.getElementById('menuBtn');
  if (menuBtn) menuBtn.onclick = function () { document.body.classList.toggle('nav-open'); };
  document.addEventListener('click', function (e) {
    if (document.body.classList.contains('nav-open') && e.target.classList && e.target.classList.contains('navlink')) {
      document.body.classList.remove('nav-open');
    }
  });

  /* ---------- copy buttons ---------- */
  document.querySelectorAll('.code').forEach(function (box) {
    var btn = box.querySelector('button.copy');
    var pre = box.querySelector('pre');
    if (!btn || !pre) return;
    btn.onclick = function () {
      var text = pre.innerText;
      function done() { btn.textContent = 'copied'; setTimeout(function () { btn.textContent = 'copy'; }, 1400); }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, function () { fallback(text, done); });
      } else fallback(text, done);
    };
  });
  function fallback(text, done) {
    var ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); } catch (e) {}
    ta.remove(); done();
  }

  /* ---------- search index ---------- */
  var sections = Array.prototype.slice.call(document.querySelectorAll('main section'));
  var navLinks = Array.prototype.slice.call(document.querySelectorAll('.navlink'));
  var index = [];
  function push(section, el, kind) {
    var text = (el.textContent || '').replace(/\s+/g, ' ').trim();
    if (!text) return;
    index.push({
      section: section.id,
      sectionTitle: section.querySelector('h2') ? section.querySelector('h2').childNodes[0].textContent.trim() : section.id,
      kind: kind,
      title: kind === 'section' ? text : (el.querySelector('h4') ? el.querySelector('h4').childNodes[0].textContent.trim() : text.slice(0, 70)),
      body: text
    });
  }
  sections.forEach(function (s) {
    var h2 = s.querySelector('h2');
    if (h2) push(s, h2, 'section');
    s.querySelectorAll('h3').forEach(function (h) { push(s, h, 'heading'); });
    s.querySelectorAll('.feature').forEach(function (f) { push(s, f, 'feature'); });
    s.querySelectorAll('.callout').forEach(function (c) { push(s, c, 'note'); });
  });

  var input = document.getElementById('q');
  var results = document.getElementById('results');
  var sel = -1, current = [];

  function render(q) {
    q = q.trim().toLowerCase();
    if (!q) { results.classList.remove('open'); results.innerHTML = ''; current = []; return; }
    var words = q.split(/\s+/).filter(Boolean);
    var scored = [];
    index.forEach(function (item) {
      var hay = (item.title + ' ' + item.body + ' ' + item.sectionTitle).toLowerCase();
      var score = 0, ok = true;
      words.forEach(function (w) {
        var i = hay.indexOf(w);
        if (i < 0) { ok = false; return; }
        score += (item.title.toLowerCase().indexOf(w) >= 0 ? 8 : 2);
        score += Math.max(0, 3 - i / 200);
      });
      if (ok) scored.push({ item: item, score: score });
    });
    scored.sort(function (a, b) { return b.score - a.score; });
    current = scored.slice(0, 10).map(function (x) { return x.item; });
    sel = -1;
    if (!current.length) {
      results.innerHTML = '<div class="empty">No match for “' + esc(q) + '” — try “push”, “quiet hours”, “cache”, “RLS”.</div>';
      results.classList.add('open');
      return;
    }
    results.innerHTML = current.map(function (item, i) {
      return '<a href="#' + item.section + '" data-i="' + i + '"><div class="rt">' +
        esc(item.title) + '</div><div class="rs">' + esc(item.sectionTitle) + ' · ' + item.kind + '</div></a>';
    }).join('');
    results.classList.add('open');
    Array.prototype.forEach.call(results.querySelectorAll('a'), function (a) {
      a.onclick = function () { results.classList.remove('open'); input.blur(); };
    });
  }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]; }); }

  if (input && results) {
    input.addEventListener('input', function () { render(input.value); });
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { input.value = ''; render(''); input.blur(); }
      if (!current.length) return;
      if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(current.length - 1, sel + 1); mark(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(0, sel - 1); mark(); }
      else if (e.key === 'Enter') {
        e.preventDefault();
        var pick = current[sel < 0 ? 0 : sel];
        if (pick) { location.hash = '#' + pick.section; results.classList.remove('open'); input.blur(); }
      }
    });
    function mark() {
      Array.prototype.forEach.call(results.querySelectorAll('a'), function (a, i) { a.classList.toggle('sel', i === sel); });
      var el = results.querySelector('a.sel'); if (el) el.scrollIntoView({ block: 'nearest' });
    }
    document.addEventListener('keydown', function (e) {
      var tag = (e.target && e.target.tagName) || '';
      if (e.key === '/' && tag !== 'INPUT' && tag !== 'TEXTAREA' && !/^(INPUT|TEXTAREA)$/.test(tag)) {
        e.preventDefault(); input.focus();
      }
    });
    document.addEventListener('click', function (e) {
      if (e.target === input || results.contains(e.target)) return;
      results.classList.remove('open');
    });
  }

  /* ---------- scrollspy + reading progress ---------- */
  var bar = document.getElementById('progress');
  function onScroll() {
    var h = document.documentElement;
    var max = h.scrollHeight - h.clientHeight;
    var pct = max > 0 ? Math.min(100, (h.scrollTop / max) * 100) : 0;
    if (bar) bar.style.width = pct + '%';
  }
  addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  var targets = navLinks.map(function (a) { return document.getElementById(a.getAttribute('data-target') || a.getAttribute('href').slice(1)); }).filter(Boolean);
  if ('IntersectionObserver' in window && targets.length) {
    var visible = new Set();
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (en.isIntersecting) visible.add(en.target.id); else visible.delete(en.target.id);
      });
      var active = null;
      targets.forEach(function (t) { if (!active && visible.has(t.id)) active = t.id; });
      if (active) {
        navLinks.forEach(function (a) {
          var id = a.getAttribute('data-target') || a.getAttribute('href').slice(1);
          a.classList.toggle('on', id === active);
        });
      }
    }, { rootMargin: '-84px 0px -70% 0px', threshold: 0 });
    targets.forEach(function (t) { io.observe(t); });
  }
})();
