// Shared practice state for every page: practice time and streaks, the day's plan,
// the singer's vocal range, and backup/restore. Loaded on every page before the
// page's own script. Everything lives in localStorage on this device.
//
// Storage keys (all owned here):
//   practice.log.v1   { days: { 'YYYY-MM-DD': { seconds, items: { area: count } } } }
//   practice.plan.v1  { date: 'YYYY-MM-DD', steps: [{ id, area, label, detail, href, done }] }
//   voice.range.v1    { low: midi, high: midi, updated: ISO string }
(function () {
  const LOG_KEY = 'practice.log.v1';
  const PLAN_KEY = 'practice.plan.v1';
  const RANGE_KEY = 'voice.range.v1';
  // Keys that belong to this app, for backups. (The site's origin may be shared
  // with other pages, so only these prefixes are exported.)
  const BACKUP_PREFIXES = ['practice.', 'voice.', 'voiceTraining.', 'circle.', 'theory.', 'train.', 'mic.', 'spectro.', 'ui.'];

  const PREFS_KEY = 'ui.prefs.v1';           // { text: 'normal'|'large'|'larger', theme: 'dark'|'light' }
  const read = (k, fallback) => {
    try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? fallback : v; } catch (_) { return fallback; }
  };
  const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} };

  // Display preferences chosen on Today apply to every page.
  function applyPrefs() {
    const p = read(PREFS_KEY, {});
    const root = document.documentElement;
    if (p.text && p.text !== 'normal') root.dataset.text = p.text; else delete root.dataset.text;
    if (p.theme === 'light') root.dataset.theme = 'light'; else delete root.dataset.theme;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', p.theme === 'light' ? '#ffffff' : '#0b0d12');
  }
  applyPrefs();

  const dayKey = (d = new Date()) => {
    const y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, '0'), day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  };
  const areaOfPage = () => {
    const c = [...document.body.classList].find((x) => x.startsWith('page-'));
    return c ? c.slice(5) : 'other';
  };

  function logDay(fn) {
    const log = read(LOG_KEY, { days: {} });
    const k = dayKey();
    const day = log.days[k] || (log.days[k] = { seconds: 0, items: {} });
    fn(day);
    // Keep a year of history.
    const keys = Object.keys(log.days).sort();
    while (keys.length > 370) delete log.days[keys.shift()];
    write(LOG_KEY, log);
  }

  // ----- Practice time: counted while the page is visible and in use ---------
  let lastInput = 0;
  ['pointerdown', 'keydown', 'touchstart'].forEach((t) =>
    window.addEventListener(t, () => { lastInput = Date.now(); }, { capture: true, passive: true }));
  const TICK = 15;
  setInterval(() => {
    // "In use" = touched in the last 90 s, or the mic/audio is running (singing
    // without touching the screen counts too).
    const active = Date.now() - lastInput < 90000 || api.busy;
    if (document.visibilityState === 'visible' && active) logDay((d) => { d.seconds += TICK; });
  }, TICK * 1000);

  // ----- Plan steps --------------------------------------------------------------
  const params = new URLSearchParams(location.search);

  function showDoneBanner(text) {
    let el = document.getElementById('stepDone');
    if (!el) {
      el = document.createElement('div');
      el.id = 'stepDone';
      el.setAttribute('role', 'status');
      document.body.appendChild(el);
    }
    const plan = api.plan();
    const left = plan ? plan.steps.filter((s) => !s.done).length : 0;
    el.innerHTML = `<span>${text}</span><a href="today.html" class="fileBtn primary">${left ? `Next step (${left} left)` : 'Back to Today'}</a>`;
    el.hidden = false;
  }

  const api = {
    // Set true by a page while the mic or a long exercise is running.
    busy: false,

    today: () => dayKey(),
    dayKey,

    // Count one finished item (a question answered, an exercise run) for an area.
    log(area = areaOfPage(), n = 1) {
      logDay((d) => { d.items[area] = (d.items[area] || 0) + n; });
    },

    // Last `n` days, oldest first: [{ date, seconds, items, total }].
    history(n = 14) {
      const log = read(LOG_KEY, { days: {} });
      const out = [];
      for (let i = n - 1; i >= 0; i--) {
        const d = new Date();
        d.setDate(d.getDate() - i);
        const k = dayKey(d);
        const day = log.days[k] || { seconds: 0, items: {} };
        out.push({ date: k, seconds: day.seconds, items: day.items, total: Object.values(day.items).reduce((a, b) => a + b, 0) });
      }
      return out;
    },

    // Days in a row with some practice (today counts if practised; a streak
    // survives until the end of today even if today hasn't started yet).
    streak() {
      const log = read(LOG_KEY, { days: {} });
      const practised = (k) => {
        const d = log.days[k];
        return d && (d.seconds >= 60 || Object.values(d.items).some((v) => v > 0));
      };
      let n = 0;
      const d = new Date();
      if (!practised(dayKey(d))) d.setDate(d.getDate() - 1);
      while (practised(dayKey(d))) { n++; d.setDate(d.getDate() - 1); }
      return n;
    },

    // ----- Vocal range -------------------------------------------------------
    range() {
      const r = read(RANGE_KEY, null);
      return r && Number.isFinite(r.low) && Number.isFinite(r.high) && r.high > r.low ? r : null;
    },
    setRange(low, high) {
      write(RANGE_KEY, { low: Math.round(Math.min(low, high)), high: Math.round(Math.max(low, high)), updated: new Date().toISOString() });
    },
    // The best root for a pattern spanning `span` semitones above the root and
    // `below` semitones under it: centred in the singer's range. null if no range.
    rootFor(span, below = 0) {
      const r = api.range();
      if (!r) return null;
      const room = (r.high - r.low) - span - below;
      return Math.round(r.low + below + Math.max(0, room) / 2);
    },

    // ----- Today's plan --------------------------------------------------------
    plan() {
      const p = read(PLAN_KEY, null);
      return p && p.date === dayKey() ? p : null;
    },
    savePlan(plan) { write(PLAN_KEY, { ...plan, date: dayKey() }); },

    // The plan step this page was opened for (from ?step=<id>), or null.
    step: params.get('step'),
    // How many answers / runs the step asks for (from ?goal=<n>), or null.
    goal: params.get('goal') ? Number(params.get('goal')) : null,

    // Mark a plan step done (defaults to the one in the URL) and show the banner.
    completeStep(id = api.step, message = 'Step done.') {
      if (!id) return false;
      const plan = api.plan();
      if (!plan) return false;
      const s = plan.steps.find((x) => x.id === id);
      if (!s) return false;
      if (!s.done) { s.done = true; api.savePlan(plan); }
      showDoneBanner(message);
      return true;
    },

    // ----- Display preferences ----------------------------------------------------
    prefs: () => read(PREFS_KEY, {}),
    setPrefs(p) { write(PREFS_KEY, { ...read(PREFS_KEY, {}), ...p }); applyPrefs(); },

    // ----- Backup ----------------------------------------------------------------
    exportAll() {
      const data = {};
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (BACKUP_PREFIXES.some((p) => k.startsWith(p))) data[k] = localStorage.getItem(k);
      }
      return JSON.stringify({ app: 'spectrogram', version: 1, exported: new Date().toISOString(), data }, null, 2);
    },
    // Returns the number of keys restored; throws on a file that isn't a backup.
    importAll(text) {
      const obj = JSON.parse(text);
      if (!obj || obj.app !== 'spectrogram' || typeof obj.data !== 'object') throw new Error('This file is not a backup from this app.');
      let n = 0;
      for (const [k, v] of Object.entries(obj.data)) {
        if (BACKUP_PREFIXES.some((p) => k.startsWith(p)) && typeof v === 'string') { localStorage.setItem(k, v); n++; }
      }
      return n;
    },
  };

  window.Practice = api;
})();
