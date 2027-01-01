// Today: the practice hub. A short daily plan built from the other pages' deep
// links, practice time and streak, the saved vocal range, and settings/backup.
// All state comes from practice.js (window.Practice).
(function () {
  const P = window.Practice;
  const $ = (id) => document.getElementById(id);

  // ----- Plan ----------------------------------------------------------------------

  const WARMUPS = [
    { id: 'five',     name: 'Five-note scale' },
    { id: 'arpeggio', name: 'Major arpeggio' },
    { id: 'octscale', name: 'Octave scale' },
    { id: 'leaps',    name: 'Octave leaps' },
  ];
  const EARS = [
    { type: 'chordear', label: 'Hear chord qualities', detail: 'Major, minor and more: name five chords by ear.' },
    { type: 'progear',  label: 'Hear progressions',    detail: 'Name five short chord progressions by ear.' },
    { type: 'ear',      label: 'Hear intervals',       detail: 'Name five intervals by ear.' },
  ];

  // Days since 1970 in local time, so the rotation changes at local midnight.
  function dayNumber() {
    const d = new Date();
    return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000);
  }

  function buildSteps(offset) {
    const n = dayNumber() + offset;
    const steps = [];
    if (!P.range()) {
      steps.push({
        id: 'range', area: 'train', label: 'Find your vocal range', mins: 2,
        detail: 'Sing your lowest and highest comfortable notes so exercises fit your voice.',
        href: 'train.html?mode=range&step=range&goal=1',
      });
    } else {
      const w = WARMUPS[((n % WARMUPS.length) + WARMUPS.length) % WARMUPS.length];
      steps.push({
        id: 'warmup', area: 'train', label: `${w.name} warm-up`, mins: 2,
        detail: 'One run, centred in your range. Breathe low and keep it easy.',
        href: `train.html?ex=${w.id}&step=warmup&goal=1`,
      });
    }
    steps.push({
      id: 'singback', area: 'train', label: 'Sing back melodies', mins: 3,
      detail: 'Listen to three short phrases and sing each one back.',
      href: 'train.html?mode=singback&step=singback&goal=3',
    });
    steps.push({
      id: 'circle', area: 'circle', label: 'Circle of fifths questions', mins: 2,
      detail: 'Five mixed questions on keys, signatures and chords.',
      href: 'circle.html?mode=practice&drill=mixed&step=circle&goal=5',
    });
    const e = EARS[((n % EARS.length) + EARS.length) % EARS.length];
    steps.push({
      id: 'ear', area: 'theory', label: e.label, mins: 2, detail: e.detail,
      href: `index.html?quiz=${e.type}&step=ear&goal=5#practice`,
    });
    return steps;
  }

  function ensurePlan() {
    let plan = P.plan();
    if (!plan || !Array.isArray(plan.steps) || !plan.steps.length) {
      plan = { offset: 0, steps: buildSteps(0) };
      P.savePlan(plan);
    }
    return plan;
  }

  // A fresh mix for today. Steps that keep the same link keep their done state.
  function newPlan() {
    const old = P.plan() || { steps: [] };
    const again = old.steps.length && old.steps.every((s) => s.done);
    const offset = (old.offset || 0) + 1 + Math.floor(Math.random() * 2);
    const steps = buildSteps(offset).map((s) => {
      const prev = old.steps.find((o) => o.href === s.href);
      return !again && prev && prev.done ? { ...s, done: true } : s;
    });
    P.savePlan({ offset, steps });
    render();
  }

  const CHECK = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 10.5l3.2 3.2L15 7"/></svg>';
  const CHEVRON = '<svg class="chev" viewBox="0 0 20 20" aria-hidden="true"><path d="M8 5l5 5-5 5"/></svg>';
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  function renderPlan() {
    const plan = ensurePlan();
    const steps = plan.steps;
    const next = steps.find((s) => !s.done);
    const doneCount = steps.filter((s) => s.done).length;

    $('planSteps').innerHTML = steps.map((s) => `
      <li class="step${s.done ? ' done' : ''}${s === next ? ' next' : ''}">
        <a href="${esc(s.href)}">
          <span class="tick">${s.done ? CHECK : ''}</span>
          <span class="stepText">
            <span class="stepLabel">${esc(s.label)}</span>
            <span class="stepDetail">${esc(s.detail || '')}</span>
          </span>
          <span class="stepMeta">${s.done ? 'Done' : `${s.mins || 2} min`}</span>
          ${CHEVRON}
        </a>
      </li>`).join('');

    const start = $('startBtn');
    const allDone = !next;
    $('planDone').hidden = !allDone;
    start.hidden = allDone;
    $('planIntro').hidden = allDone;
    if (next) {
      start.href = next.href;
      start.textContent = doneCount ? `Continue: ${next.label}` : `Start: ${next.label}`;
    } else {
      const today = P.history(1)[0];
      const mins = Math.round(today.seconds / 60);
      const streak = P.streak();
      const parts = [`All ${steps.length} steps finished`];
      if (mins) parts.push(`${mins} min of practice`);
      $('planDoneText').textContent = parts.join(', ') + '. ' +
        (streak > 1 ? `That’s ${streak} days in a row. See you tomorrow.` : 'See you tomorrow.');
    }
    $('newPlanBtn').textContent = allDone ? 'Another round' : 'New plan';
    $('planSteps').setAttribute('aria-label', `${doneCount} of ${steps.length} steps done`);
  }

  // ----- Practice time ----------------------------------------------------------------

  const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const parseDay = (k) => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };

  function renderStats() {
    const hist = P.history(14);
    const today = hist[hist.length - 1];
    const streak = P.streak();
    $('streakValue').textContent = streak;
    $('streakLabel').textContent = streak === 1 ? 'day in a row' : 'days in a row';
    $('minutesValue').textContent = Math.round(today.seconds / 60);
    $('weekValue').textContent = Math.round(hist.slice(-7).reduce((a, d) => a + d.seconds, 0) / 60);

    const mins = hist.map((d) => d.seconds / 60);
    const max = Math.max(10, ...mins);
    const W = Math.max(200, Math.round($('chartWrap').clientWidth || 280)), H = 96, top = 14, bottom = 18, gap = 4;
    const bw = (W - gap * 13) / 14;
    const plot = H - top - bottom;
    const label = hist.map((d) => {
      const dt = parseDay(d.date);
      return `${d === today ? 'Today' : `${DAY_NAMES[dt.getDay()]} ${dt.getDate()}`}: ${Math.round(d.seconds / 60)} min`;
    });
    let bars = '';
    hist.forEach((d, i) => {
      const x = i * (bw + gap);
      const m = mins[i];
      const h = m > 0 ? Math.max(3, (m / max) * plot) : 2;
      const isToday = i === hist.length - 1;
      const cls = isToday ? 'bar today' : m > 0 ? 'bar' : 'bar empty';
      bars += `<rect class="${cls}" x="${x.toFixed(1)}" y="${(top + plot - h).toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" rx="2"><title>${label[i]}</title></rect>`;
      const dt = parseDay(d.date);
      if (isToday || dt.getDay() === 1) {
        bars += `<text class="${isToday ? 'axis today' : 'axis'}" x="${(x + bw / 2).toFixed(1)}" y="${H - 4}" text-anchor="middle">${isToday ? 'Today' : `Mon ${dt.getDate()}`}</text>`;
      }
      if (isToday && m > 0) {
        bars += `<text class="val" x="${(x + bw / 2).toFixed(1)}" y="${(top + plot - h - 4).toFixed(1)}" text-anchor="middle">${Math.round(m)}</text>`;
      }
    });
    const active = hist.filter((d) => d.seconds >= 60).length;
    const summary = `Minutes practised per day over the last 14 days. ${active} of 14 days with practice. ` + label.join('; ') + '.';
    $('chartWrap').innerHTML =
      `<svg id="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(summary)}">` +
      `<line class="base" x1="0" x2="${W}" y1="${top + plot + 0.5}" y2="${top + plot + 0.5}"/>${bars}</svg>`;
  }

  // ----- Vocal range -------------------------------------------------------------------

  const NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
  const noteName = (m) => `${NAMES[((m % 12) + 12) % 12]}${Math.floor(m / 12) - 1}`;
  const isBlack = (m) => [1, 3, 6, 8, 10].includes(((m % 12) + 12) % 12);

  function renderRange() {
    const r = P.range();
    const btn = $('rangeBtn');
    if (!r) {
      $('rangeValue').textContent = 'Not set yet';
      $('rangeValue').classList.add('empty');
      $('rangeDetail').textContent = 'Takes about two minutes. Exercises and melodies are then pitched to suit your voice.';
      btn.textContent = 'Find your range';
    } else {
      $('rangeValue').textContent = `${noteName(r.low)} – ${noteName(r.high)}`;
      $('rangeValue').classList.remove('empty');
      const span = r.high - r.low;
      const oct = Math.floor(span / 12), rest = span % 12;
      const spanText = oct ? `${oct} octave${oct > 1 ? 's' : ''}${rest ? ` and ${rest} semitone${rest > 1 ? 's' : ''}` : ''}` : `${span} semitones`;
      let when = '';
      if (r.updated) {
        const d = new Date(r.updated);
        if (!isNaN(d)) when = ` · measured ${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`;
      }
      $('rangeDetail').textContent = spanText + when;
      btn.textContent = 'Update range';
    }
    $('rangeKeys').innerHTML = keyboardSvg(r);
  }

  // A small keyboard from C2 to C6 (or wider if the range needs it), range lit up.
  function keyboardSvg(r) {
    let lo = 36, hi = 84;
    if (r) { lo = Math.min(lo, r.low - (r.low % 12)); hi = Math.max(hi, r.high + (12 - (r.high % 12)) % 12); }
    const whites = [];
    for (let m = lo; m <= hi; m++) if (!isBlack(m)) whites.push(m);
    const ww = 10, H = 40, bh = 24, bw = 6.4;
    const W = whites.length * ww;
    const inR = (m) => r && m >= r.low && m <= r.high;
    let s = '';
    whites.forEach((m, i) => {
      s += `<rect class="wk${inR(m) ? ' on' : ''}" x="${i * ww + 0.5}" y="0.5" width="${ww - 1}" height="${H - 1}" rx="1.5"/>`;
      if (m % 12 === 0) s += `<text x="${i * ww + ww / 2}" y="${H - 4}" text-anchor="middle">${noteName(m)}</text>`;
    });
    whites.forEach((m, i) => {
      const b = m + 1;
      if (b <= hi && isBlack(b)) s += `<rect class="bk${inR(b) ? ' on' : ''}" x="${(i + 1) * ww - bw / 2}" y="0" width="${bw}" height="${bh}" rx="1"/>`;
    });
    const label = r ? `Keyboard from ${noteName(lo)} to ${noteName(hi)} with ${noteName(r.low)} to ${noteName(r.high)} highlighted` : 'Keyboard, no range saved yet';
    return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${label}">${s}</svg>`;
  }

  // ----- Settings ------------------------------------------------------------------------

  function renderSettings() {
    const p = P.prefs();
    const text = p.text || 'normal', theme = p.theme || 'dark';
    document.querySelectorAll('input[name="text"]').forEach((i) => { i.checked = i.value === text; });
    document.querySelectorAll('input[name="theme"]').forEach((i) => { i.checked = i.value === theme; });
  }
  document.querySelectorAll('input[name="text"]').forEach((i) =>
    i.addEventListener('change', () => { if (i.checked) { P.setPrefs({ text: i.value }); renderStats(); } }));
  document.querySelectorAll('input[name="theme"]').forEach((i) =>
    i.addEventListener('change', () => {
      if (!i.checked) return;
      P.setPrefs({ theme: i.value });
      const meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.content = i.value === 'light' ? '#f5f6f8' : '#0b0d12';
    }));

  const status = (msg, err) => { const el = $('backupStatus'); el.textContent = msg; el.classList.toggle('error', !!err); };

  $('exportBtn').addEventListener('click', () => {
    const text = P.exportAll();
    const blob = new Blob([text], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `spectrogram-backup-${P.today()}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    const n = Object.keys(JSON.parse(text).data).length;
    status(`Backup downloaded (${n} item${n === 1 ? '' : 's'}).`);
  });

  $('importInput').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const n = P.importAll(await file.text());
      status(`Restored ${n} item${n === 1 ? '' : 's'}. Reloading…`);
      setTimeout(() => location.reload(), 1200);
    } catch (err) {
      status(err instanceof SyntaxError ? 'That file couldn’t be read. Choose a backup .json file from this app.' : err.message, true);
    }
  });

  // ----- Render ----------------------------------------------------------------------------

  function render() {
    $('todayDate').textContent = new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
    renderPlan();
    renderStats();
    renderRange();
    renderSettings();
  }

  $('newPlanBtn').addEventListener('click', newPlan);
  // The chart is drawn at its real width so its labels never stretch.
  let lastW = 0;
  new ResizeObserver(() => {
    const w = $('chartWrap').clientWidth;
    if (w && Math.abs(w - lastW) > 1) { lastW = w; renderStats(); }
  }).observe($('chartWrap'));
  // Coming back to the tab (or via the back button) picks up steps finished elsewhere.
  window.addEventListener('pageshow', (e) => { if (e.persisted) render(); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') render(); });

  render();
})();
