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
// Notes come from piano.js, which generates a piano when the page opens.
let voices = [];   // playing notes, for Stop
let timers = [];   // scheduled highlight changes
const litCount = new Map(); // element -> how many sounds are lighting it

function tone(midi, when, dur, vol) {
  const v = Piano.play(midi, when, dur, vol);
  if (v) voices.push(v);
}

function light(el, on) {
  if (!el) return;
  const n = (litCount.get(el) || 0) + (on ? 1 : -1);
  if (n <= 0) { litCount.delete(el); el.classList.remove('lit'); }
  else { litCount.set(el, n); el.classList.add('lit'); }
}

function stopAll() {
  voices.forEach((v) => v.stop());
  voices = [];
  timers.forEach(clearTimeout);
  timers = [];
  litCount.forEach((_, el) => el.classList.remove('lit'));
  litCount.clear();
}

// Play a list of events: { midis, at, dur, els?, readout? } with times in seconds.
// Keyboard keys for the notes, plus any els given, light while each one sounds.
function play(events) {
  // Nothing plays (and nothing lights up) until the piano is fully generated.
  if (!Piano.when(() => playNow(events))) {
    const el = $('pianoLoading');
    el.classList.remove('pulse');
    void el.offsetWidth;
    el.classList.add('pulse');
  }
}
function playNow(events) {
  stopAll();
  const t0 = Piano.now + 0.06;
  const later = (t, fn) => timers.push(setTimeout(fn, Math.max(0, (t0 + t - Piano.now) * 1000)));
  for (const ev of events) {
    const vol = 0.42 / Math.sqrt(ev.midis.length);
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
const quiz = { type: 'ear', q: null, right: 0, total: 0, allIntervals: false, answered: 0, stepDone: false };
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const shuffle = (arr) => arr.map((v) => [Math.random(), v]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
const EAR_BASIC = [3, 4, 5, 7, 12];

const QUIZ_NAMES = {
  ear: 'Interval by ear', name: 'Interval from notes', degree: 'Scale degrees',
  chord: 'Chords in a key', chordear: 'Chords by ear', progear: 'Progressions by ear',
};

// Chord types for "Chords by ear": the four triads, then three 7th chords.
const EAR_TRIADS = [0, 1, 2, 3].map((i) => CHORD_TYPES[i]);
const EAR_SEVENTHS = [7, 6, 8].map((i) => CHORD_TYPES[i]); // dominant, major, minor 7th
// One line on what gives each type its sound, shown after answering.
const CHORD_WHY = {
  Major: 'the middle note is 4 half steps above the root (a major 3rd), with a perfect 5th on top',
  Minor: 'the middle note is only 3 half steps above the root (a minor 3rd); the 5th is still perfect',
  Diminished: 'two minor 3rds stacked, so the top note is squeezed to 6 half steps, a tense tritone',
  Augmented: 'two major 3rds stacked, so the top note is pushed up to 8 half steps and never settles',
  'Dominant 7th': 'a major chord with a minor 7th on top (10 half steps), which pulls toward home',
  'Major 7th': 'a major chord with a major 7th on top (11 half steps), a half step under the octave: soft, not tense',
  'Minor 7th': 'a minor chord with a minor 7th on top (10 half steps): dark but relaxed',
};
const INVERSION_NAMES = ['root position', '1st inversion', '2nd inversion', '3rd inversion'];

// Progressions for "Progressions by ear": the page's list plus a few common
// relatives, so there are always enough believable wrong answers.
const EAR_PROGRESSIONS = {
  major: [...PROGRESSIONS.major.map((p) => p.degs), [0, 3, 0, 4], [5, 3, 0, 4], [0, 4, 3, 0]],
  minor: [...PROGRESSIONS.minor.map((p) => p.degs), [0, 5, 6, 0], [0, 3, 6, 2], [0, 6, 5, 4]],
};
const progId = (degs) => degs.join('');

// ----- Practice: spaced repetition -------------------------------------------
// A simple Leitner scheme, as on the Circle page: every question is about one
// item (an interval, a degree, a chord type...). Right moves it up a box,
// wrong sends it back to box 0, and lower boxes are asked more often, so weak
// spots keep coming back. Box 3 or more (three right in a row) counts as mastered.
const STATS_KEY = 'theory.stats.v1';
const BOX_WEIGHT = [8, 4, 2, 1, 0.5];
const MASTERED_BOX = 3;
const freshStats = () => ({ items: {}, types: {}, opts: {} });
let stats = freshStats();
try { stats = Object.assign(stats, JSON.parse(localStorage.getItem(STATS_KEY)) || {}); } catch (_) {}
const saveStats = () => { try { localStorage.setItem(STATS_KEY, JSON.stringify(stats)); } catch (_) {} };
const itemBox = (type, id) => (stats.items[`${type}:${id}`] || { box: 0 }).box;

// Every item each question type can ask about, for the "mastered N of M" count.
const QUIZ_ITEMS = {
  ear: INTERVALS.slice(1).map((i) => i.semi),
  name: INTERVALS.slice(1, 12).map((i) => i.semi),
  degree: ['major', 'minor'].flatMap((m) => [1, 2, 3, 4, 5, 6].map((i) => `${m}:${i}`)),
  chord: [...[1, 3, 4, 5, 6].map((i) => `major:${i}`), ...[2, 3, 4, 5, 6].map((i) => `minor:${i}`)],
  chordear: [...EAR_TRIADS, ...EAR_SEVENTHS].map((t) => t.name),
  progear: ['major', 'minor'].flatMap((m) => EAR_PROGRESSIONS[m].map((d) => `${m}:${progId(d)}`)),
};

function record(type, id, ok) {
  const k = `${type}:${id}`;
  const it = stats.items[k] || { box: 0, seen: 0, right: 0 };
  it.seen++;
  if (ok) { it.right++; it.box = Math.min(4, it.box + 1); } else it.box = 0;
  stats.items[k] = it;
  const t = stats.types[type] || { seen: 0, right: 0 };
  t.seen++;
  if (ok) t.right++;
  stats.types[type] = t;
  saveStats();
}

// Pick a candidate, favouring items in low boxes (unseen ones count as box 0).
function weighted(type, candidates) {
  const ws = candidates.map((c) => BOX_WEIGHT[itemBox(type, c)]);
  let r = Math.random() * ws.reduce((a, b) => a + b, 0);
  for (let i = 0; i < candidates.length; i++) { r -= ws[i]; if (r <= 0) return candidates[i]; }
  return candidates[candidates.length - 1];
}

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

// A chord on `root` with the lowest `inv` notes moved up an octave.
function voiced(type, root, inv) {
  const m = type.ivs.map((s) => root + s);
  for (let i = 0; i < inv; i++) m.push(m.shift() + 12);
  return m;
}
// Played together, or one note at a time and then together.
function earChordEvents(midis, broken, readout = 'Listen…') {
  if (!broken) return [{ midis, at: 0, dur: 1.8, readout }];
  const gap = 0.4;
  return [
    ...midis.map((m, i) => ({ midis: [m], at: i * gap, dur: gap - 0.02, readout: i === 0 ? readout : null })),
    { midis, at: midis.length * gap + 0.1, dur: 1.6 },
  ];
}

// Roman numerals of a progression in the page's key, e.g. "I–V–vi–IV".
const progLabel = (degs) => degs.map((d) => K.triads[d].num).join('–');

function progEarEvents(degs, beat, chipEls = []) {
  return degs.flatMap((d, i) => {
    const t = K.triads[d];
    // The root an octave down as a bass note makes the harmony easier to follow.
    return [{ midis: [t.midis[0] - 12, ...t.midis], at: i * beat, dur: beat - 0.06, els: chipEls[i] ? [chipEls[i]] : [], readout: chipEls.length ? `<b>${t.num}</b>: <b>${t.name}</b>` : 'Listen…' }];
  });
}

function seventhsOn() {
  // Sevenths unlock by themselves once the four triads are mastered.
  if (stats.opts.sevenths == null && EAR_TRIADS.every((t) => itemBox('chordear', t.name) >= MASTERED_BOX)) {
    stats.opts.sevenths = true;
    stats.opts.seventhsAuto = true;
    saveStats();
  }
  return !!stats.opts.sevenths;
}

// Each builder returns { text, answer, options, item, explain, replay?, after?, tools? }.
const QUESTIONS = {
  ear() {
    const set = quiz.allIntervals ? INTERVALS.slice(1).map((i) => i.semi) : EAR_BASIC;
    const semi = weighted('ear', set);
    const root = 55 + Math.floor(Math.random() * 12);
    const q = {
      item: semi,
      text: 'Which interval is this?',
      answer: INTERVALS[semi].name,
      options: set.map((s) => INTERVALS[s].name),
      replay: () => play(intervalEvents(root, root + semi, [], 'Listen…')),
      explain: () => `It was <b>${noteLabel(root)}</b> to <b>${noteLabel(root + semi)}</b>, ${semi} half steps. Think “${INTERVALS[semi].song}”.`,
    };
    q.tools = () => {
      const again = el('button', 'playBtn', '▶ Play');
      again.onclick = q.replay;
      const lbl = el('label', null, `<input type="checkbox" ${quiz.allIntervals ? 'checked' : ''}> All intervals (otherwise m3, M3, P4, P5, octave)`);
      lbl.querySelector('input').onchange = (e) => { quiz.allIntervals = e.target.checked; newQuestion(); };
      return [again, lbl];
    };
    return q;
  },

  name() {
    const iv = INTERVALS[weighted('name', QUIZ_ITEMS.name)];
    // Re-roll any root that needs a double sharp/flat (D♭ to E𝄫): correct, but no help to a beginner.
    let pc, rootName, letter, top;
    do {
      pc = Math.floor(Math.random() * 12);
      rootName = ROOT_NAMES.major[pc];
      letter = LETTERS.indexOf(rootName[0]);
      top = spell(letter + iv.steps, pc + iv.semi);
    } while (/[𝄪𝄫]/.test(top));
    const m = rootMidiFor(pc);
    const letters = Array.from({ length: iv.steps + 1 }, (_, i) => LETTERS[mod(letter + i, 7)]).join(' ');
    return {
      item: iv.semi,
      text: `What interval is <b>${rootName}</b> up to <b>${top}</b>?`,
      answer: iv.name,
      options: optionsFrom(iv.name, INTERVALS.slice(1, 12).map((i) => i.name)),
      explain: () => `Count the letters: ${letters} gives the number. Count the half steps: ${iv.semi} makes it <span class="q q-${iv.q}">${iv.name.toLowerCase()}</span>.`,
      after: () => play(intervalEvents(m, m + iv.semi, [], `<b>${rootName}</b> to <b>${top}</b>: ${iv.name}`)),
    };
  },

  degree() {
    const item = weighted('degree', QUIZ_ITEMS.degree);
    const [mode, d] = item.split(':');
    const i = Number(d);
    const k = randomKey(mode);
    const ordinal = ['1st', '2nd', '3rd', '4th', '5th', '6th', '7th'][i];
    const answer = k.scale[i];
    // Wrong answers: other notes of the scale, and the right letter a half step off (E vs E♭).
    const tpc = k.pc + SCALE_SEMIS[k.mode][i];
    const pool = [...k.scale, spell(k.letter + i, tpc - 1), spell(k.letter + i, tpc + 1)]
      .filter((n) => n === answer || !/[𝄪𝄫]/.test(n));
    const m = rootMidiFor(k.pc);
    return {
      item,
      text: `What is the <b>${ordinal}</b> note of <b>${k.name} ${k.mode}</b>?`,
      answer,
      options: optionsFrom(answer, pool),
      explain: () => `${k.name} ${k.mode}: ${k.scale.map((n, j) => (j === i ? `<b>${n}</b>` : n)).join(' ')}`,
      after: () => play(intervalEvents(m, m + SCALE_SEMIS[k.mode][i], [], `<b>${k.name}</b> to <b>${answer}</b>`)),
    };
  },

  chord() {
    const item = weighted('chord', QUIZ_ITEMS.chord);
    const [mode, d] = item.split(':');
    const i = Number(d);
    const k = randomKey(mode);
    const tr = k.triads[i];
    const m = rootMidiFor(k.pc);
    const semis = [i, i + 2, i + 4].map((j) => SCALE_SEMIS[k.mode][j % 7] + (j >= 7 ? 12 : 0));
    return {
      item,
      text: `What is the <b>${tr.num}</b> chord in <b>${k.name} ${k.mode}</b>?`,
      answer: tr.name,
      options: optionsFrom(tr.name, k.triads.map((x) => x.name)),
      explain: () => `${tr.num} is built on degree ${i + 1}, ${k.scale[i]}: <b>${tr.name}</b> = ${tr.notes.join(' ')}. Chords in ${k.name} ${k.mode}: ${k.triads.map((x) => `${x.num} ${x.name}`).join(', ')}.`,
      after: () => play(chordEvents(semis.map((s) => m + s), 0, 1.6, [], `<b>${tr.name}</b>`)),
    };
  },

  chordear() {
    const types = seventhsOn() ? [...EAR_TRIADS, ...EAR_SEVENTHS] : EAR_TRIADS;
    const name = weighted('chordear', types.map((t) => t.name));
    const type = types.find((t) => t.name === name);
    // Inversions come in once this chord type is going well (box 2+).
    const inv = itemBox('chordear', type.name) >= 2 ? Math.floor(Math.random() * type.ivs.length) : 0;
    // Roots C3 to D4 keep every voicing on the keyboard (top note at most C6).
    const root = 48 + Math.floor(Math.random() * 15);
    const midis = voiced(type, root, inv);
    const q = {
      item: type.name,
      text: 'Which type of chord is this?',
      answer: type.name,
      options: types.map((t) => t.name),
      replay: () => play(earChordEvents(midis, false)),
    };
    q.explain = (choice) => {
      const invNote = inv ? ` (This one was in ${INVERSION_NAMES[inv]}, so the root wasn't at the bottom: the notes were ${notesText(midis)}.)` : '';
      return `<span class="q q-${type.q}">${type.name}</span>: ${CHORD_WHY[type.name]}.${invNote}`;
    };
    // Compare the right chord with the one chosen, on the same root and voicing.
    q.compare = (choice) => {
      const chosen = types.find((t) => t.name === choice);
      const row = el('div', 'quizCompare');
      const mk = (t, tag) => {
        const b = el('button', 'playBtn', `▶ ${t.name} <span class="muted">${tag}</span>`);
        const m = voiced(t, root, Math.min(inv, t.ivs.length - 1));
        b.onclick = () => play(earChordEvents(m, false, `<b>${t.name}</b>: ${notesText(m)}`));
        return b;
      };
      row.appendChild(mk(type, 'right answer'));
      if (chosen && chosen !== type) row.appendChild(mk(chosen, 'your answer'));
      return row;
    };
    q.tools = () => {
      const again = el('button', 'playBtn', '▶ Play');
      again.onclick = q.replay;
      const broken = el('button', 'playBtn', '▶ One note at a time');
      broken.onclick = () => play(earChordEvents(midis, true));
      const lbl = el('label', null, `<input type="checkbox" ${seventhsOn() ? 'checked' : ''}> Include 7th chords`);
      lbl.querySelector('input').onchange = (e) => { stats.opts.sevenths = e.target.checked; saveStats(); newQuestion(); };
      return [again, broken, lbl];
    };
    return q;
  },

  progear() {
    const list = EAR_PROGRESSIONS[K.mode];
    const id = weighted('progear', list.map((d) => `${K.mode}:${progId(d)}`));
    const degs = list.find((d) => `${K.mode}:${progId(d)}` === id);
    const answer = progLabel(degs);
    const q = {
      item: id,
      text: `Which progression is this? <span class="muted qKey">in ${K.title}</span>`,
      answer,
      options: optionsFrom(answer, list.map(progLabel)),
      replay: (beat = 1.1) => play(progEarEvents(degs, beat)),
    };
    q.explain = () => {
      const p = PROGRESSIONS[K.mode].find((x) => progId(x.degs) === progId(degs));
      return `${answer} in ${K.title}: ${degs.map((d) => `<b>${K.triads[d].name}</b>`).join(' ')}.${p ? ' ' + p.note : ''}`;
    };
    // After answering, show the chords so they light up as they play.
    q.compare = () => {
      const row = el('div', 'quizCompare');
      const chords = el('div', 'pChords');
      const chips = degs.map((d) => {
        const chip = el('span', 'pChord', `<span class="pNum">${K.triads[d].num}</span><span class="pName">${K.triads[d].name}</span>`);
        chords.appendChild(chip);
        return chip;
      });
      const btn = el('button', 'playBtn', '▶ Play again');
      btn.onclick = () => play(progEarEvents(degs, 1.1, chips));
      row.append(btn, chords);
      q.chips = chips;
      return row;
    };
    // Play it once more straight away with the chords lighting up.
    q.after = () => play(progEarEvents(degs, 1.1, q.chips));
    q.tools = () => {
      const again = el('button', 'playBtn', '▶ Play');
      again.onclick = () => q.replay(1.1);
      const slow = el('button', 'playBtn', '▶ Slower');
      slow.onclick = () => q.replay(1.9);
      return [again, slow, el('span', 'quizHint', 'Change the key at the top to hear it elsewhere.')];
    };
    return q;
  },
};

// Builds a question without playing anything (used by tests and by newQuestion).
function makeQuestion(type = quiz.type) {
  const q = QUESTIONS[type]();
  q.type = type;
  return q;
}

// quiet: don't auto-play (e.g. on page load, before the user has touched anything).
function newQuestion(quiet = false) {
  quiz.q = makeQuestion();
  renderQuestion();
  if (quiz.q.replay && !quiet) quiz.q.replay();
}

function renderQuestion() {
  const q = quiz.q;
  $('quizQuestion').innerHTML = q.text;
  const tools = $('quizTools');
  tools.innerHTML = '';
  if (q.tools) tools.append(...q.tools());
  const opts = $('quizOptions');
  opts.innerHTML = '';
  opts.classList.toggle('long', quiz.type === 'progear');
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
  const sevenWas = !!stats.opts.sevenths;
  record(q.type, q.item, ok);
  document.querySelectorAll('#quizOptions .opt').forEach((b) => {
    b.disabled = true;
    if (b.textContent === q.answer) b.classList.add('right');
  });
  if (!ok) btn.classList.add('wrong');
  const fb = $('quizFeedback');
  fb.innerHTML = `${ok ? '<span class="ok">Right.</span>' : `<span class="no">Not quite: it's ${q.answer}.</span>`} ${q.explain(choice)}`;
  if (q.compare) fb.appendChild(q.compare(choice));
  if (q.type === 'chordear' && !sevenWas && seventhsOn()) {
    fb.appendChild(el('p', 'quizUnlock', 'You know the four triads well now, so 7th chords are switched on. Untick “Include 7th chords” to go back.'));
  }
  if (q.after) q.after();
  $('quizNext').textContent = 'Next question';
  renderScore();
  renderProgress();
  stepProgress();
  $('quizNext').focus();
}

// Plan steps from the Today page: log every answer, finish after `goal` of them.
function stepProgress() {
  quiz.answered++;
  if (!window.Practice) return;
  Practice.log('theory');
  const goal = Practice.goal > 0 ? Practice.goal : 5;
  if (Practice.step && !quiz.stepDone && quiz.answered >= goal) {
    quiz.stepDone = true;
    Practice.completeStep(Practice.step, `${goal} questions answered.`);
  }
}

function renderScore() {
  $('quizScore').textContent = quiz.total ? `${quiz.right} of ${quiz.total} right this visit` : '';
}

// Per type accuracy and how many items are mastered, from the saved stats.
function renderProgress() {
  let mastered = 0, all = 0;
  const rows = Object.keys(QUIZ_NAMES).map((type) => {
    const items = QUIZ_ITEMS[type];
    const m = items.filter((id) => itemBox(type, id) >= MASTERED_BOX).length;
    mastered += m;
    all += items.length;
    const s = stats.types[type];
    const pct = s && s.seen ? Math.round((s.right / s.seen) * 100) : 0;
    return `<div class="qpRow${type === quiz.type ? ' current' : ''}"><span class="qpName">${QUIZ_NAMES[type]}</span>` +
      `<span class="qpBar"><i style="width:${(m / items.length) * 100}%"></i></span>` +
      `<span class="qpStat">${s && s.seen ? `${pct}% of ${s.seen}` : 'not tried'}</span>` +
      `<span class="qpStat">${m} of ${items.length}</span></div>`;
  }).join('');
  $('quizProgressTotal').textContent = `Mastered ${mastered} of ${all}`;
  $('quizProgressRows').innerHTML = rows;
}

function setQuizType(type, quiet = false) {
  quiz.type = type;
  document.querySelectorAll('#quizTypes button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.type === type)));
  stopAll();
  newQuestion(quiet);
  renderProgress();
}

// Two clicks to reset, so a stray click doesn't wipe weeks of practice.
function setupReset() {
  const btn = $('quizReset');
  let armed = null;
  btn.addEventListener('click', () => {
    if (!armed) {
      btn.textContent = 'Click again to erase your progress';
      armed = setTimeout(() => { armed = null; btn.textContent = 'Reset progress'; }, 4000);
      return;
    }
    clearTimeout(armed);
    armed = null;
    btn.textContent = 'Reset progress';
    stats = freshStats();
    saveStats();
    renderProgress();
  });
}

// index.html?quiz=<type>#practice: open on that question type, scrolled to Practice.
// The page scrolls inside #content, not the window, so scroll that.
function scrollToPractice() {
  const c = $('content'), sec = $('practice');
  // Instant: a smooth scroll on page load would look like the page jumping about.
  c.scrollTo({ top: c.scrollTop + sec.getBoundingClientRect().top - c.getBoundingClientRect().top, behavior: 'instant' });
}

// The key decides the progression quiz's chords and numerals, so ask afresh.
function keyChanged() {
  if (quiz.type === 'progear') newQuestion(true);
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

// The keyboard stays hidden behind a progress bar until every note is generated.
function startPiano() {
  Piano.init({ indicator: false });
  Piano.onChange(({ progress, built }) => {
    $('dock').classList.toggle('loading', !built);
    $('pianoLoadingPct').textContent = `${Math.round(progress * 100)}%`;
    $('pianoLoadingBar').style.width = `${Math.round(progress * 100)}%`;
  });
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
  startPiano();
  renderAll();

  $('keySelect').addEventListener('change', (e) => { state.pc = parseInt(e.target.value, 10); savePrefs(); stopAll(); renderAll(); keyChanged(); });
  $('modeSelect').addEventListener('change', (e) => { state.mode = e.target.value; fillKeySelect(); savePrefs(); stopAll(); renderAll(); keyChanged(); });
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

  setupReset();
  trackSections();
  // Open on the type asked for in the link, else a silent one. Either way
  // nothing plays until the user asks (browsers block sound before a tap anyway).
  const asked = new URLSearchParams(location.search).get('quiz');
  setQuizType(QUESTIONS[asked] ? asked : 'name', true);
  if (QUESTIONS[asked]) {
    scrollToPractice();
    // Again once fonts and layout have settled, which can move the section.
    requestAnimationFrame(scrollToPractice);
    window.addEventListener('load', scrollToPractice, { once: true });
  }
}

init();
