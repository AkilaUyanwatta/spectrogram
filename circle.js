// ---------------------------------------------------------------------------
// Circle of Fifths
//
// One interactive wheel used four ways:
//   Explore   click a key to see its signature, neighbours and chords
//   Tricks    short ideas, each with a "Show me" animation on the wheel
//   Practice  questions answered by tapping the wheel, usually with the key
//             names hidden, so you recall positions rather than recognise words
//   Progress  how solid each key is
//   Transpose type a song's chords, find its key, and move it to another key
//
// Practice uses a simple Leitner scheme: every question is an item (e.g.
// "fifth:4" = a 5th above E). Right moves it up a box, wrong sends it back to
// box 0, and lower boxes are picked more often, so weak spots come back until
// they stick. Everything is kept in localStorage.
// ---------------------------------------------------------------------------

const $ = (id) => document.getElementById(id);
const mod = (n, m) => ((n % m) + m) % m;
const SVGNS = 'http://www.w3.org/2000/svg';

// ----- The circle --------------------------------------------------------
// Position 0 is C at the top; each step clockwise is a 5th up.
const KEY = ['C', 'G', 'D', 'A', 'E', 'B', 'F♯', 'D♭', 'A♭', 'E♭', 'B♭', 'F'];
const KEY_ALT = { 5: 'C♭', 6: 'G♭', 7: 'C♯' };
const MIN = ['Am', 'Em', 'Bm', 'F♯m', 'C♯m', 'G♯m', 'D♯m', 'B♭m', 'Fm', 'Cm', 'Gm', 'Dm'];
const MIN_ALT = { 6: 'E♭m', 7: 'A♯m' };
const SHARPS = ['F♯', 'C♯', 'G♯', 'D♯', 'A♯', 'E♯', 'B♯'];
const FLATS = ['B♭', 'E♭', 'A♭', 'D♭', 'G♭', 'C♭', 'F♭'];

const K = (p) => KEY[mod(p, 12)];
const M = (p) => MIN[mod(p, 12)];
const cellName = (id) => (id[0] === 'o' ? K(+id.slice(1)) : M(+id.slice(1)));
const oid = (p) => 'o' + mod(p, 12);
const iid = (p) => 'i' + mod(p, 12);

// Key signature of the major key at position p (position 6 counted as F♯).
function sig(p) {
  p = mod(p, 12);
  if (p === 0) return { n: 0, kind: '', list: [], label: 'None', words: 'no sharps or flats' };
  if (p <= 6) return { n: p, kind: 'sharp', list: SHARPS.slice(0, p), label: `${p}♯`, words: `${p} sharp${p > 1 ? 's' : ''}` };
  const n = 12 - p;
  return { n, kind: 'flat', list: FLATS.slice(0, n), label: `${n}♭`, words: `${n} flat${n > 1 ? 's' : ''}` };
}

// ----- Spelling (for scales and the 7th chord) ----------------------------
const LETTERS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
const NATURAL_PC = [0, 2, 4, 5, 7, 9, 11];
const ACC = { '-2': '𝄫', '-1': '♭', 0: '', 1: '♯', 2: '𝄪' };
function spell(letter, pc) {
  letter = mod(letter, 7);
  let d = mod(pc - NATURAL_PC[letter], 12);
  if (d > 6) d -= 12;
  return LETTERS[letter] + ACC[d];
}

const MAJOR = {
  semis: [0, 2, 4, 5, 7, 9, 11],
  quals: ['', 'm', 'm', '', '', 'm', 'dim'],
  nums: ['I', 'ii', 'iii', 'IV', 'V', 'vi', 'vii°'],
  // where each chord sits on the wheel, relative to the key's position
  cells: [(p) => oid(p), (p) => iid(p - 1), (p) => iid(p + 1), (p) => oid(p - 1), (p) => oid(p + 1), (p) => iid(p), null],
};
const MINOR = {
  semis: [0, 2, 3, 5, 7, 8, 10],
  quals: ['m', 'dim', '', 'm', 'm', '', ''],
  nums: ['i', 'ii°', 'III', 'iv', 'v', 'VI', 'VII'],
  cells: [(p) => iid(p), null, (p) => oid(p), (p) => iid(p - 1), (p) => iid(p + 1), (p) => oid(p - 1), (p) => oid(p + 1)],
};

function keyInfo(p, minor) {
  p = mod(p, 12);
  const sys = minor ? MINOR : MAJOR;
  const tonic = minor ? M(p).slice(0, -1) : K(p);
  const pc = mod(7 * p + (minor ? 9 : 0), 12);
  const letter = LETTERS.indexOf(tonic[0]);
  const root = pc >= 7 ? 48 + pc : 60 + pc;
  const scale = sys.semis.map((s, i) => ({ name: spell(letter + i, pc + s), midi: root + s }));
  const chords = sys.semis.map((_, i) => {
    const idx = [i, i + 2, i + 4];
    return {
      num: sys.nums[i],
      name: scale[i].name + sys.quals[i],
      q: sys.quals[i] === 'm' ? 'min' : sys.quals[i] === 'dim' ? 'dim' : 'maj',
      midis: idx.map((j) => scale[j % 7].midi + (j >= 7 ? 12 : 0)),
      cell: sys.cells[i] ? sys.cells[i](p) : null,
    };
  });
  return { p, minor, tonic, scale, chords, root, title: `${tonic} ${minor ? 'minor' : 'major'}` };
}

// Chord notes for any wheel cell, for playback.
function cellMidis(id) {
  const p = +id.slice(1);
  const pc = mod(7 * p + (id[0] === 'i' ? 9 : 0), 12);
  const r = pc >= 7 ? 48 + pc : 60 + pc;
  return id[0] === 'o' ? [r, r + 4, r + 7] : [r, r + 3, r + 7];
}

// ----- Sound -------------------------------------------------------------
// Notes come from piano.js, which generates a piano when the page opens.
let voices = [];
function stopSound() { voices.forEach((v) => v.stop()); voices = []; }
// seq: [{ midis, at, dur }]. Nothing plays until the piano is fully generated.
function play(seq) {
  Piano.when(() => {
    stopSound();
    const t0 = Piano.now + 0.05;
    seq.forEach((e) => e.midis.forEach((m) => {
      const v = Piano.play(m, t0 + e.at, e.dur, 0.4 / Math.sqrt(e.midis.length));
      if (v) voices.push(v);
    }));
  });
}
const playChord = (midis, dur = 1.2) => play([{ midis, at: 0, dur }]);
const playChords = (list, beat = 0.9) => play(list.map((midis, i) => ({ midis, at: i * beat, dur: beat - 0.05 })));

// ----- Drawing the wheel ---------------------------------------------------
const R = { hub: 88, in0: 92, in1: 150, out0: 150, out1: 222, sig: 242 };
const cells = new Map();
const sigEls = [];

function polar(r, deg) {
  const a = (deg * Math.PI) / 180;
  return [r * Math.cos(a), r * Math.sin(a)];
}
function arc(r0, r1, a0, a1) {
  const [x0, y0] = polar(r1, a0), [x1, y1] = polar(r1, a1), [x2, y2] = polar(r0, a1), [x3, y3] = polar(r0, a0);
  return `M${x0} ${y0}A${r1} ${r1} 0 0 1 ${x1} ${y1}L${x2} ${y2}A${r0} ${r0} 0 0 0 ${x3} ${y3}Z`;
}
function svg(tag, attrs, parent) {
  const e = document.createElementNS(SVGNS, tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  if (parent) parent.appendChild(e);
  return e;
}

function buildWheel() {
  const w = $('wheel');
  for (let p = 0; p < 12; p++) {
    const mid = -90 + 30 * p;
    [['o', R.out0, R.out1, K(p), KEY_ALT[p]], ['i', R.in0, R.in1, M(p), MIN_ALT[p]]].forEach(([ring, r0, r1, name, alt]) => {
      const g = svg('g', { class: `cell ${ring === 'o' ? 'outer' : 'inner'}`, tabindex: 0, role: 'button' }, w);
      const id = ring + p;
      g.dataset.id = id;
      g.setAttribute('aria-label', alt ? `${name} (${alt})` : name);
      svg('path', { d: arc(r0, r1, mid - 15, mid + 15) }, g);
      const rText = (r0 + r1) / 2;
      const [x, y] = polar(rText, mid);
      const t = svg('text', { class: 'lbl main', x, y: alt ? y - 5 : y }, g);
      t.textContent = name;
      if (alt) {
        const a = svg('text', { class: 'lbl alt', x, y: y + (ring === 'o' ? 14 : 11) }, g);
        a.textContent = alt;
      }
      g.addEventListener('click', () => onCell(id));
      g.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onCell(id); } });
      cells.set(id, g);
    });
    const s = sig(p);
    const [sx, sy] = polar(R.sig, -90 + 30 * p);
    const st = svg('text', { class: `sig ${s.kind}`, x: sx, y: sy }, w);
    st.textContent = p === 6 ? '6♯/6♭' : s.label === 'None' ? '0' : s.label;
    sigEls.push(st);
  }
  svg('circle', { class: 'hubDisc', r: R.hub }, w);
  svg('text', { class: 'hub', id: 'hubTop', y: -30 }, w);
  svg('text', { class: 'hub', id: 'hubMain', y: 2 }, w);
  svg('text', { class: 'hub', id: 'hubSub', y: 34 }, w);
}

const MARKS = ['sel', 'nb', 'inkey', 'picked', 'ok', 'bad', 'flash', 'dim', 'reveal', 'heat', 'h1', 'h2', 'h3', 'h4', 'src', 'dst', 'both', 'srcKey', 'dstKey'];
function clearMarks(list = MARKS) {
  cells.forEach((g) => g.classList.remove(...list));
  sigEls.forEach((s) => s.classList.remove('hot'));
}
const mark = (id, cls) => cells.get(id) && cells.get(id).classList.add(cls);
const unmark = (id, cls) => cells.get(id) && cells.get(id).classList.remove(cls);
function hub(top, main, sub) {
  $('hubTop').textContent = top || '';
  $('hubMain').textContent = main || '';
  $('hubSub').textContent = sub || '';
}
function flash(id, ms = 500) {
  mark(id, 'flash');
  setTimeout(() => unmark(id, 'flash'), ms);
}

// ----- Animations (tricks) -------------------------------------------------
let animTimers = [];
function stopAnim() { animTimers.forEach(clearTimeout); animTimers = []; }
// steps: functions run one after another, gap ms apart
function animate(steps, gap = 600, done) {
  stopAnim();
  steps.forEach((fn, i) => animTimers.push(setTimeout(fn, i * gap)));
  if (done) animTimers.push(setTimeout(done, steps.length * gap + 400));
}

// ----- Modes ---------------------------------------------------------------
const STATUS = {
  explore: 'Click any key on the wheel. The outer ring is major keys, the inner ring their relative minors.',
  tricks: 'Read a trick, then press “Show me” to see it on the wheel.',
  practice: 'Answer by tapping the wheel. Enter goes to the next question.',
  progress: 'Brighter keys are the ones you know well.',
  transpose: 'Type a song’s chords, then tap a key on the wheel to move the song there.',
};
const state = { mode: 'explore', sel: 'o0', showSigs: true, hideLabels: true, drill: 'mixed' };

function setMode(mode) {
  state.mode = mode;
  stopAnim();
  stopBuildTimer();
  document.querySelectorAll('#modeTabs button').forEach((b) => {
    b.setAttribute('aria-selected', String(b.dataset.mode === mode));
    // On phones the tabs scroll sideways; keep the chosen one (e.g. from a deep link) in view.
    if (b.dataset.mode === mode && b.parentElement.scrollWidth > b.parentElement.clientWidth) b.parentElement.scrollLeft = b.offsetLeft - b.parentElement.offsetLeft - 16;
  });
  document.querySelectorAll('.pane').forEach((p) => (p.hidden = p.dataset.pane !== mode));
  document.querySelectorAll('#trickList li').forEach((li) => li.classList.remove('active'));
  $('statusText').textContent = STATUS[mode];
  clearMarks();
  hub();
  const w = $('wheel');
  w.classList.toggle('blank', false);
  w.classList.toggle('noSigs', mode === 'practice' || (mode === 'explore' && !state.showSigs));
  if (mode === 'explore') renderExplore();
  if (mode === 'tricks') hub('', '', '');
  if (mode === 'practice') startDrill();
  if (mode === 'progress') renderProgress();
  if (mode === 'transpose') renderTranspose();
  savePrefs();
}

function onCell(id) {
  if (state.mode === 'explore') { state.sel = id; renderExplore(); playChord(cellMidis(id)); savePrefs(); }
  else if (state.mode === 'practice') answerTap(id);
  else if (state.mode === 'transpose') tpPickCell(id);
  else { flash(id); playChord(cellMidis(id)); }
}

// ----- Explore -----------------------------------------------------------------
function renderExplore() {
  const id = state.sel;
  const p = +id.slice(1);
  const minor = id[0] === 'i';
  const info = keyInfo(p, minor);
  const s = sig(p);
  clearMarks();
  info.chords.forEach((c) => c.cell && mark(c.cell, 'inkey'));
  mark(oid(p - 1), 'nb');
  mark(oid(p + 1), 'nb');
  mark(id, 'sel');
  sigEls[p].classList.add('hot');
  hub(minor ? 'minor' : 'major', minor ? M(p) : K(p), s.label === 'None' ? 'no ♯ or ♭' : s.label);

  const alt = minor ? MIN_ALT[p] : KEY_ALT[p];
  const altLine = alt ? ` Also written ${alt.replace('m', '')} ${minor ? 'minor' : 'major'}.` : '';
  const relName = minor ? `${K(p)} major` : `${M(p).slice(0, -1)} minor`;
  const sigText = s.n === 0 ? 'None' : `${s.words}: <span class="accs">${s.list.join(' ')}</span>`;
  const sixth = p === 6 ? '<br><span class="note">As G♭ major: 6 flats, B♭ E♭ A♭ D♭ G♭ C♭.</span>' : '';
  const homeChord = minor ? 'i' : 'I';
  const ivChord = minor ? 'iv' : 'IV';
  const vChord = minor ? 'v' : 'V';
  const card = $('exploreCard');
  card.innerHTML = `
    <h2>${info.title}</h2>
    <div class="sub">Relative ${minor ? 'major' : 'minor'}: ${relName}.${altLine}</div>
    <dl class="facts">
      <dt>Key signature</dt><dd>${sigText}${sixth}</dd>
      <dt>Scale</dt><dd>${info.scale.map((n) => n.name).join(' ')}</dd>
      <dt>Clockwise</dt><dd>${minor ? M(p + 1) : K(p + 1)}: the ${vChord} chord, a 5th up, one more ♯ (or one less ♭)</dd>
      <dt>Anticlockwise</dt><dd>${minor ? M(p - 1) : K(p - 1)}: the ${ivChord} chord, a 4th up, one more ♭ (or one less ♯)</dd>
    </dl>
    <div class="chordRow">${info.chords.map((c, i) => `<button class="chordBtn ${c.q}" data-i="${i}"><span class="n">${c.num}</span><span class="c">${c.name}</span></button>`).join('')}</div>
    <p class="note">The six highlighted chords are the main chords of ${info.title}. They always sit together:
      ${minor ? 'iv, i and v on the inside with VI, III and VII outside them' : 'IV, I and V on the outside with ii, vi and iii inside them'}.
      ${info.chords.find((c) => !c.cell).num} (${info.chords.find((c) => !c.cell).name}) is the only one not on the wheel.</p>
    <div class="btnRow">
      <button class="playBtn" id="exScale">▶ Scale</button>
      <button class="playBtn" id="exCadence">▶ ${homeChord}–${ivChord}–${vChord}–${homeChord}</button>
      <button class="playBtn" id="exPop">▶ ${minor ? 'i–VI–III–VII' : 'I–V–vi–IV'}</button>
    </div>`;
  card.querySelectorAll('.chordBtn').forEach((b) => b.addEventListener('click', () => {
    const c = info.chords[+b.dataset.i];
    playChord(c.midis);
    if (c.cell) flash(c.cell, 700);
  }));
  const prog = (idxs) => {
    playChords(idxs.map((i) => info.chords[i].midis));
    animate(idxs.map((i) => () => info.chords[i].cell && flash(info.chords[i].cell, 800)), 900);
  };
  $('exScale').onclick = () => {
    const up = [...info.scale.map((n) => n.midi), info.root + 12];
    play(up.map((m, i) => ({ midis: [m], at: i * 0.3, dur: 0.3 })));
  };
  $('exCadence').onclick = () => prog([0, 3, 4, 0]);
  $('exPop').onclick = () => prog(minor ? [0, 5, 2, 6] : [0, 4, 5, 3]);
}

// ----- Tricks -------------------------------------------------------------------
const TRICKS = [
  {
    title: 'It is a clock',
    body: '<b>C</b> sits at 12 o’clock with no sharps or flats. Each hour clockwise adds a sharp: G at 1 o’clock has 1 sharp, D at 2 has 2, all the way to F♯ at 6. Going back from 12 adds flats: F at 11 has 1 flat, B♭ at 10 has 2, E♭ at 9 has 3.',
    show() {
      const steps = [];
      for (let p = 0; p <= 6; p++) steps.push(() => { clearMarks(); mark(oid(p), 'sel'); sigEls[p].classList.add('hot'); hub(`${p === 0 ? 12 : p} o’clock`, K(p), sig(p).label); });
      for (let p = 11; p >= 6; p--) steps.push(() => { clearMarks(); mark(oid(p), 'sel'); sigEls[p].classList.add('hot'); hub(`${p} o’clock`, p === 6 ? 'G♭' : K(p), p === 6 ? '6♭' : sig(p).label); });
      return steps;
    },
    gap: 900,
  },
  {
    title: 'Clockwise is up a 5th',
    body: 'Each step clockwise is a <b>perfect 5th</b> higher: C to G is C D E F G, five letter names. Each step anticlockwise is a <b>4th</b> higher. Listen to the roots walk round.',
    show() {
      return Array.from({ length: 13 }, (_, i) => () => {
        clearMarks(); mark(oid(i), 'sel'); hub(i ? '5th up' : 'start', K(i), '');
        const pc = mod(7 * i, 12);
        play([{ midis: [pc >= 7 ? 48 + pc : 60 + pc], at: 0, dur: 0.5 }]);
      });
    },
    gap: 550,
  },
  {
    title: 'The sharps come in circle order',
    body: 'Sharps are always added in the same order, <b>F♯ C♯ G♯ D♯ A♯ E♯ B♯</b>: the circle read clockwise starting from F. A key with 3 sharps has the first three.',
    mnemonic: 'Father Charles Goes Down And Ends Battle',
    show() {
      return [11, 0, 1, 2, 3, 4, 5].map((p, i) => () => { if (!i) clearMarks(); mark(oid(p), 'sel'); hub('sharp ' + (i + 1), SHARPS[i], ''); });
    },
    gap: 700,
  },
  {
    title: 'The flats are the same, backwards',
    body: 'Flats are added in the reverse order, <b>B♭ E♭ A♭ D♭ G♭ C♭ F♭</b>: the circle read anticlockwise starting from B♭.',
    mnemonic: 'Battle Ends And Down Goes Charles’ Father',
    show() {
      return [10, 9, 8, 7, 6, 5, 4].map((p, i) => () => { if (!i) clearMarks(); mark(oid(p), 'sel'); hub('flat ' + (i + 1), FLATS[i], ''); });
    },
    gap: 700,
  },
  {
    title: 'Name a key from its signature',
    body: '<b>Sharps:</b> the key is a half step above the last sharp. F♯ C♯ G♯: the last is G♯, so A major.<br><b>Flats:</b> the key is the second-to-last flat. B♭ E♭ A♭: E♭ major. One flat is the only exception: it is F major.',
    show() {
      return [
        () => { clearMarks(); hub('F♯ C♯ G♯', '?', 'last sharp: G♯'); },
        () => { mark(oid(3), 'sel'); sigEls[3].classList.add('hot'); hub('G♯ + half step', 'A', '3♯'); },
        () => { clearMarks(); hub('B♭ E♭ A♭', '?', 'second-to-last: E♭'); },
        () => { mark(oid(9), 'sel'); sigEls[9].classList.add('hot'); hub('second-to-last flat', 'E♭', '3♭'); },
      ];
    },
    gap: 1600,
  },
  {
    title: 'Minors live inside',
    body: 'Each major key’s <b>relative minor</b> sits just inside it and uses exactly the same notes and key signature: C major and A minor have no sharps or flats. Without the wheel, go down 3 half steps from the major key: C, B, B♭, A.',
    show() {
      return Array.from({ length: 12 }, (_, p) => () => { clearMarks(); mark(oid(p), 'sel'); mark(iid(p), 'sel'); hub('same signature', `${K(p)} / ${M(p)}`, sig(p).label); });
    },
    gap: 650,
  },
  {
    title: 'A key’s chords are neighbours',
    body: 'The six main chords of any major key form one block: <b>IV, I and V</b> side by side on the outside, with <b>ii, vi and iii</b> just inside them. Playing a song in G? Look at G and its two neighbours: C G D outside, Am Em Bm inside.',
    show() {
      const block = (p) => () => {
        clearMarks();
        [oid(p - 1), oid(p + 1), iid(p - 1), iid(p), iid(p + 1)].forEach((id) => mark(id, 'inkey'));
        mark(oid(p), 'sel');
        hub('chords in', K(p), 'IV I V / ii vi iii');
        playChords([cellMidis(oid(p)), cellMidis(oid(p - 1)), cellMidis(oid(p + 1)), cellMidis(oid(p))], 0.45);
      };
      return [block(1), block(2), block(11), block(9)];
    },
    gap: 2000,
  },
  {
    title: 'Transposing is turning the wheel',
    body: 'To move a song to another key, count the steps between the two keys and move every chord the same number of steps the same way. C–Am–F–G moved 2 steps clockwise becomes <b>D–Bm–G–A</b>. Handy for moving a song into your vocal range.',
    show() {
      const from = ['o0', 'i0', 'o11', 'o1'];
      const to = ['o2', 'i2', 'o1', 'o3'];
      const seq = (ids, label) => ids.map((id, i) => () => {
        if (!i) clearMarks();
        mark(id, 'sel');
        hub(label, cellName(id), `chord ${i + 1}`);
        playChord(cellMidis(id), 0.7);
      });
      return [...seq(from, 'in C'), () => { clearMarks(); hub('turn', '+2', 'steps clockwise'); }, ...seq(to, 'in D')];
    },
    gap: 900,
  },
  {
    title: 'Strong moves go anticlockwise',
    body: 'V to I is one step anticlockwise, and so is ii to V. The jazz staple ii–V–I in C walks <b>Dm → G → C</b>, round the wheel towards home. Moving anticlockwise sounds like arriving; clockwise sounds like setting off.',
    show() {
      return ['i11', 'o1', 'o0'].map((id, i) => () => {
        if (!i) clearMarks();
        mark(id, 'sel');
        hub(['ii', 'V', 'I'][i], cellName(id), 'ii–V–I in C');
        playChord(cellMidis(id), 0.85);
      });
    },
    gap: 900,
  },
];

function buildTricks() {
  const list = $('trickList');
  TRICKS.forEach((t, i) => {
    const li = document.createElement('li');
    li.innerHTML = `<h3>${t.title}</h3><p>${t.body}</p>${t.mnemonic ? `<span class="mnemonic">“${t.mnemonic}”</span>` : ''}<button class="playBtn">▶ Show me</button>`;
    li.querySelector('button').addEventListener('click', () => {
      document.querySelectorAll('#trickList li').forEach((x) => x.classList.toggle('active', x === li));
      $('wheel').classList.remove('noSigs');
      animate(t.show(), t.gap);
    });
    list.appendChild(li);
  });
}

// ----- Practice: stats --------------------------------------------------------
const STATS_KEY = 'circle.stats.v1';
let stats = { items: {}, skills: {}, build: {} };
try { stats = Object.assign(stats, JSON.parse(localStorage.getItem(STATS_KEY)) || {}); } catch (_) {}
const saveStats = () => localStorage.setItem(STATS_KEY, JSON.stringify(stats));
const BOX_WEIGHT = [8, 4, 2, 1, 0.5];

function record(q, ok) {
  const it = stats.items[q.item] || { box: 0, seen: 0, right: 0, keys: q.keys };
  it.seen++;
  if (ok) { it.right++; it.box = Math.min(4, it.box + 1); } else it.box = 0;
  it.keys = q.keys;
  stats.items[q.item] = it;
  const sk = stats.skills[q.type] || { seen: 0, right: 0 };
  sk.seen++;
  if (ok) sk.right++;
  stats.skills[q.type] = sk;
  saveStats();
}

// Pick a position, favouring items in low boxes (and unseen ones).
function weightedPos(type, candidates) {
  const ws = candidates.map((p) => BOX_WEIGHT[(stats.items[`${type}:${p}`] || { box: 0 }).box]);
  let r = Math.random() * ws.reduce((a, b) => a + b, 0);
  for (let i = 0; i < candidates.length; i++) { r -= ws[i]; if (r <= 0) return candidates[i]; }
  return candidates[candidates.length - 1];
}
const ALL = [...Array(12).keys()];
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const shuffle = (a) => a.map((v) => [Math.random(), v]).sort((x, y) => x[0] - y[0]).map((x) => x[1]);
function options(correct, pool, n = 4) {
  return shuffle([correct, ...shuffle([...new Set(pool)].filter((x) => x !== correct)).slice(0, n - 1)]);
}

// ----- Practice: question types ------------------------------------------------
const SKILLS = {
  fifth: 'A 5th up / the V chord',
  fourth: 'A 4th up / the IV chord',
  sigToKey: 'Key from its signature',
  keyToSig: 'How many sharps or flats',
  nameAccs: 'Which sharps or flats',
  relMinor: 'Relative minor',
  relMajor: 'Relative major',
  chordsInKey: 'All six chords in a key',
  romanTap: 'Find a chord by numeral',
  transpose: 'Transposing',
};

const DRILLS = [
  { id: 'mixed', name: 'Mixed', types: Object.keys(SKILLS) },
  { id: 'fifths', name: '5ths and 4ths', types: ['fifth', 'fourth'] },
  { id: 'sigs', name: 'Key signatures', types: ['sigToKey', 'keyToSig', 'nameAccs'] },
  { id: 'rel', name: 'Relative minors', types: ['relMinor', 'relMajor'] },
  { id: 'chords', name: 'Chords in a key', types: ['chordsInKey', 'romanTap'] },
  { id: 'transpose', name: 'Transposing', types: ['transpose'] },
  { id: 'build', name: 'Build the circle', types: [] },
];

const steps = (n) => `${n} step${n > 1 ? 's' : ''}`;

const GEN = {
  fifth() {
    const p = weightedPos('fifth', ALL);
    const asChord = Math.random() < 0.5;
    return {
      item: `fifth:${p}`, keys: [p],
      prompt: asChord ? `What is the <b>V</b> chord in <b>${K(p)} major</b>?` : `What is a <b>5th above ${K(p)}</b>?`,
      how: 'Tap it on the wheel.', input: 'tap', target: oid(p + 1), show: [oid(p)],
      explain: `<b>${K(p + 1)}</b> is one step clockwise from ${K(p)}. Clockwise is always up a 5th, so the V chord is always the clockwise neighbour.`,
      after: () => playChords([cellMidis(oid(p)), cellMidis(oid(p + 1))], 0.7),
    };
  },
  fourth() {
    const p = weightedPos('fourth', ALL);
    const asChord = Math.random() < 0.5;
    return {
      item: `fourth:${p}`, keys: [p],
      prompt: asChord ? `What is the <b>IV</b> chord in <b>${K(p)} major</b>?` : `What is a <b>4th above ${K(p)}</b>?`,
      how: 'Tap it on the wheel.', input: 'tap', target: oid(p - 1), show: [oid(p)],
      explain: `<b>${K(p - 1)}</b> is one step anticlockwise from ${K(p)}. Anticlockwise is up a 4th, so the IV chord is always the anticlockwise neighbour.`,
      after: () => playChords([cellMidis(oid(p)), cellMidis(oid(p - 1))], 0.7),
    };
  },
  sigToKey() {
    const p = weightedPos('sigToKey', ALL);
    const s = sig(p);
    const how = s.n === 0 ? 'It is at 12 o’clock.'
      : s.kind === 'sharp' ? `${steps(s.n)} clockwise from C: ${s.n} o’clock.`
        : `${steps(s.n)} anticlockwise from C: ${12 - s.n} o’clock.`;
    return {
      item: `sigToKey:${p}`, keys: [p],
      prompt: `Tap the major key with <b>${s.words}</b>.`,
      how: 'Use the clock: sharps count forward from 12, flats count back.', input: 'tap', target: oid(p),
      explain: `<b>${K(p)}</b>. ${how}${s.n ? ` Its ${s.kind}s: ${s.list.join(' ')}.` : ''}`,
      after: () => playChord(cellMidis(oid(p))),
    };
  },
  keyToSig() {
    const p = weightedPos('keyToSig', ALL);
    const s = sig(p);
    const pool = ALL.map((x) => sig(x).label);
    return {
      item: `keyToSig:${p}`, keys: [p],
      prompt: `How many sharps or flats does <b>${K(p)} major</b> have?`,
      how: 'Picture where it sits on the clock.', input: 'choice', target: s.label,
      options: options(s.label, pool),
      explain: s.n === 0 ? 'C major has none: it is at 12 o’clock.'
        : `${K(p)} is at ${s.kind === 'sharp' ? s.n : 12 - s.n} o’clock, ${steps(s.n)} ${s.kind === 'sharp' ? 'clockwise' : 'anticlockwise'} from C: <b>${s.words}</b> (${s.list.join(' ')}).`,
      show: [oid(p)],
    };
  },
  nameAccs() {
    const p = weightedPos('nameAccs', ALL.filter((x) => x !== 0));
    const s = sig(p);
    const src = s.kind === 'sharp' ? SHARPS : FLATS;
    const other = s.kind === 'sharp' ? FLATS : SHARPS;
    const pool = [
      src.slice(0, s.n + 1).join(' '),
      other.slice(0, s.n).join(' '),
    ];
    if (s.n > 1) {
      pool.push(src.slice(0, s.n - 1).join(' '));
      const sw = src.slice(0, s.n); [sw[0], sw[1]] = [sw[1], sw[0]]; pool.push(sw.join(' '));
    } else pool.push(src.slice(1, 2).join(' '));
    const answer = s.list.join(' ');
    return {
      item: `nameAccs:${p}`, keys: [p],
      prompt: `Which ${s.kind === 'sharp' ? 'sharps' : 'flats'} are in <b>${K(p)} major</b>, in order?`,
      how: s.kind === 'sharp' ? 'Father Charles Goes Down And Ends Battle.' : 'Battle Ends And Down Goes Charles’ Father.',
      input: 'choice', target: answer, options: options(answer, pool),
      explain: `${K(p)} major has ${s.words}. ${s.kind === 'sharp' ? 'Sharps' : 'Flats'} always come in the order ${src.join(' ')}, so take the first ${s.n}: <b>${answer}</b>.`,
      show: [oid(p)],
    };
  },
  relMinor() {
    const p = weightedPos('relMinor', ALL);
    return {
      item: `relMinor:${p}`, keys: [p],
      prompt: `Tap the <b>relative minor</b> of <b>${K(p)} major</b>.`,
      how: 'It shares the same key signature.', input: 'tap', target: iid(p), show: [oid(p)],
      explain: `<b>${M(p)}</b> sits just inside ${K(p)}, with the same ${sig(p).words}. Check: 3 half steps down from ${K(p)} is ${M(p).slice(0, -1)}.`,
      after: () => playChords([cellMidis(oid(p)), cellMidis(iid(p))], 0.8),
    };
  },
  relMajor() {
    const p = weightedPos('relMajor', ALL);
    return {
      item: `relMajor:${p}`, keys: [p],
      prompt: `Tap the <b>relative major</b> of <b>${M(p).slice(0, -1)} minor</b>.`,
      how: 'It shares the same key signature.', input: 'tap', target: oid(p), show: [iid(p)],
      explain: `<b>${K(p)} major</b> sits just outside ${M(p)}. Check: 3 half steps up from ${M(p).slice(0, -1)} is ${K(p)}.`,
      after: () => playChords([cellMidis(iid(p)), cellMidis(oid(p))], 0.8),
    };
  },
  chordsInKey() {
    const p = weightedPos('chordsInKey', ALL);
    const minor = Math.random() < 0.3;
    const set = [oid(p - 1), oid(p), oid(p + 1), iid(p - 1), iid(p), iid(p + 1)];
    const info = keyInfo(p, minor);
    return {
      item: `chordsInKey:${p}`, keys: [p],
      prompt: `Tap the <b>six chords</b> in <b>${info.title}</b>, then press Check.`,
      how: 'They form one block on the wheel.', input: 'multi', target: set,
      explain: `${info.chords.filter((c) => c.cell).map((c) => `${c.num} <b>${c.name}</b>`).join(', ')}. The key, its two neighbours, and the three chords on the other ring.`,
      after: () => playChords([0, 3, 4, 0].map((i) => info.chords[i].midis), 0.6),
    };
  },
  romanTap() {
    const p = weightedPos('romanTap', ALL);
    const choices = [['ii', iid(p - 1)], ['iii', iid(p + 1)], ['IV', oid(p - 1)], ['V', oid(p + 1)], ['vi', iid(p)]];
    const [num, target] = pick(choices);
    const where = { ii: 'inside, anticlockwise', iii: 'inside, clockwise', IV: 'outside, anticlockwise', V: 'outside, clockwise', vi: 'directly inside' }[num];
    return {
      item: `romanTap:${p}`, keys: [p],
      prompt: `Tap the <b>${num}</b> chord in <b>${K(p)} major</b>.`,
      how: 'Find the key first, then the block around it.', input: 'tap', target, show: [oid(p)],
      explain: `<b>${cellName(target)}</b>. The ${num} chord is always ${where} from the key.`,
      after: () => playChords([cellMidis(oid(p)), cellMidis(target)], 0.7),
    };
  },
  transpose() {
    const PROGS = [['I', 'V', 'vi', 'IV'], ['I', 'vi', 'IV', 'V'], ['I', 'IV', 'V', 'I'], ['ii', 'V', 'I'], ['vi', 'IV', 'I', 'V'], ['I', 'iii', 'IV', 'V']];
    const at = { I: (p) => oid(p), IV: (p) => oid(p - 1), V: (p) => oid(p + 1), ii: (p) => iid(p - 1), iii: (p) => iid(p + 1), vi: (p) => iid(p) };
    // Keep both keys out of the bottom of the wheel (B, F♯/G♭, D♭), where chords
    // have two names and the wheel's spelling can be the wrong one for the key.
    const plain = (p) => ![5, 6, 7].includes(mod(p, 12));
    const b = weightedPos('transpose', ALL.filter(plain));
    const d = pick([-3, -2, -1, 1, 2, 3].filter((x) => plain(b - x)));
    const a = mod(b - d, 12);
    const prog = pick(PROGS);
    const from = prog.map((n) => at[n](a));
    const to = prog.map((n) => at[n](b));
    return {
      item: `transpose:${b}`, keys: [a, b],
      prompt: `Transpose <b>${from.map(cellName).join(' – ')}</b> from ${K(a)} to <b>${K(b)}</b>.`,
      how: 'Tap the new chords on the wheel, in order.', input: 'seq', target: to, show: [],
      explain: `${K(b)} is ${steps(Math.abs(d))} ${d > 0 ? 'clockwise' : 'anticlockwise'} from ${K(a)}, so every chord moves ${steps(Math.abs(d))} that way: <b>${to.map(cellName).join(' – ')}</b>. In numerals it is ${prog.join('–')} in both keys.`,
      after: () => playChords(to.map(cellMidis), 0.75),
    };
  },
};

// ----- Practice: running questions --------------------------------------------
let q = null;
const session = { right: 0, total: 0, streak: 0 };

function startDrill() {
  document.querySelectorAll('#drillChips button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.drill === state.drill)));
  $('practiceToggles').hidden = state.drill === 'build';
  if (state.drill === 'build') startBuildIntro();
  else nextQuestion();
}

function nextQuestion() {
  stopAnim();
  stopBuildTimer();
  const drill = DRILLS.find((d) => d.id === state.drill);
  const type = pick(drill.types);
  q = { type, ...GEN[type](), done: false, picked: [], seq: [] };
  clearMarks();
  const w = $('wheel');
  w.classList.add('noSigs');
  w.classList.toggle('blank', state.hideLabels);
  hub(session.streak ? 'in a row' : '', session.streak ? String(session.streak) : '?', '');
  $('qPrompt').innerHTML = `${q.prompt}<span class="how">${q.how}</span>`;
  const input = $('qInput');
  input.innerHTML = '';
  if (q.input === 'choice') {
    q.options.forEach((o) => {
      const b = document.createElement('button');
      b.className = 'opt';
      b.textContent = o;
      b.onclick = () => answerChoice(b, o);
      input.appendChild(b);
    });
  } else if (q.input === 'multi') {
    const b = document.createElement('button');
    b.className = 'fileBtn';
    b.id = 'checkBtn';
    b.textContent = 'Check (0 of 6)';
    b.onclick = checkMulti;
    input.appendChild(b);
  } else if (q.input === 'seq') {
    input.innerHTML = `<div class="seqSlots">${q.target.map(() => '<span class="slot">?</span>').join('')}</div>`;
  }
  $('qFeedback').innerHTML = '';
  $('qNext').textContent = 'Skip';
  renderSession();
}

function answerTap(id) {
  if (state.drill === 'build') return buildTap(id);
  if (!q || q.done) { flash(id); playChord(cellMidis(id)); return; }
  if (q.input === 'tap') {
    const ok = id === q.target;
    mark(q.target, 'ok');
    mark(q.target, 'reveal');
    if (!ok) { mark(id, 'bad'); mark(id, 'reveal'); }
    finish(ok, ok ? '' : `You tapped ${cellName(id)}.`);
  } else if (q.input === 'multi') {
    const i = q.picked.indexOf(id);
    if (i >= 0) { q.picked.splice(i, 1); unmark(id, 'picked'); }
    else { q.picked.push(id); mark(id, 'picked'); }
    $('checkBtn').textContent = `Check (${q.picked.length} of 6)`;
  } else if (q.input === 'seq') {
    q.seq.push(id);
    flash(id, 350);
    playChord(cellMidis(id), 0.5);
    const slots = [...document.querySelectorAll('.slot')];
    const slot = slots[q.seq.length - 1];
    slot.textContent = cellName(id);
    slot.classList.add('filled');
    if (q.seq.length === q.target.length) {
      let ok = true;
      q.seq.forEach((s, i) => {
        const r = s === q.target[i];
        if (!r) ok = false;
        slots[i].classList.add(r ? 'right' : 'wrong');
        if (!r) slots[i].textContent = `${cellName(s)} → ${cellName(q.target[i])}`;
      });
      q.target.forEach((t) => { mark(t, 'ok'); mark(t, 'reveal'); });
      finish(ok);
    }
  }
}

function checkMulti() {
  if (q.done) return;
  const set = new Set(q.target);
  const ok = q.picked.length === set.size && q.picked.every((x) => set.has(x));
  q.picked.forEach((x) => { if (!set.has(x)) { mark(x, 'bad'); mark(x, 'reveal'); } });
  q.target.forEach((t) => { unmark(t, 'picked'); mark(t, 'ok'); mark(t, 'reveal'); });
  const missed = q.target.filter((t) => !q.picked.includes(t)).length;
  finish(ok, ok ? '' : `${missed ? `${missed} missed. ` : ''}`);
  $('checkBtn').disabled = true;
}

function answerChoice(btn, choice) {
  if (q.done) return;
  const ok = choice === q.target;
  document.querySelectorAll('#qInput .opt').forEach((b) => {
    b.disabled = true;
    if (b.textContent === q.target) b.classList.add('right');
  });
  if (!ok) btn.classList.add('wrong');
  (q.show || []).forEach((id) => { mark(id, 'sel'); mark(id, 'reveal'); });
  finish(ok);
}

function finish(ok, extra = '') {
  q.done = true;
  record(q, ok);
  countAnswer();
  session.total++;
  if (ok) { session.right++; session.streak++; } else session.streak = 0;
  (q.show || []).forEach((id) => mark(id, 'reveal'));
  $('qFeedback').innerHTML = `${ok ? '<span class="ok">Right.</span>' : `<span class="no">Not quite.</span> ${extra}`} ${q.explain}`;
  $('qNext').textContent = 'Next question';
  hub(session.streak ? 'in a row' : 'streak', String(session.streak), ok ? 'right' : 'start again');
  renderSession();
  if (q.after) q.after();
  $('qNext').focus({ preventScroll: true });
}

function renderSession() {
  $('qSession').textContent = session.total ? `${session.right} of ${session.total} right this session` : '';
}

// Today's plan: every answer counts towards the day, and a plan step (?step=)
// is done after `goal` answers in this visit.
let answered = 0;
let stepDone = false;
function countAnswer() {
  if (!window.Practice) return;
  Practice.log('circle');
  answered++;
  if (Practice.step && !stepDone && state.mode === 'practice' && answered >= (Practice.goal || 5)) {
    stepDone = true;
    Practice.completeStep(Practice.step, `${answered} circle questions done.`);
  }
}

// ----- Practice: build the circle -------------------------------------------
let build = null;
let buildTimer = null;
function stopBuildTimer() { if (buildTimer) { clearInterval(buildTimer); buildTimer = null; } }
const fmt = (ms) => `${(ms / 1000).toFixed(1)} s`;

function startBuildIntro() {
  stopBuildTimer();
  build = null;
  clearMarks();
  const w = $('wheel');
  w.classList.add('blank', 'noSigs');
  mark('o0', 'reveal');
  hub('build', 'C', 'is at 12');
  const best = stats.build.best, bestM = stats.build.bestMinor;
  $('qPrompt').innerHTML = `Put every key in its place, from memory.<span class="how">You'll be given the keys in random order; tap where each one goes. C is already in place at 12 o’clock. Aim for no mistakes first, then speed.</span>`;
  $('qInput').innerHTML = `<label class="ctrlLabel"><input type="checkbox" id="buildMinor"> Include the minor ring</label>
    <button class="fileBtn" id="buildStart">Start</button>`;
  $('qFeedback').innerHTML = [best ? `Best clean run: <b>${fmt(best)}</b>` : '', bestM ? `With minors: <b>${fmt(bestM)}</b>` : ''].filter(Boolean).join('<br>');
  $('qNext').textContent = 'Restart';
  $('qSession').textContent = '';
  $('buildStart').onclick = () => startBuild($('buildMinor').checked);
}

function startBuild(withMinor) {
  const items = ALL.filter((p) => p !== 0).map(oid);
  if (withMinor) items.push(...ALL.map(iid));
  build = { queue: shuffle(items), done: new Set(['o0']), mistakes: 0, t0: performance.now(), withMinor, total: items.length };
  $('qInput').innerHTML = '';
  $('qFeedback').innerHTML = '';
  buildTimer = setInterval(renderBuild, 100);
  renderBuild();
}

function renderBuild() {
  if (!build) return;
  const cur = build.queue[0];
  const placed = build.total - build.queue.length;
  if (cur) $('qPrompt').innerHTML = `Tap where <b>${cellName(cur)}</b> goes.<span class="how">${cur[0] === 'o' ? 'Outer ring' : 'Inner ring'}</span>`;
  $('qSession').textContent = `${placed} of ${build.total} placed, ${build.mistakes} mistake${build.mistakes === 1 ? '' : 's'}, ${fmt(performance.now() - build.t0)}`;
  hub(`${placed} / ${build.total}`, cur ? cellName(cur) : '✓', cur ? 'goes where?' : 'done');
}

function buildTap(id) {
  if (!build || !build.queue.length) { flash(id); return; }
  if (build.done.has(id)) return;
  const cur = build.queue[0];
  if (id === cur) {
    build.queue.shift();
    build.done.add(id);
    mark(id, 'reveal');
    mark(id, 'ok');
    playChord(cellMidis(id), 0.6);
    setTimeout(() => unmark(id, 'ok'), 400);
    if (!build.queue.length) return finishBuild();
  } else {
    build.mistakes++;
    mark(id, 'bad');
    setTimeout(() => unmark(id, 'bad'), 450);
  }
  renderBuild();
}

function finishBuild() {
  stopBuildTimer();
  const ms = performance.now() - build.t0;
  const key = build.withMinor ? 'bestMinor' : 'best';
  let record_ = '';
  if (build.mistakes === 0 && (!stats.build[key] || ms < stats.build[key])) {
    stats.build[key] = ms;
    saveStats();
    record_ = ' New best clean run.';
  }
  const sk = stats.skills.build || { seen: 0, right: 0 };
  sk.seen++;
  if (build.mistakes === 0) sk.right++;
  stats.skills.build = sk;
  saveStats();
  countAnswer();
  renderBuild();
  $('qPrompt').innerHTML = `<span class="buildStats">${fmt(ms)}</span><span class="how">${build.mistakes} mistake${build.mistakes === 1 ? '' : 's'}.${record_}</span>`;
  $('qFeedback').innerHTML = build.mistakes ? 'Run it again until it is clean, then chase the time.' : 'Clean run. Try it with the minor ring next.';
  $('qNext').textContent = 'Go again';
  playChords([cellMidis('o0'), cellMidis('o11'), cellMidis('o1'), cellMidis('o0')], 0.5);
}

// ----- Progress -------------------------------------------------------------
function renderProgress() {
  clearMarks();
  const per = ALL.map(() => []);
  Object.values(stats.items).forEach((it) => (it.keys || []).forEach((p) => per[p].push(it.box)));
  ALL.forEach((p) => {
    const boxes = per[p];
    const id = oid(p);
    if (!boxes.length) { mark(id, 'heat'); return; }
    const avg = boxes.reduce((a, b) => a + b, 0) / boxes.length;
    mark(id, 'h' + Math.max(1, Math.min(4, 1 + Math.round((avg / 4) * 3))));
  });
  const seen = Object.values(stats.skills).reduce((a, s) => a + s.seen, 0);
  hub('answered', String(seen), 'questions');
  const list = $('skillList');
  list.innerHTML = Object.entries(SKILLS).map(([type, name]) => {
    const s = stats.skills[type];
    const pct = s && s.seen ? Math.round((s.right / s.seen) * 100) : 0;
    return `<div class="skill"><div class="top"><span>${name}</span><span>${s ? `${pct}% of ${s.seen}` : 'not tried'}</span></div><div class="bar"><i style="width:${pct}%"></i></div></div>`;
  }).join('');
  const b = stats.build;
  $('buildBest').innerHTML = `Build the circle, best clean run: <b>${b.best ? fmt(b.best) : 'none yet'}</b>${b.bestMinor ? `, with minors: <b>${fmt(b.bestMinor)}</b>` : ''}`;
}

// ----- Transpose a song -------------------------------------------------------
// The user types a song's chords. We find the key they most likely belong to,
// show them on the wheel, and move them to a new key. Chords are spelled by
// their job in the key (scale degree), not by the letters typed, so B♭ in F
// becomes C in G and never B♯ or A♯.

// Chord suffixes: [pattern, canonical suffix, intervals, family]. Family drives
// key detection ('dom' counts as major, 'sus' fits major or minor).
const QUALS = [
  [/^(maj7|M7|Δ7?|ma7)$/, 'maj7', [0, 4, 7, 11], 'maj'],
  [/^(maj9|M9)$/, 'maj9', [0, 4, 7, 11, 14], 'maj'],
  [/^(m7b5|m7♭5|min7b5|ø7?|-7b5)$/, 'm7♭5', [0, 3, 6, 10], 'dim'],
  [/^(dim7|°7|o7)$/, 'dim7', [0, 3, 6, 9], 'dim'],
  [/^(dim|°|o)$/, 'dim', [0, 3, 6], 'dim'],
  [/^(m7|min7|mi7|-7)$/, 'm7', [0, 3, 7, 10], 'min'],
  [/^(m9|min9)$/, 'm9', [0, 3, 7, 10, 14], 'min'],
  [/^(m6|min6)$/, 'm6', [0, 3, 7, 9], 'min'],
  [/^(madd9|madd2)$/, 'madd9', [0, 3, 7, 14], 'min'],
  [/^(m|min|mi|-)$/, 'm', [0, 3, 7], 'min'],
  [/^(aug|\+)$/, 'aug', [0, 4, 8], 'aug'],
  [/^sus2$/, 'sus2', [0, 2, 7], 'sus'],
  [/^(sus4|sus)$/, 'sus4', [0, 5, 7], 'sus'],
  [/^(7sus4|7sus)$/, '7sus4', [0, 5, 7, 10], 'sus'],
  [/^(add9|add2|2)$/, 'add9', [0, 4, 7, 14], 'maj'],
  [/^6$/, '6', [0, 4, 7, 9], 'maj'],
  [/^9$/, '9', [0, 4, 7, 10, 14], 'dom'],
  [/^7$/, '7', [0, 4, 7, 10], 'dom'],
  [/^5$/, '5', [0, 7], 'sus'],
  [/^(maj|M|)$/, '', [0, 4, 7], 'maj'],
];
const ACC_OF = { '#': 1, '♯': 1, b: -1, '♭': -1, '##': 2, bb: -2 };
const note = (letter, acc) => ({ letter, pc: mod(NATURAL_PC[letter] + acc, 12) });

function parseChord(tok) {
  const t = tok.replace(/^\(|\)$/g, '');
  const m = /^([A-Ga-g])(##|bb|[#b♯♭]?)(.*?)(?:\/([A-Ga-g])([#b♯♭]?))?$/.exec(t);
  if (!m) return null;
  const q = QUALS.find(([re]) => re.test(m[3]));
  if (!q) return null;
  return {
    text: tok,
    root: note(LETTERS.indexOf(m[1].toUpperCase()), ACC_OF[m[2]] || 0),
    suffix: q[1], ints: q[2], fam: q[3],
    bass: m[4] ? note(LETTERS.indexOf(m[4].toUpperCase()), ACC_OF[m[5]] || 0) : null,
  };
}

// Free text -> { chords, unknown }. Bar lines, commas and repeat marks are ignored.
function parseChords(text) {
  const chords = [], unknown = [];
  text.replace(/[|,;[\]]/g, ' ').split(/\s+/).forEach((tok) => {
    if (!tok || /^([-–—.:]+|x\d+|\d+x|%)$/i.test(tok)) return;
    const c = parseChord(tok);
    if (c) chords.push(c); else unknown.push(tok);
  });
  return { chords, unknown };
}

// ----- Keys ----------------------------------------------------------------------
// Keys are named as on the wheel, plus G♭ major / E♭ minor for the flat side of
// the 6 o'clock key. key.flats decides how chromatic notes fall back.
function makeKey(name) {
  const minor = name.endsWith('m');
  const tonic = minor ? name.slice(0, -1) : name;
  const letter = LETTERS.indexOf(tonic[0]);
  const acc = tonic.includes('♯') ? 1 : tonic.includes('♭') ? -1 : 0;
  const pc = mod(NATURAL_PC[letter] + acc, 12);
  const pos = minor ? mod(7 * (pc - 9), 12) : mod(7 * pc, 12);
  const flats = acc < 0 || (acc === 0 && (pos === 0 || pos > 6) && !(minor ? MIN[pos] : KEY[pos]).includes('♯'));
  const sys = minor ? MINOR : MAJOR;
  return {
    name, minor, tonic, letter, pc, pos, flats,
    title: `${tonic} ${minor ? 'minor' : 'major'}`,
    cell: (minor ? iid : oid)(pos),
    scale: sys.semis.map((s, i) => spell(letter + i, pc + s)),
    // The raised 7th of a minor key (E♯ in F♯ minor) is a proper name there too.
    lead: minor ? spell(letter + 6, pc + 11) : null,
  };
}
const KEYS = new Map([...KEY, 'G♭', ...MIN, 'E♭m'].map((n) => [n, makeKey(n)]));
// The key at a wheel position, spelled with flats or sharps at 6 o'clock.
const keyAt = (pos, minor, flats) => {
  pos = mod(pos, 12);
  if (pos === 6) return KEYS.get(minor ? (flats ? 'E♭m' : 'D♯m') : (flats ? 'G♭' : 'F♯'));
  return KEYS.get(minor ? MIN[pos] : KEY[pos]);
};

// ----- Key detection ---------------------------------------------------------------
// Each chord scores for a candidate key by the job it would do there: I/i, IV and
// V count most, other diatonic chords less, chords outside the key cost a little.
// Starting or ending on the tonic is a strong hint too.
const DEG_MAJ = { 0: ['maj', 3], 2: ['min', 1.5], 4: ['min', 1], 5: ['maj', 2], 7: ['maj', 2], 9: ['min', 1.5], 11: ['dim', 1] };
const DEG_MIN = { 0: ['min', 3], 2: ['dim', 1], 3: ['maj', 1.2], 5: ['min', 2], 7: ['min', 1.5], 8: ['maj', 1.2], 10: ['maj', 1.2], 11: ['dim', 0.8] };
function fits(fam, want) {
  if (fam === 'dom') fam = 'maj';
  return fam === want || (fam === 'sus' && want !== 'dim');
}
function scoreKey(chords, key) {
  const deg = key.minor ? DEG_MIN : DEG_MAJ;
  let score = 0, inKey = 0;
  chords.forEach((c, i) => {
    const s = mod(c.root.pc - key.pc, 12);
    let d = deg[s];
    // Minor songs usually borrow the major V (E in A minor).
    if (key.minor && s === 7 && (c.fam === 'maj' || c.fam === 'dom')) d = ['maj', 2];
    if (d && fits(c.fam, d[0])) {
      score += d[1];
      inKey++;
      if (s === 7 && c.fam === 'dom') score += 0.5;   // V7 points straight at the tonic
      if (s === 0 && (i === 0 || i === chords.length - 1)) score += 1;
    } else score -= 0.5;
  });
  return { key, score, inKey };
}
function detectKey(chords) {
  if (!chords.length) return [];
  // Spell the 6 o'clock key the way the user spells their chords.
  const flats = chords.filter((c) => /[b♭]/.test(c.text.slice(1, 2))).length > chords.filter((c) => /[#♯]/.test(c.text.slice(1, 2))).length;
  const out = [];
  for (let p = 0; p < 12; p++) [false, true].forEach((minor) => out.push(scoreKey(chords, keyAt(p, minor, flats))));
  // Stable sort keeps major before its relative minor on a tie.
  return out.sort((a, b) => b.score - a.score);
}

// ----- Spelling in a key --------------------------------------------------------------
// Half steps above the tonic -> letter steps. Chromatic notes take the usual
// names: ♭2 ♭3 ♯4 ♭6 ♭7 (raised 3rd/6th/7th in minor come out right as well).
const STEP_LETTERS = [0, 1, 1, 2, 2, 3, 3, 4, 5, 5, 6, 6];
const SHARP_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const FLAT_NAMES = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'];
function spellIn(key, pc) {
  const name = spell(key.letter + STEP_LETTERS[mod(pc - key.pc, 12)], pc);
  // A chromatic chord can land on a double sharp or E♯-style name that no
  // player wants to read; use the plain name in the key's direction instead.
  const odd = /𝄪|𝄫/.test(name) || (/^(E♯|B♯|C♭|F♭)$/.test(name) && !key.scale.includes(name) && name !== key.lead);
  return odd ? (key.flats ? FLAT_NAMES : SHARP_NAMES)[mod(pc, 12)] : name;
}
const chordName = (key, c, shift = 0) =>
  spellIn(key, c.root.pc + shift) + c.suffix + (c.bass ? '/' + spellIn(key, c.bass.pc + shift) : '');

const NUM_MAJ = ['I', '♭II', 'II', '♭III', 'III', 'IV', '♯IV', 'V', '♭VI', 'VI', '♭VII', 'VII'];
const NUM_MIN = ['I', '♭II', 'II', 'III', '♯III', 'IV', '♯IV', 'V', 'VI', '♯VI', 'VII', '♯VII'];
const NUM_SUFFIX = { dim: '°', dim7: '°7', 'm7♭5': 'ø7', aug: '+', m7: '7', m9: '9', m6: '6', madd9: 'add9', m: '' };
function numeral(key, c, shift = 0) {
  const s = mod(c.root.pc + shift - key.pc, 12);
  let n = (key.minor ? NUM_MIN : NUM_MAJ)[s];
  if (key.minor && s === 11 && c.fam === 'dim') n = 'VII';   // the leading-tone chord is plain vii°
  if (c.fam === 'min' || c.fam === 'dim') n = n.toLowerCase();
  return n + (c.suffix in NUM_SUFFIX ? NUM_SUFFIX[c.suffix] : c.suffix);
}

// Where a chord sits on the wheel: majors outside, minors inside. Diminished
// chords have no cell.
function chordCell(c) {
  if (c.fam === 'dim') return null;
  return c.fam === 'min' ? iid(7 * (c.root.pc - 9)) : oid(7 * c.root.pc);
}

// Piano voicing: bass note (or slash bass) low, chord in the middle of the keyboard.
function voicing(c, shift) {
  const root = mod(c.root.pc + shift, 12);
  const bass = mod((c.bass ? c.bass.pc : c.root.pc) + shift, 12);
  const top = 55 + mod(root - 7, 12);
  return [40 + mod(bass - 4, 12), ...c.ints.map((i) => top + i)];
}

// How far apart two keys are, in half steps and in steps round the wheel.
function shiftWords(from, to) {
  const up = mod(to.pc - from.pc, 12);
  const turn = mod(to.pos - from.pos, 12);
  const half = up === 0 ? 'Same pitch' : up <= 6 ? `Up ${up} half step${up > 1 ? 's' : ''}` : `Down ${12 - up} half step${12 - up > 1 ? 's' : ''}`;
  const wheel = turn === 0 ? 'the wheel stays put' : turn <= 6 ? `turn the wheel ${steps(turn)} clockwise` : `turn the wheel ${steps(12 - turn)} anticlockwise`;
  return { up, turn: turn <= 6 ? turn : turn - 12, text: `${half} · ${wheel}` };
}

// ----- Fit my voice -------------------------------------------------------------------
const NOTE_NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
const midiName = (m) => NOTE_NAMES[mod(m, 12)] + (Math.floor(m / 12) - 1);

// For each key in the song's mode, the octave placement of the melody that sits
// best in the singer's range. margin < 0 means it sticks out by that much.
function voiceFits(from, low, high, range) {
  const out = [];
  for (let p = 0; p < 12; p++) {
    const key = keyAt(p, from.minor, from.flats);
    const d0 = mod(key.pc - from.pc, 12);
    let best = null;
    [d0 - 12, d0].forEach((d) => {
      const margin = Math.min(low + d - range.low, range.high - (high + d));
      if (!best || margin > best.margin || (margin === best.margin && Math.abs(d) < Math.abs(best.d))) best = { key, d, margin };
    });
    out.push(best);
  }
  return out.sort((a, b) => b.margin - a.margin || Math.abs(a.d) - Math.abs(b.d));
}

// ----- Transpose: state and view ----------------------------------------------------------
const TP_KEY = 'circle.transpose.v1';
const tp = { text: '', from: 'auto', to: '', melLow: '', melHigh: '' };
let tpDone = false;        // the plan step for this visit has been completed
let tpLogged = '';         // last transposition counted in the practice log

function tpSave() { try { localStorage.setItem(TP_KEY, JSON.stringify(tp)); } catch (_) {} }

// Everything the view needs, worked out from tp.
function tpModel() {
  const { chords, unknown } = parseChords(tp.text);
  const ranked = detectKey(chords);
  const detected = ranked[0] ? ranked[0].key : null;
  const from = tp.from !== 'auto' && KEYS.has(tp.from) ? KEYS.get(tp.from) : detected;
  let to = from && KEYS.has(tp.to) ? KEYS.get(tp.to) : null;
  // The target keeps the song's mode: a minor song moves to a minor key.
  if (to && from && to.minor !== from.minor) to = keyAt(to.minor ? to.pos + 3 : to.pos - 3, from.minor, to.flats);
  return { chords, unknown, ranked, detected, from, to };
}

function initTranspose(url) {
  try { Object.assign(tp, JSON.parse(localStorage.getItem(TP_KEY)) || {}); } catch (_) {}
  if (url.get('chords')) tp.text = url.get('chords');
  if (url.get('to') && KEYS.has(url.get('to'))) tp.to = url.get('to');

  const keyOpts = (list) => list.map((n) => `<option value="${n}">${KEYS.get(n).title}</option>`).join('');
  const majors = [...KEY.slice(0, 7), 'G♭', ...KEY.slice(7)];
  const minors = [...MIN.slice(0, 7), 'E♭m', ...MIN.slice(7)];
  $('tpFrom').innerHTML = `<option value="auto">Detect</option><optgroup label="Major">${keyOpts(majors)}</optgroup><optgroup label="Minor">${keyOpts(minors)}</optgroup>`;
  const noteOpts = (label) => `<option value="">${label}</option>` +
    Array.from({ length: 49 }, (_, i) => 36 + i).map((m) => `<option value="${m}">${midiName(m)}</option>`).join('');
  $('tpMelLow').innerHTML = noteOpts('Lowest');
  $('tpMelHigh').innerHTML = noteOpts('Highest');

  const input = $('tpInput');
  input.value = tp.text;
  input.addEventListener('input', () => { tp.text = input.value; tpSave(); renderTranspose(); });
  $('tpFrom').addEventListener('change', (e) => { tp.from = e.target.value; tpSave(); renderTranspose(); });
  $('tpTo').addEventListener('change', (e) => { tp.to = e.target.value; tpSave(); renderTranspose(); });
  $('tpMelLow').addEventListener('change', (e) => { tp.melLow = e.target.value; tpSave(); renderVoice(tpModel()); });
  $('tpMelHigh').addEventListener('change', (e) => { tp.melHigh = e.target.value; tpSave(); renderVoice(tpModel()); });
  $('tpExamples').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    tp.text = input.value = b.dataset.chords;
    tp.from = 'auto';
    tpSave();
    renderTranspose();
  });
}

function tpAdd(name) {
  const input = $('tpInput');
  tp.text = input.value = (input.value.trim() ? input.value.trim() + ' ' : '') + name;
  tpSave();
  renderTranspose();
}

// Tapping the wheel picks the new key. A cell on the other ring is read by its
// letter: tapping D for a minor song means D minor.
function tpPickCell(id) {
  const m = tpModel();
  const p = +id.slice(1);
  const tapped = id[0] === 'i' ? keyAt(p, true, m.from && m.from.flats) : keyAt(p, false, m.from && m.from.flats);
  let key = tapped;
  if (m.from && tapped.minor !== m.from.minor) key = keyAt(tapped.minor ? p + 3 : p - 3, m.from.minor, m.from.flats);
  tp.to = key.name;
  tpSave();
  renderTranspose();
  flash(key.cell, 500);
}

function renderTranspose() {
  const m = tpModel();
  const { chords, from, to } = m;

  // Quick-add chips: the chords of the song's key (C major until there is one).
  const k = from || KEYS.get('C');
  const sys = k.minor ? MINOR : MAJOR;
  const chipNames = sys.semis.map((s, i) => spellIn(k, k.pc + s) + sys.quals[i]);
  chipNames.splice(5, 0, spellIn(k, k.pc + 7) + '7');
  $('tpChips').innerHTML = chipNames.map((n) => `<button data-add="${n}">${n}</button>`).join('') +
    '<button data-act="undo" aria-label="Remove the last chord">Undo</button><button data-act="clear">Clear</button>';
  $('tpChips').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
    if (b.dataset.add) return tpAdd(b.dataset.add);
    const input = $('tpInput');
    tp.text = input.value = b.dataset.act === 'clear' ? '' : input.value.trim().split(/\s+/).slice(0, -1).join(' ');
    tpSave();
    renderTranspose();
  }));

  $('tpUnknown').textContent = m.unknown.length ? `Not a chord I know: ${m.unknown.join(', ')}` : '';
  $('tpFrom').value = tp.from !== 'auto' && KEYS.has(tp.from) ? tp.from : 'auto';
  $('tpFrom').options[0].textContent = m.detected ? `Detect (${m.detected.title})` : 'Detect';

  // Target options follow the song's mode.
  const minor = from ? from.minor : false;
  const names = minor ? [...MIN.slice(0, 7), 'E♭m', ...MIN.slice(7)] : [...KEY.slice(0, 7), 'G♭', ...KEY.slice(7)];
  $('tpTo').innerHTML = `<option value="">Choose…</option>` + names.map((n) => `<option value="${n}">${KEYS.get(n).title}</option>`).join('');
  $('tpTo').value = to ? to.name : '';
  $('tpTo').disabled = !from;

  // Detection summary.
  let det = '';
  if (from) {
    const sc = scoreKey(chords, from);
    det = `<b>${from.title}</b>: ${sc.inKey} of ${chords.length} chord${chords.length > 1 ? 's' : ''} belong to the key.`;
    const rel = keyAt(from.pos, !from.minor, from.flats);
    if (tp.from === 'auto') det += ` Same notes as ${rel.title}; choose it if the song feels centred there.`;
  }
  $('tpDetect').innerHTML = chords.length ? det : 'Type chords above, tap them in, or try an example.';

  // Wheel: song chords in blue, new-key chords in violet, the two keys stronger.
  clearMarks();
  const srcCells = new Set(chords.map(chordCell).filter(Boolean));
  const shift = from && to ? mod(to.pc - from.pc, 12) : 0;
  const dstCells = new Set(from && to ? chords.map((c) => chordCell({ ...c, root: { pc: c.root.pc + shift } })).filter(Boolean) : []);
  srcCells.forEach((id) => mark(id, dstCells.has(id) ? 'both' : 'src'));
  dstCells.forEach((id) => { if (!srcCells.has(id)) mark(id, 'dst'); });
  if (from) { mark(from.cell, 'srcKey'); sigEls[from.pos].classList.add('hot'); }
  if (to) { mark(to.cell, 'dstKey'); sigEls[to.pos].classList.add('hot'); }

  const sh = from && to ? shiftWords(from, to) : null;
  if (sh) hub(`${from.tonic} → ${to.tonic}`, sh.turn === 0 ? '0' : `${sh.turn > 0 ? '+' : '−'}${Math.abs(sh.turn)}`, sh.turn === 0 ? 'same place' : sh.turn > 0 ? 'steps clockwise' : 'steps anticlockwise');
  else if (from) hub('song key', from.minor ? from.tonic + 'm' : from.tonic, 'now tap a new key');
  else hub('', '', '');
  $('tpShift').textContent = sh ? sh.text + '.' : '';
  $('tpShift').hidden = !sh;

  // The two versions, each with numerals and a Play button.
  const card = (key, sh2, label, primary) => `
    <div class="tpVersion">
      <div class="tpHead"><span>${label}</span>
        <button class="${primary ? 'fileBtn primary' : 'playBtn'}" data-play="${sh2}">▶ Play</button></div>
      <div class="tpChords">${chords.map((c, i) => `<button class="tpChord ${c.fam === 'min' ? 'min' : c.fam === 'dim' ? 'dim' : ''}" data-i="${i}" data-shift="${sh2}">
        <span class="n">${numeral(key, c, sh2)}</span><span class="c">${chordName(key, c, sh2)}</span></button>`).join('')}</div>
    </div>`;
  const res = $('tpResult');
  res.innerHTML = from && chords.length
    ? card(from, 0, `Song in ${from.title}`, !to) + (to ? card(to, shift, `In ${to.title}`, true) : '<p class="note">Tap a key on the wheel, or choose one above, to move the song.</p>')
    : '';
  res.querySelectorAll('[data-play]').forEach((b) => b.addEventListener('click', () => tpPlay(m, +b.dataset.play)));
  res.querySelectorAll('.tpChord').forEach((b) => b.addEventListener('click', () => {
    const c = chords[+b.dataset.i];
    const s = +b.dataset.shift;
    play([{ midis: voicing(c, s), at: 0, dur: 1.2 }]);
    const cell = chordCell({ ...c, root: { pc: c.root.pc + s } });
    if (cell) flash(cell, 700);
  }));

  renderVoice(m);
}

function tpPlay(m, shift) {
  const beat = 0.95;
  play(m.chords.map((c, i) => ({ midis: voicing(c, shift), at: i * beat, dur: beat - 0.05 })));
  animate(m.chords.map((c) => () => {
    const cell = chordCell({ ...c, root: { pc: c.root.pc + shift } });
    if (cell) flash(cell, 800);
  }), beat * 1000);
  // Playing the moved version is the finished item: count it once per
  // transposition, and finish a plan step opened with ?step.
  if (!m.to || shift !== mod(m.to.pc - m.from.pc, 12) || !window.Practice) return;
  const sig_ = `${m.from.name}>${m.to.name}:${tp.text}`;
  if (sig_ !== tpLogged) { tpLogged = sig_; Practice.log('circle'); }
  if (Practice.step && !tpDone) { tpDone = true; Practice.completeStep(Practice.step, `Song moved to ${m.to.title}.`); }
}

function renderVoice(m) {
  const range = window.Practice && Practice.range();
  const box = $('tpVoiceBody');
  $('tpMelLow').value = tp.melLow;
  $('tpMelHigh').value = tp.melHigh;
  $('tpMelody').hidden = !range;
  if (!range) {
    box.innerHTML = 'Save your vocal range once and this suggests the keys that suit you. <a href="train.html?mode=range">Find your vocal range</a>';
    return;
  }
  const low = +tp.melLow, high = +tp.melHigh;
  const yours = `Your range: <b>${midiName(range.low)}–${midiName(range.high)}</b>.`;
  if (!m.from) { box.innerHTML = `${yours} Enter the song’s chords first.`; return; }
  if (!tp.melLow || !tp.melHigh || high <= low) {
    box.innerHTML = `${yours} Pick the lowest and highest note of the melody as sung in the song’s key.`;
    return;
  }
  const fitsList = voiceFits(m.from, low, high, range);
  const ok = fitsList.filter((f) => f.margin >= 0);
  const show = (ok.length ? ok : fitsList).slice(0, 3);
  const best = show[0];
  const span = high - low, room = range.high - range.low;
  const line = ok.length
    ? `In ${best.key.title} the melody runs ${midiName(low + best.d)}–${midiName(high + best.d)}, inside your range with ${best.margin} half step${best.margin === 1 ? '' : 's'} to spare.`
    : span > room
      ? `The melody spans ${span} half steps, more than your ${room}; ${best.key.title} comes closest (${-best.margin} over at one end).`
      : `No key fits exactly; ${best.key.title} comes closest (${-best.margin} half step${best.margin === -1 ? '' : 's'} out).`;
  box.innerHTML = `${yours} ${line}<div class="tpSuggest">${show.map((f) => `<button class="playBtn" data-key="${f.key.name}">${f.key.title}</button>`).join('')}</div>`;
  box.querySelectorAll('[data-key]').forEach((b) => b.addEventListener('click', () => { tp.to = b.dataset.key; tpSave(); renderTranspose(); }));
}

// For programmatic checks (tests); not used by the page itself.
window.CircleTranspose = { parseChords, detectKey, scoreKey, chordName, numeral, spellIn, shiftWords, voiceFits, KEYS, keyAt };

// ----- Prefs and start-up ------------------------------------------------------
const PREFS_KEY = 'circle.prefs.v1';
function savePrefs() {
  localStorage.setItem(PREFS_KEY, JSON.stringify({ mode: state.mode, sel: state.sel, showSigs: state.showSigs, hideLabels: state.hideLabels, drill: state.drill }));
}

function init() {
  Piano.init({ indicator: true });
  try { Object.assign(state, JSON.parse(localStorage.getItem(PREFS_KEY)) || {}); } catch (_) {}
  if (!/^[oi](\d|1[01])$/.test(state.sel)) state.sel = 'o0';
  if (!DRILLS.some((d) => d.id === state.drill)) state.drill = 'mixed';
  if (!STATUS[state.mode]) state.mode = 'explore';
  // Deep links (from the Today plan) win over the last visit's choices.
  const url = new URLSearchParams(location.search);
  if (STATUS[url.get('mode')]) state.mode = url.get('mode');
  if (DRILLS.some((d) => d.id === url.get('drill'))) { state.drill = url.get('drill'); if (!url.get('mode')) state.mode = 'practice'; }

  buildWheel();
  buildTricks();
  initTranspose(url);

  const chips = $('drillChips');
  DRILLS.forEach((d) => {
    const b = document.createElement('button');
    b.setAttribute('role', 'tab');
    b.dataset.drill = d.id;
    b.textContent = d.name;
    b.onclick = () => { state.drill = d.id; savePrefs(); startDrill(); };
    chips.appendChild(b);
  });

  document.querySelectorAll('#modeTabs button').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));
  $('showSigs').checked = state.showSigs;
  $('showSigs').addEventListener('change', (e) => { state.showSigs = e.target.checked; $('wheel').classList.toggle('noSigs', !state.showSigs); savePrefs(); });
  $('hideLabels').checked = state.hideLabels;
  $('hideLabels').addEventListener('change', (e) => {
    state.hideLabels = e.target.checked;
    $('wheel').classList.toggle('blank', state.hideLabels);
    savePrefs();
  });
  $('qNext').addEventListener('click', () => {
    if (state.drill === 'build') startBuildIntro();
    else nextQuestion();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && state.mode === 'practice' && q && q.done && state.drill !== 'build' && document.activeElement === document.body) nextQuestion();
    if (e.key === 'Escape') { stopSound(); stopAnim(); }
  });
  // Two clicks to reset, so a stray click doesn't wipe weeks of practice.
  let resetArmed = null;
  $('resetProgress').addEventListener('click', (e) => {
    const btn = e.currentTarget;
    if (!resetArmed) {
      btn.textContent = 'Click again to erase all progress';
      resetArmed = setTimeout(() => { resetArmed = null; btn.textContent = 'Reset all progress'; }, 4000);
      return;
    }
    clearTimeout(resetArmed);
    resetArmed = null;
    btn.textContent = 'Reset all progress';
    stats = { items: {}, skills: {}, build: {} };
    saveStats();
    renderProgress();
  });

  setMode(state.mode);
}

init();
