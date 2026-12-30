// ---------------------------------------------------------------------------
// Music Theory
//
// A reading page with playable examples. Everything is worked out from the
// key chosen at the top (root + major/minor), with notes spelled properly for
// that key (F major has B♭, not A♯) by counting letter names, the same way an
// interval's number is counted. Sound is a soft synth tone through Web Audio;
// whatever is playing lights up on the keyboard docked at the bottom.
// ---------------------------------------------------------------------------

const $ = (id) => document.getElementById(id);

// ----- Note spelling ---------------------------------------------------------
const LETTERS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
const NATURAL_PC = [0, 2, 4, 5, 7, 9, 11];
const ACCIDENTAL = { '-2': '𝄫', '-1': '♭', 0: '', 1: '♯', 2: '𝄪' };
const mod = (n, m) => ((n % m) + m) % m;

// The name of pitch class pc written with the given letter (index into LETTERS).
function spell(letter, pc) {
  letter = mod(letter, 7);
  let d = mod(pc - NATURAL_PC[letter], 12);
  if (d > 6) d -= 12;
  return LETTERS[letter] + ACCIDENTAL[d];
}

// How each root is usually written in a major or a minor key.
const ROOT_NAMES = {
  major: ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'],
  minor: ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'B♭', 'B'],
};
const SCALE_SEMIS = { major: [0, 2, 4, 5, 7, 9, 11], minor: [0, 2, 3, 5, 7, 8, 10] };
const MAJOR_SEMIS = SCALE_SEMIS.major;
const DEGREE_NAMES = ['Tonic', 'Supertonic', 'Mediant', 'Subdominant', 'Dominant', 'Submediant', 'Leading tone'];
const SOLFEGE = { major: ['Do', 'Re', 'Mi', 'Fa', 'Sol', 'La', 'Ti'], minor: ['Do', 'Re', 'Me', 'Fa', 'Sol', 'Le', 'Te'] };

// Keyboard range, and where examples sit in it (roots G3 to F♯4).
const KB_LOW = 48;  // C3
const KB_HIGH = 84; // C6
const rootMidiFor = (pc) => (pc >= 7 ? 48 + pc : 60 + pc);

// ----- Intervals ---------------------------------------------------------
// steps = letter names moved, which fixes the spelling (a 3rd is always 2 letters up).
const INTERVALS = [
  { semi: 0, name: 'Unison', short: 'P1', steps: 0, q: 'perfect', song: 'The same note twice' },
  { semi: 1, name: 'Minor 2nd', short: 'm2', steps: 1, q: 'minor', song: 'Jaws theme' },
  { semi: 2, name: 'Major 2nd', short: 'M2', steps: 1, q: 'major', song: 'Happy Birthday' },
  { semi: 3, name: 'Minor 3rd', short: 'm3', steps: 2, q: 'minor', song: 'Greensleeves' },
  { semi: 4, name: 'Major 3rd', short: 'M3', steps: 2, q: 'major', song: 'When the Saints Go Marching In' },
  { semi: 5, name: 'Perfect 4th', short: 'P4', steps: 3, q: 'perfect', song: 'Here Comes the Bride' },
  { semi: 6, name: 'Tritone', short: 'TT', steps: 3, q: 'tritone', song: 'The Simpsons theme' },
  { semi: 7, name: 'Perfect 5th', short: 'P5', steps: 4, q: 'perfect', song: 'Twinkle Twinkle Little Star' },
  { semi: 8, name: 'Minor 6th', short: 'm6', steps: 5, q: 'minor', song: 'The Entertainer' },
  { semi: 9, name: 'Major 6th', short: 'M6', steps: 5, q: 'major', song: 'My Bonnie Lies over the Ocean' },
  { semi: 10, name: 'Minor 7th', short: 'm7', steps: 6, q: 'minor', song: 'Somewhere (West Side Story)' },
  { semi: 11, name: 'Major 7th', short: 'M7', steps: 6, q: 'major', song: 'Take On Me (chorus)' },
  { semi: 12, name: 'Octave', short: 'P8', steps: 7, q: 'perfect', song: 'Somewhere over the Rainbow' },
];

// The interval between any two keys, e.g. "Perfect 5th" or "Major 3rd + 1 octave".
function intervalBetween(a, b) {
  const d = Math.abs(b - a);
  if (d === 0) return { name: 'Unison', iv: INTERVALS[0], d };
  const oct = Math.floor(d / 12), base = d % 12;
  if (base === 0) return { name: oct === 1 ? 'Octave' : `${oct} octaves`, iv: INTERVALS[12], d };
  const iv = INTERVALS[base];
  return { name: oct ? `${iv.name} + ${oct} octave${oct > 1 ? 's' : ''}` : iv.name, iv, d };
}

// ----- Chords ------------------------------------------------------------
const CHORD_TYPES = [
  { name: 'Major', sym: '', ivs: [0, 4, 7], steps: [0, 2, 4], formula: '1 3 5', built: 'Major 3rd, then minor 3rd', feel: 'Bright, settled', q: 'major' },
  { name: 'Minor', sym: 'm', ivs: [0, 3, 7], steps: [0, 2, 4], formula: '1 ♭3 5', built: 'Minor 3rd, then major 3rd', feel: 'Darker, sadder', q: 'minor' },
  { name: 'Diminished', sym: 'dim', ivs: [0, 3, 6], steps: [0, 2, 4], formula: '1 ♭3 ♭5', built: 'Two minor 3rds', feel: 'Tense, unstable', q: 'dim' },
  { name: 'Augmented', sym: 'aug', ivs: [0, 4, 8], steps: [0, 2, 4], formula: '1 3 ♯5', built: 'Two major 3rds', feel: 'Dreamy, unresolved', q: 'aug' },
  { name: 'Suspended 2nd', sym: 'sus2', ivs: [0, 2, 7], steps: [0, 1, 4], formula: '1 2 5', built: 'The 3rd replaced by the 2nd', feel: 'Open, neither happy nor sad', q: 'perfect' },
  { name: 'Suspended 4th', sym: 'sus4', ivs: [0, 5, 7], steps: [0, 3, 4], formula: '1 4 5', built: 'The 3rd replaced by the 4th', feel: 'Hanging, wants to settle', q: 'perfect' },
  { name: 'Major 7th', sym: 'maj7', ivs: [0, 4, 7, 11], steps: [0, 2, 4, 6], formula: '1 3 5 7', built: 'Major chord + major 7th', feel: 'Soft, jazzy', q: 'major' },
  { name: 'Dominant 7th', sym: '7', ivs: [0, 4, 7, 10], steps: [0, 2, 4, 6], formula: '1 3 5 ♭7', built: 'Major chord + minor 7th', feel: 'Bluesy, pulls home', q: 'major' },
  { name: 'Minor 7th', sym: 'm7', ivs: [0, 3, 7, 10], steps: [0, 2, 4, 6], formula: '1 ♭3 5 ♭7', built: 'Minor chord + minor 7th', feel: 'Mellow, smooth', q: 'minor' },
];
const TRIAD_BY_IVS = { '0,4,7': CHORD_TYPES[0], '0,3,7': CHORD_TYPES[1], '0,3,6': CHORD_TYPES[2], '0,4,8': CHORD_TYPES[3] };
const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII'];

const PROGRESSIONS = {
  major: [
    { degs: [0, 3, 4, 0], note: 'The backbone of folk, blues and early rock and roll.' },
    { degs: [0, 4, 5, 3], note: 'The “four chord” pop progression, behind a huge number of hits.' },
    { degs: [0, 5, 3, 4], note: 'The 1950s doo-wop progression.' },
    { degs: [1, 4, 0], note: 'The most common move in jazz: away, pull, home.' },
  ],
  minor: [
    { degs: [0, 3, 4, 0], note: 'The minor-key backbone. Classical music often makes the v major (V) for a stronger pull home.' },
    { degs: [0, 5, 2, 6], note: 'Big and cinematic; common in modern pop and rock.' },
    { degs: [0, 6, 5, 6], note: 'A rocking minor loop, as in “All Along the Watchtower”.' },
  ],
};

// ----- The current key ---------------------------------------------------
const state = { pc: 0, mode: 'major', style: 'block' };
let K = null; // derived key info, rebuilt on change

function buildKey() {
  const name = ROOT_NAMES[state.mode][state.pc];
  const letter = LETTERS.indexOf(name[0]);
  const midi = rootMidiFor(state.pc);
  const semis = SCALE_SEMIS[state.mode];
  const scale = semis.map((s, i) => ({
    i, semi: s, pc: mod(state.pc + s, 12), letter: letter + i,
    name: spell(letter + i, state.pc + s), midi: midi + s,
  }));
  // Triads on each degree, from scale notes only.
  const triads = scale.map((n, i) => {
    const idx = [i, i + 2, i + 4];
    const midis = idx.map((j) => scale[j % 7].midi + (j >= 7 ? 12 : 0));
    const ivs = midis.map((m) => m - midis[0]);
    const type = TRIAD_BY_IVS[ivs.join(',')];
    let num = ROMAN[i];
    if (type.q === 'minor' || type.q === 'dim') num = num.toLowerCase();
    if (type.q === 'dim') num += '°';
    if (type.q === 'aug') num += '+';
    return {
      i, num, type, midis,
      name: n.name + type.sym,
      notes: idx.map((j) => scale[j % 7].name),
    };
  });
  K = { name, letter, midi, scale, triads, mode: state.mode, title: `${name} ${state.mode}` };
}

// Spelled name for any key on the keyboard: the key's own spelling if the
// note is in the scale, else its letter for a white key, else both names
// for a black key (C♯/D♭).
function noteLabel(midi, withOctave = true) {
  const pc = mod(midi, 12);
  const oct = Math.floor(midi / 12) - 1;
  const inScale = K.scale.find((n) => n.pc === pc);
  let name;
  if (inScale) name = inScale.name;
  else if (NATURAL_PC.includes(pc)) name = LETTERS[NATURAL_PC.indexOf(pc)];
  else {
    const sharp = spell(NATURAL_PC.findIndex((p) => p === mod(pc - 1, 12)), pc);
    const flat = spell(NATURAL_PC.findIndex((p) => p === mod(pc + 1, 12)), pc);
    name = `${sharp}/${flat}`;
  }
  // Octave numbers follow the letter: B♯3 is the same key as C4, C♭4 as B3.
  if (!withOctave) return name;
  if (name.startsWith('B♯') || name.startsWith('B𝄪')) return name + (oct - 1);
  if (name.startsWith('C♭') || name.startsWith('C𝄫')) return name + (oct + 1);
  return name + oct;
}

// ----- Sound -------------------------------------------------------------
let ac = null, master = null;
let voices = [];   // live oscillators, for Stop
let timers = [];   // scheduled highlight changes
const litCount = new Map(); // element -> how many sounds are lighting it

function audio() {
  if (!ac) {
    ac = new (window.AudioContext || window.webkitAudioContext)();
    master = ac.createGain();
    master.gain.value = 0.7;
    const comp = ac.createDynamicsCompressor();
    master.connect(comp).connect(ac.destination);
  }
  if (ac.state === 'suspended') ac.resume();
  return ac;
}

const midiToHz = (m) => 440 * Math.pow(2, (m - 69) / 12);

// A soft keyboard-ish tone: triangle + quiet sine an octave up, gentle decay.
function tone(midi, when, dur, vol) {
  const g = ac.createGain();
  const lp = ac.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = 2600;
  g.gain.setValueAtTime(0, when);
  g.gain.linearRampToValueAtTime(vol, when + 0.015);
  g.gain.exponentialRampToValueAtTime(vol * 0.55, when + 0.35);
  g.gain.setValueAtTime(vol * 0.55, when + Math.max(0.36, dur - 0.12));
  g.gain.linearRampToValueAtTime(0, when + dur);
  g.connect(lp).connect(master);
  [['triangle', 1, 1], ['sine', 2, 0.18]].forEach(([type, mult, amp]) => {
    const o = ac.createOscillator();
    const og = ac.createGain();
    o.type = type;
    o.frequency.value = midiToHz(midi) * mult;
    og.gain.value = amp;
    o.connect(og).connect(g);
    o.start(when);
    o.stop(when + dur + 0.05);
    voices.push(o);
    o.onended = () => { voices = voices.filter((v) => v !== o); };
  });
}

function light(el, on) {
  if (!el) return;
  const n = (litCount.get(el) || 0) + (on ? 1 : -1);
  if (n <= 0) { litCount.delete(el); el.classList.remove('lit'); }
  else { litCount.set(el, n); el.classList.add('lit'); }
}

function stopAll() {
  voices.forEach((o) => { try { o.stop(); } catch (_) {} });
  voices = [];
  timers.forEach(clearTimeout);
  timers = [];
  litCount.forEach((_, el) => el.classList.remove('lit'));
  litCount.clear();
}

// Play a list of events: { midis, at, dur, els?, readout? } with times in seconds.
// Keyboard keys for the notes, plus any els given, light while each one sounds.
function play(events) {
  audio();
  stopAll();
  const t0 = ac.currentTime + 0.06;
  const later = (t, fn) => timers.push(setTimeout(fn, Math.max(0, (t0 + t - ac.currentTime) * 1000)));
  for (const ev of events) {
    const vol = 0.26 / Math.sqrt(ev.midis.length);
    ev.midis.forEach((m) => tone(m, t0 + ev.at, ev.dur, vol));
    const els = [...ev.midis.map((m) => keyEls.get(m)), ...(ev.els || [])];
    later(ev.at, () => {
      els.forEach((el) => light(el, true));
      if (ev.readout) setReadout(ev.readout);
    });
    later(ev.at + ev.dur - 0.03, () => els.forEach((el) => light(el, false)));
  }
}

// One chord as events, respecting the "Chords" setting.
function chordEvents(midis, at, dur, els, readout) {
  if (state.style === 'block') return [{ midis, at, dur, els, readout }];
  const gap = 0.16;
  return midis.map((m, i) => ({
    midis: [m], at: at + i * gap, dur: dur - i * gap,
    els: i === 0 ? els : [], readout: i === 0 ? readout : null,
  }));
}

// Two notes one after the other, then together.
function intervalEvents(a, b, els, readout) {
  return [
    { midis: [a], at: 0, dur: 0.7, els, readout },
    { midis: [b], at: 0.75, dur: 0.7, els },
    { midis: [a, b], at: 1.55, dur: 1.2, els },
  ];
}

const notesText = (midis) => midis.map((m) => noteLabel(m)).join(' ');

// ----- Dock keyboard -----------------------------------------------------
const keyEls = new Map();
let picks = []; // last keys clicked, for the interval readout

function setReadout(html) { $('dockReadout').innerHTML = html; }

function buildKeyboard() {
  const kb = $('keyboard');
  let white = 0;
  for (let m = KB_LOW; m <= KB_HIGH; m++) {
    const isBlack = [1, 3, 6, 8, 10].includes(mod(m, 12));
    const el = document.createElement('button');
    el.className = isBlack ? 'bk' : 'wk';
    el.dataset.midi = m;
    el.innerHTML = '<span class="kDot"></span>' + (mod(m, 12) === 0 ? `<span>C${Math.floor(m / 12) - 1}</span>` : '');
    if (isBlack) el.style.left = `calc(var(--white) * ${white} - var(--white) * 0.3)`;
    else white++;
    el.addEventListener('pointerdown', (e) => { e.preventDefault(); pressKey(m); });
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pressKey(m); } });
    kb.appendChild(el);
    keyEls.set(m, el);
  }
}

function pressKey(m) {
  picks = [...picks, m].slice(-2);
  let text;
  if (picks.length < 2) text = `<b>${noteLabel(m)}</b>. Click another key to see the interval.`;
  else {
    const [a, b] = picks;
    const iv = intervalBetween(a, b);
    const [lo, hi] = a <= b ? [a, b] : [b, a];
    text = `<b>${noteLabel(lo)}</b> to <b>${noteLabel(hi)}</b>: <span class="q q-${iv.iv.q}">${iv.name}</span>, ${iv.d} half step${iv.d === 1 ? '' : 's'}`;
  }
  play([{ midis: [m], at: 0, dur: 0.9, readout: text }]);
}

function markKeyboard() {
  keyEls.forEach((el, m) => {
    const pc = mod(m, 12);
    el.classList.toggle('inScale', K.scale.some((n) => n.pc === pc));
    el.classList.toggle('tonic', pc === state.pc);
    el.setAttribute('aria-label', noteLabel(m));
  });
}

// ----- Rendering sections -------------------------------------------------
function el(tag, cls, html) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html != null) e.innerHTML = html;
  return e;
}

// Make a row/element act like a button (click, Enter, Space).
function clickable(node, fn) {
  node.addEventListener('click', fn);
  if (!['BUTTON', 'A'].includes(node.tagName)) {
    node.tabIndex = 0;
    node.setAttribute('role', 'button');
    node.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fn(); } });
  }
}

function renderNotes() {
  const row = $('chromaticRow');
  row.innerHTML = '';
  for (let s = 0; s < 12; s++) {
    const m = K.midi + s;
    const pc = mod(m, 12);
    const black = [1, 3, 6, 8, 10].includes(pc);
    const chip = el('button', 'noteChip' + (black ? ' black' : ''),
      `${noteLabel(m, false)}<small>+${s}</small>`);
    chip.title = `${s} half step${s === 1 ? '' : 's'} above ${K.name}`;
    clickable(chip, () => play([{ midis: [m], at: 0, dur: 0.8, els: [chip], readout: `<b>${noteLabel(m)}</b>` }]));
    row.appendChild(chip);
  }
}

function renderScale() {
  const pattern = K.mode === 'major' ? 'whole, whole, half, whole, whole, whole, half' : 'whole, half, whole, whole, half, whole, whole';
  $('scaleIntro').innerHTML = K.mode === 'major'
    ? `A <b>major scale</b> picks 7 of the 12 notes using one fixed pattern of steps: <b>${pattern}</b>. Start that pattern on any note and you get that note's major scale. ${K.name} major is shown below.`
    : `A <b>natural minor scale</b> uses a different pattern of steps: <b>${pattern}</b>. Compared with major, its 3rd, 6th and 7th notes are a half step lower, which is what makes it sound darker. ${K.name} minor is shown below.`;

  // Step pattern: notes with gaps sized by the step.
  const sp = $('stepPattern');
  sp.innerHTML = '';
  const notes = [...K.scale, { ...K.scale[0], midi: K.midi + 12, i: 7 }];
  notes.forEach((n, i) => {
    if (i > 0) {
      const step = n.midi - notes[i - 1].midi;
      sp.appendChild(el('span', 'spGap ' + (step === 1 ? 'h' : step === 2 ? 'w' : 'ah'), step === 1 ? 'half' : step === 2 ? 'whole' : '1½'));
    }
    const c = el('button', 'spNote' + (i === 0 || i === 7 ? ' tonic' : ''), n.name);
    c.title = `Degree ${i === 7 ? 1 : i + 1}: ${noteLabel(n.midi)}`;
    clickable(c, () => play([{ midis: [n.midi], at: 0, dur: 0.8, els: [c], readout: `<b>${noteLabel(n.midi)}</b>, degree ${i === 7 ? 1 : i + 1} of ${K.title}` }]));
    sp.appendChild(c);
  });
  K.stepEls = [...sp.querySelectorAll('.spNote')];

  const tb = $('degreeTable').querySelector('tbody');
  tb.innerHTML = '';
  K.scale.forEach((n, i) => {
    const iv = INTERVALS[n.semi];
    const flat = n.semi < MAJOR_SEMIS[i] ? '♭' : '';
    let dname = DEGREE_NAMES[i];
    if (i === 6 && n.semi === 10) dname = 'Subtonic';
    const tr = el('tr', null,
      `<td class="big">${flat}${i + 1}</td><td class="big">${n.name}</td><td>${SOLFEGE[K.mode][i]}</td>` +
      `<td class="muted">${dname}</td><td><span class="q q-${iv.q}">${iv.name}</span> <span class="muted">(${n.semi} half steps)</span></td>`);
    clickable(tr, () => {
      const read = `<b>${K.name}</b> to <b>${n.name}</b>: <span class="q q-${iv.q}">${iv.name}</span>, ${n.semi} half steps`;
      play(i === 0 ? [{ midis: [n.midi], at: 0, dur: 0.9, els: [tr], readout: read }] : intervalEvents(K.midi, n.midi, [tr], read));
    });
    tb.appendChild(tr);
  });
}

function intervalNote(iv) { return spell(K.letter + iv.steps, state.pc + iv.semi); }

function renderIntervals() {
  const third = K.scale[2], fifth = K.scale[4];
  const ivT = INTERVALS[third.semi], ivF = INTERVALS[fifth.semi];
  const ex = $('intervalExample');
  ex.innerHTML = `In ${K.title}, ${K.name} to <b>${third.name}</b> (note 3) is a <span class="q q-${ivT.q}">${ivT.name.toLowerCase()}</span>, `
    + `and ${K.name} to <b>${fifth.name}</b> (note 5) is a <span class="q q-${ivF.q}">${ivF.name.toLowerCase()}</span>. `
    + `<span class="demoRow"><button class="playBtn" id="exThird">▶ ${K.name}–${third.name}</button><button class="playBtn" id="exFifth">▶ ${K.name}–${fifth.name}</button></span>`;
  $('exThird').onclick = () => play(intervalEvents(K.midi, third.midi, [], `<b>${K.name}</b> to <b>${third.name}</b>: ${ivT.name}`));
  $('exFifth').onclick = () => play(intervalEvents(K.midi, fifth.midi, [], `<b>${K.name}</b> to <b>${fifth.name}</b>: ${ivF.name}`));

  // Ruler: every interval from the root, one tick per half step.
  const ruler = $('ruler');
  ruler.innerHTML = '';
  const scaleSemis = new Set(K.scale.map((n) => n.semi).concat(12));
  INTERVALS.forEach((iv) => {
    const name = intervalNote(iv);
    const cell = el('button', `rCell q-${iv.q}` + (scaleSemis.has(iv.semi) ? ' inScale' : ''),
      `<span class="rSemi">${iv.semi}</span><span class="rNote">${name}</span><span class="rShort q-${iv.q}">${iv.short}</span><span class="rDot"></span>`);
    cell.setAttribute('role', 'listitem');
    cell.title = `${iv.name}: ${K.name} to ${name}, ${iv.semi} half steps`;
    clickable(cell, () => play(iv.semi === 0
      ? [{ midis: [K.midi], at: 0, dur: 1, els: [cell], readout: `<b>${K.name}</b>: unison` }]
      : intervalEvents(K.midi, K.midi + iv.semi, [cell], `<b>${K.name}</b> to <b>${name}</b>: <span class="q q-${iv.q}">${iv.name}</span>, ${iv.semi} half steps`)));
    ruler.appendChild(cell);
  });
  const legend = $('rulerLegend');
  legend.querySelector('.scaleKey')?.remove();
  legend.appendChild(el('span', 'scaleKey', `<i class="dotKey"></i>In the ${K.title} scale`));

  const tb = $('intervalTable').querySelector('tbody');
  tb.innerHTML = '';
  INTERVALS.slice(1).forEach((iv) => {
    const name = intervalNote(iv);
    const alt = iv.semi === 6 ? ` <span class="muted">or ${spell(K.letter + 4, state.pc + 6)}</span>` : '';
    const tr = el('tr', null,
      `<td class="num">${iv.semi}</td><td><span class="q q-${iv.q}">${iv.name}</span></td><td class="muted">${iv.short}</td>` +
      `<td class="big">${K.name}–${name}${alt}</td><td class="muted">${iv.song}</td>`);
    clickable(tr, () => play(intervalEvents(K.midi, K.midi + iv.semi, [tr], `<b>${K.name}</b> to <b>${name}</b>: <span class="q q-${iv.q}">${iv.name}</span>, ${iv.semi} half steps`)));
    tb.appendChild(tr);
  });
}

// Chord on the key's root, spelled by letter steps.
function chordOnRoot(type) {
  return {
    notes: type.ivs.map((s, i) => spell(K.letter + type.steps[i], state.pc + s)),
    midis: type.ivs.map((s) => K.midi + s),
  };
}

function renderChords() {
  // Stacked thirds for the four triads.
  const sd = $('stackDemo');
  sd.innerHTML = '';
  CHORD_TYPES.slice(0, 4).forEach((type) => {
    const c = chordOnRoot(type);
    const gaps = [type.ivs[1] - type.ivs[0], type.ivs[2] - type.ivs[1]];
    const g = (s) => `<span class="sGap q-${s === 4 ? 'major' : 'minor'}">↑ ${s === 4 ? 'major' : 'minor'} 3rd</span>`;
    const box = el('button', 'stack',
      `<div class="sName">${K.name}${type.sym} <span class="q q-${type.q}">${type.name.toLowerCase()}</span></div>` +
      `<div class="sCol"><span class="sNote">${c.notes[0]}</span>${g(gaps[0])}<span class="sNote">${c.notes[1]}</span>${g(gaps[1])}<span class="sNote">${c.notes[2]}</span></div>`);
    clickable(box, () => play(chordEvents(c.midis, 0, 1.6, [box], `<b>${K.name}${type.sym}</b> (${type.name.toLowerCase()}): ${notesText(c.midis)}`)));
    sd.appendChild(box);
  });

  const tb = $('chordTable').querySelector('tbody');
  tb.innerHTML = '';
  CHORD_TYPES.forEach((type) => {
    const c = chordOnRoot(type);
    const tr = el('tr', null,
      `<td><span class="q q-${type.q}">${type.name}</span></td><td class="big">${K.name}${type.sym}</td>` +
      `<td>${type.formula}</td><td class="muted">${type.built}</td><td class="big">${c.notes.join(' ')}</td><td class="muted">${type.feel}</td>`);
    clickable(tr, () => play(chordEvents(c.midis, 0, 1.6, [tr], `<b>${K.name}${type.sym}</b> (${type.name.toLowerCase()}): ${notesText(c.midis)}`)));
    tb.appendChild(tr);
  });
}

const ROLE = { 0: 'home', 3: 'away', 4: 'pull home' };

function renderInKey() {
  const qualWord = { major: 'major', minor: 'minor', dim: 'diminished', aug: 'augmented' };
  $('inkeyPattern').innerHTML = `In every ${K.mode} key the pattern of chord types is the same: <b>${K.triads.map((t) => qualWord[t.type.q]).join(', ')}</b>. Here it is in ${K.title}:`;
  const tiles = $('chordTiles');
  tiles.innerHTML = '';
  K.tileEls = K.triads.map((t) => {
    const tile = el('button', `tile q-${t.type.q}`,
      `<div class="tNum">${t.num}</div><div class="tName">${t.name}</div><div class="tNotes">${t.notes.join(' ')}</div><div class="tRole">${ROLE[t.i] || ''}</div>`);
    tile.title = `${t.num}: ${t.name} ${t.type.name.toLowerCase()}`;
    clickable(tile, () => play(chordEvents(t.midis, 0, 1.6, [tile], `<b>${t.num}</b> in ${K.title}: <b>${t.name}</b> = ${notesText(t.midis)}`)));
    tiles.appendChild(tile);
    return tile;
  });
}

function progressionEvents(degs, chipEls) {
  const beat = 1.1;
  return degs.flatMap((d, i) => {
    const t = K.triads[d];
    return chordEvents(t.midis, i * beat, beat - 0.05, [chipEls[i]], `<b>${t.num}</b>: <b>${t.name}</b> = ${notesText(t.midis)}`);
  });
}

function renderProgressions() {
  const list = $('progList');
  list.innerHTML = '';
  PROGRESSIONS[K.mode].forEach((p) => {
    const row = el('div', 'prog');
    const btn = el('button', 'playBtn', '▶ Play');
    const chords = el('div', 'pChords');
    const chips = p.degs.map((d) => {
      const t = K.triads[d];
      const chip = el('span', 'pChord', `<span class="pNum">${t.num}</span><span class="pName">${t.name}</span>`);
      chords.appendChild(chip);
      return chip;
    });
    btn.setAttribute('aria-label', `Play ${p.degs.map((d) => K.triads[d].num).join(' ')}`);
    btn.addEventListener('click', () => play(progressionEvents(p.degs, chips)));
    row.append(btn, chords, el('p', 'pNote', p.note));
    list.appendChild(row);
  });
}

function renderAll() {
  buildKey();
  document.querySelectorAll('.kRoot').forEach((n) => (n.textContent = K.name));
  markKeyboard();
  renderNotes();
  renderScale();
  renderIntervals();
  renderChords();
  renderInKey();
  renderProgressions();
}

// ----- Practice ------------------------------------------------------------
const quiz = { type: 'ear', q: null, right: 0, total: 0, allIntervals: false };
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const shuffle = (arr) => arr.map((v) => [Math.random(), v]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
const EAR_BASIC = [3, 4, 5, 7, 12];

// A random key's spelling info, for questions that don't use the page's key.
function randomKey(mode = 'major') {
  const pc = Math.floor(Math.random() * 12);
  const name = ROOT_NAMES[mode][pc];
  const letter = LETTERS.indexOf(name[0]);
  const scale = SCALE_SEMIS[mode].map((s, i) => spell(letter + i, pc + s));
  const triads = scale.map((n, i) => {
    const semis = [i, i + 2, i + 4].map((j) => SCALE_SEMIS[mode][j % 7] + (j >= 7 ? 12 : 0));
    const ivs = semis.map((s) => s - semis[0]);
    const type = TRIAD_BY_IVS[ivs.join(',')];
    let num = ROMAN[i];
    if (type.q === 'minor' || type.q === 'dim') num = num.toLowerCase();
    if (type.q === 'dim') num += '°';
    return { num, name: n + type.sym, notes: [i, i + 2, i + 4].map((j) => scale[j % 7]) };
  });
  return { pc, name, letter, scale, triads, mode };
}

function optionsFrom(correct, pool, n = 4) {
  const others = shuffle([...new Set(pool.filter((p) => p !== correct))]).slice(0, n - 1);
  return shuffle([correct, ...others]);
}

function newQuestion() {
  const t = quiz.type;
  let q;
  if (t === 'ear') {
    const set = quiz.allIntervals ? INTERVALS.slice(1).map((i) => i.semi) : EAR_BASIC;
    const semi = pick(set);
    const root = 55 + Math.floor(Math.random() * 12);
    q = {
      text: 'Which interval is this?',
      answer: INTERVALS[semi].name,
      options: set.map((s) => INTERVALS[s].name),
      replay: () => play(intervalEvents(root, root + semi, [], 'Listen…')),
      explain: () => `It was <b>${noteLabel(root)}</b> to <b>${noteLabel(root + semi)}</b>, ${semi} half steps. Think “${INTERVALS[semi].song}”.`,
    };
    q.replay();
  } else if (t === 'name') {
    // Re-roll anything that needs a double sharp/flat (D♭ to E𝄫): correct, but no help to a beginner.
    let iv, pc, rootName, letter, top;
    do {
      iv = pick(INTERVALS.slice(1, 12));
      pc = Math.floor(Math.random() * 12);
      rootName = ROOT_NAMES.major[pc];
      letter = LETTERS.indexOf(rootName[0]);
      top = spell(letter + iv.steps, pc + iv.semi);
    } while (/[𝄪𝄫]/.test(top));
    const m = rootMidiFor(pc);
    q = {
      text: `What interval is <b>${rootName}</b> up to <b>${top}</b>?`,
      answer: iv.name,
      options: optionsFrom(iv.name, INTERVALS.slice(1, 12).map((i) => i.name)),
    };
    const letters = Array.from({ length: iv.steps + 1 }, (_, i) => LETTERS[mod(letter + i, 7)]).join(' ');
    q.explain = () => `Count the letters: ${letters} gives the number. Count the half steps: ${iv.semi} makes it <span class="q q-${iv.q}">${iv.name.toLowerCase()}</span>.`;
    q.after = () => play(intervalEvents(m, m + iv.semi, [], `<b>${rootName}</b> to <b>${top}</b>: ${iv.name}`));
  } else if (t === 'degree') {
    const k = randomKey(pick(['major', 'major', 'minor']));
    const i = 1 + Math.floor(Math.random() * 6);
    const ordinal = ['1st', '2nd', '3rd', '4th', '5th', '6th', '7th'][i];
    const answer = k.scale[i];
    // Wrong answers: other notes of the scale, and the right letter a half step off (E vs E♭).
    const tpc = k.pc + SCALE_SEMIS[k.mode][i];
    const pool = [...k.scale, spell(k.letter + i, tpc - 1), spell(k.letter + i, tpc + 1)]
      .filter((n) => n === answer || !/[𝄪𝄫]/.test(n));
    q = {
      text: `What is the <b>${ordinal}</b> note of <b>${k.name} ${k.mode}</b>?`,
      answer,
      options: optionsFrom(answer, pool),
      explain: () => `${k.name} ${k.mode}: ${k.scale.map((n, j) => (j === i ? `<b>${n}</b>` : n)).join(' ')}`,
    };
    const m = rootMidiFor(k.pc);
    q.after = () => play(intervalEvents(m, m + SCALE_SEMIS[k.mode][i], [], `<b>${k.name}</b> to <b>${answer}</b>`));
  } else {
    const k = randomKey(pick(['major', 'major', 'minor']));
    const i = pick(k.mode === 'major' ? [1, 3, 4, 5, 6] : [2, 3, 4, 5, 6]);
    const tr = k.triads[i];
    q = {
      text: `What is the <b>${tr.num}</b> chord in <b>${k.name} ${k.mode}</b>?`,
      answer: tr.name,
      options: optionsFrom(tr.name, k.triads.map((x) => x.name)),
      explain: () => `${tr.num} is built on degree ${i + 1}, ${k.scale[i]}: <b>${tr.name}</b> = ${tr.notes.join(' ')}. Chords in ${k.name} ${k.mode}: ${k.triads.map((x) => `${x.num} ${x.name}`).join(', ')}.`,
    };
    const m = rootMidiFor(k.pc);
    const semis = [i, i + 2, i + 4].map((j) => SCALE_SEMIS[k.mode][j % 7] + (j >= 7 ? 12 : 0));
    q.after = () => play(chordEvents(semis.map((s) => m + s), 0, 1.6, [], `<b>${tr.name}</b>`));
  }
  quiz.q = q;
  renderQuestion();
}

function renderQuestion() {
  const q = quiz.q;
  $('quizQuestion').innerHTML = q.text;
  const tools = $('quizTools');
  tools.innerHTML = '';
  if (quiz.type === 'ear') {
    const again = el('button', 'playBtn', '▶ Play again');
    again.onclick = q.replay;
    const lbl = el('label', null, `<input type="checkbox" ${quiz.allIntervals ? 'checked' : ''}> All intervals (otherwise m3, M3, P4, P5, octave)`);
    lbl.querySelector('input').onchange = (e) => { quiz.allIntervals = e.target.checked; newQuestion(); };
    tools.append(again, lbl);
  }
  const opts = $('quizOptions');
  opts.innerHTML = '';
  q.options.forEach((o) => {
    const b = el('button', 'opt', o);
    b.onclick = () => answer(b, o);
    opts.appendChild(b);
  });
  $('quizFeedback').innerHTML = '';
  $('quizNext').textContent = 'Skip';
  renderScore();
}

function answer(btn, choice) {
  const q = quiz.q;
  if (q.done) return;
  q.done = true;
  const ok = choice === q.answer;
  quiz.total++;
  if (ok) quiz.right++;
  document.querySelectorAll('#quizOptions .opt').forEach((b) => {
    b.disabled = true;
    if (b.textContent === q.answer) b.classList.add('right');
  });
  if (!ok) btn.classList.add('wrong');
  $('quizFeedback').innerHTML = `${ok ? '<span class="ok">Right.</span>' : `<span class="no">Not quite: it's ${q.answer}.</span>`} ${q.explain()}`;
  if (q.after) q.after();
  $('quizNext').textContent = 'Next question';
  renderScore();
  $('quizNext').focus();
}

function renderScore() {
  $('quizScore').textContent = quiz.total ? `${quiz.right} of ${quiz.total} right this visit` : '';
}

function setQuizType(type) {
  quiz.type = type;
  document.querySelectorAll('#quizTypes button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.type === type)));
  stopAll();
  newQuestion();
}

// ----- Prefs, controls, init --------------------------------------------------
const PREFS_KEY = 'theory.prefs.v1';

function savePrefs() { localStorage.setItem(PREFS_KEY, JSON.stringify(state)); }

function fillKeySelect() {
  const sel = $('keySelect');
  const v = sel.value;
  sel.innerHTML = '';
  ROOT_NAMES[state.mode].forEach((n, pc) => {
    const o = document.createElement('option');
    o.value = String(pc);
    o.textContent = n;
    sel.appendChild(o);
  });
  sel.value = v || String(state.pc);
}

// Highlight the section being read in the contents list.
function trackSections() {
  const links = [...document.querySelectorAll('#toc a')];
  const obs = new IntersectionObserver((entries) => {
    entries.forEach((e) => {
      if (e.isIntersecting) links.forEach((a) => a.classList.toggle('current', a.getAttribute('href') === '#' + e.target.id));
    });
  }, { root: $('content'), rootMargin: '-20% 0px -70% 0px' });
  document.querySelectorAll('.lesson').forEach((s) => obs.observe(s));
}

function init() {
  try { Object.assign(state, JSON.parse(localStorage.getItem(PREFS_KEY)) || {}); } catch (_) {}
  if (!(state.pc >= 0 && state.pc < 12)) state.pc = 0;
  if (!SCALE_SEMIS[state.mode]) state.mode = 'major';
  if (!['block', 'broken'].includes(state.style)) state.style = 'block';

  $('modeSelect').value = state.mode;
  $('styleSelect').value = state.style;
  fillKeySelect();
  $('keySelect').value = String(state.pc);

  buildKeyboard();
  renderAll();

  $('keySelect').addEventListener('change', (e) => { state.pc = parseInt(e.target.value, 10); savePrefs(); stopAll(); renderAll(); });
  $('modeSelect').addEventListener('change', (e) => { state.mode = e.target.value; fillKeySelect(); savePrefs(); stopAll(); renderAll(); });
  $('styleSelect').addEventListener('change', (e) => { state.style = e.target.value; savePrefs(); });
  $('stopBtn').addEventListener('click', stopAll);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') stopAll(); });

  $('playHalf').addEventListener('click', () => play(intervalEvents(K.midi, K.midi + 1, [],
    `Half step: <b>${noteLabel(K.midi)}</b> to <b>${noteLabel(K.midi + 1)}</b>`)));
  $('playWhole').addEventListener('click', () => play(intervalEvents(K.midi, K.midi + 2, [],
    `Whole step: <b>${noteLabel(K.midi)}</b> to <b>${noteLabel(K.midi + 2)}</b>`)));
  $('playChromatic').addEventListener('click', () => {
    const chips = [...document.querySelectorAll('#chromaticRow .noteChip')];
    play([...Array(13).keys()].map((s) => ({
      midis: [K.midi + s], at: s * 0.32, dur: 0.3, els: chips[s] ? [chips[s]] : [],
      readout: `<b>${noteLabel(K.midi + s)}</b>, ${s} half step${s === 1 ? '' : 's'} above ${K.name}`,
    })));
  });
  $('playScale').addEventListener('click', () => {
    const up = [...K.scale.map((n) => n.midi), K.midi + 12];
    const seq = [...up, ...up.slice(0, -1).reverse()];
    const rows = [...$('degreeTable').querySelectorAll('tbody tr')];
    play(seq.map((m, i) => {
      const deg = up.indexOf(m);
      return {
        midis: [m], at: i * 0.42, dur: 0.4,
        els: [K.stepEls[deg], rows[deg % 7]].filter(Boolean),
        readout: `<b>${noteLabel(m)}</b>, degree ${(deg % 7) + 1}`,
      };
    }));
  });
  $('playInKey').addEventListener('click', () => play(K.triads.flatMap((t, i) =>
    chordEvents(t.midis, i * 1.0, 0.95, [K.tileEls[i]], `<b>${t.num}</b>: <b>${t.name}</b> = ${notesText(t.midis)}`))));

  document.querySelectorAll('#quizTypes button').forEach((b) => b.addEventListener('click', () => setQuizType(b.dataset.type)));
  $('quizNext').addEventListener('click', () => { stopAll(); newQuestion(); });

  trackSections();
  // The ear quiz plays sound, so don't start it until the user picks it;
  // open on a silent question type.
  quiz.type = 'name';
  document.querySelectorAll('#quizTypes button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.type === 'name')));
  newQuestion();
}

init();
