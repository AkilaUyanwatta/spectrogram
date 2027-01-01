// ---------------------------------------------------------------------------
// Voice Training
//
// Five modes share one page, one mic and one drawing lane:
//   Exercises  each exercise is a sequence of target notes (semitones above a
//              chosen root), each held for a set time. An optional "listen" pass
//              plays the pattern on a reference tone, then a short count-in, then
//              you sing it while the mic is pitch-tracked. Each sung frame is
//              compared with the target note at that moment and the run is scored
//              0-100 from accuracy, stability and coverage.
//   Sing back  a short random melody is played on the generated piano and you
//              sing it back; scored note by note the same way.
//   Intervals  a reference note on the piano, then "sing a major third above".
//   Drone      a sustained pad on one note to practise scales against.
//   Range      finds your lowest and highest comfortable notes, so exercises,
//              melodies and intervals can be pitched to fit your voice.
// Results are kept in localStorage so progress can be tracked over time, and the
// last sung run is kept in memory so you can listen back to it.
//
// Pitch detection is YIN on the time-domain signal rather than the FFT peak
// used on the spectrogram page: for a voice the strongest partial is often a
// harmonic, not the fundamental you are actually singing.
// ---------------------------------------------------------------------------

const EXERCISES = [
  { id: 'sustain',   name: 'Sustained note',   desc: 'Hold the root steady',           steps: [0], dur: 6 },
  { id: 'five',      name: 'Five-note scale',  desc: 'Do re mi fa sol fa mi re do',     steps: [0, 2, 4, 5, 7, 5, 4, 2, 0], dur: 1.2 },
  { id: 'octscale',  name: 'Octave scale',     desc: 'Major scale up and down',         steps: [0, 2, 4, 5, 7, 9, 11, 12, 11, 9, 7, 5, 4, 2, 0], dur: 1.0 },
  { id: 'arpeggio',  name: 'Major arpeggio',   desc: '1 3 5 8 5 3 1',                   steps: [0, 4, 7, 12, 7, 4, 0], dur: 1.3 },
  { id: 'chromatic', name: 'Chromatic steps',  desc: 'Semitone by semitone',            steps: [0, 1, 2, 3, 4, 3, 2, 1, 0], dur: 1.0 },
  { id: 'leaps',     name: 'Octave leaps',     desc: 'Root and octave, back and forth', steps: [0, 12, 0, 12, 0], dur: 1.5 },
  { id: 'fourthdown', name: 'C3 to G2 jumps',  desc: 'Jump C3 down to G2, 10 times',    steps: Array.from({ length: 10 }, () => [0, -5]).flat(), root: 48,
    // Each note gets a random length in this range (seconds), new every run,
    // so the jumps don't fall into a rhythm you can anticipate.
    randomDur: [0.6, 2.0] },
];

// Sing-back runs are stored in the same history under this pseudo exercise.
const SINGBACK_EX = { id: 'singback', name: 'Sing back', desc: 'Random melody', steps: [0] };

const ROOT_LOW_MIDI = 36;   // C2
const ROOT_HIGH_MIDI = 72;  // C5
const DEFAULT_ROOT = 48;    // C3

const GOOD_CENTS = 10;      // full accuracy credit inside this
const ZERO_CENTS = 50;      // no accuracy credit past this
const IN_TUNE_CENTS = 25;   // what the trace colours / "in tune" counts as
const STAB_GOOD_SD = 5;     // cents of wobble that still scores 100
const STAB_ZERO_SD = 35;    // cents of wobble that scores 0
const GRACE_S = 0.25;       // ignored at the start of each note (transition)
const LISTEN_NOTE_S = 0.55; // reference tone length per note in the listen pass
const LISTEN_SUSTAIN_S = 1.2;
const COUNT_IN_S = 1.5;
const VOICE_GATE_DB = -50;  // quieter than this counts as not singing
const YIN_THRESHOLD = 0.15;
const MIN_F0 = 60, MAX_F0 = 1100;

const RANGE_HOLD_S = 1.5;   // how long a range note must be held steadily
const IV_HOLD_S = 0.8;      // how long an interval answer must be held
const IV_CORRECT_CENTS = 50;
const HOLD_TOL = 0.5;       // semitones a held note may drift and still count
const HOLD_GAP_S = 0.2;     // dropouts shorter than this don't break a hold
const SCROLL_WINDOW_S = 8;  // seconds of trace shown in the free-singing modes
const MAX_TAKE_S = 120;     // stop recording past this, to bound memory

const HISTORY_KEY = 'voiceTraining.history.v1';
const PREFS_KEY = 'voiceTraining.prefs.v1';
const SPECTRO_KEY = 'spectro.melody.v1';

const MODES = ['exercises', 'singback', 'intervals', 'drone', 'range'];
// How many finished items complete a Today plan step, per mode (drone: minutes).
const STEP_GOALS = { exercises: 1, singback: 3, intervals: 5, drone: 1, range: 1 };

// ----- DOM --------------------------------------------------------------------
const $ = (id) => document.getElementById(id);
const exerciseSelect = $('exerciseSelect');
const rootSelect = $('rootSelect');
const listenBox = $('listenBox');
const anyOctaveBox = $('anyOctaveBox');
const runBtn = $('runBtn');
const statusText = $('statusText');
const canvas = $('laneCanvas');
const ctx = canvas.getContext('2d');
const liveNote = $('liveNote');
const liveHz = $('liveHz');
const needle = $('needle');
const liveTarget = $('liveTarget');
const resultCard = $('resultCard');
const historyCanvas = $('historyCanvas');
const hctx = historyCanvas.getContext('2d');
const takeBtn = $('takeBtn');

// ----- State --------------------------------------------------------------------
let audioCtx = null, analyser = null, stream = null, sourceNode = null;
let timeBuf = null, yinBuf = null;
let rafHandle = null;
let mode = 'exercises';
let exercises = EXERCISES.slice(); // plus the imported Spectro melody, if any
let run = null;        // the exercise / sing-back run in progress or last finished
let nextPlan = null;   // what the next exercise run will be, shown before it starts
let live = { hz: 0, db: -100 };
let trace = [];        // recent pitch frames [{ t: ctx time, hz }] for the scrolling lane
let lastFrameT = 0;

// ===========================================================================
// Note helpers
// ===========================================================================
const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const noteName = (m) => NOTE_NAMES[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1);
const midiToHz = (m) => 440 * Math.pow(2, (m - 69) / 12);
const hzToMidi = (hz) => 69 + 12 * Math.log2(hz / 440);
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const randInt = (lo, hi) => lo + Math.floor(Math.random() * (hi - lo + 1));
const signed = (c) => `${c >= 0 ? '+' : '−'}${Math.abs(Math.round(c))}`;
const median = (a) => {
  const s = a.slice().sort((x, y) => x - y);
  const k = s.length >> 1;
  return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2;
};
function weighted(pairs) {
  let total = pairs.reduce((a, p) => a + p[1], 0), r = Math.random() * total;
  for (const [v, w] of pairs) { if ((r -= w) < 0) return v; }
  return pairs[pairs.length - 1][0];
}

function currentExercise() {
  return exercises.find((e) => e.id === exerciseSelect.value) || exercises[0];
}

// Lay an exercise out on a timeline starting at 0. Notes all last ex.dur, or
// a random length in ex.randomDur = [min, max] (rounded to 0.1 s), or the
// exercise's own length per note in ex.durs, or their own start and length in
// ex.times (an imported melody, which may have rests between notes).
function buildPlan(ex, root) {
  if (ex.times) {
    const steps = ex.steps.map((s, i) => ({ midi: root + s, start: ex.times[i].start, end: ex.times[i].start + ex.times[i].dur }));
    return { ex, root, steps, singDur: Math.max(...steps.map((s) => s.end)), varied: true };
  }
  const lenOf = (i) => {
    if (ex.durs) return ex.durs[i];
    if (ex.randomDur) {
      const [lo, hi] = ex.randomDur;
      return Math.round((lo + Math.random() * (hi - lo)) * 10) / 10;
    }
    return ex.dur;
  };
  let t = 0;
  const steps = ex.steps.map((s, i) => {
    const start = t;
    t += lenOf(i);
    return { midi: root + s, start, end: t };
  });
  return { ex, root, steps, singDur: t, varied: !!(ex.durs || ex.randomDur) };
}

// The plan for the next run. Built once and kept, so random lengths stay put
// while it is on screen, and the run uses exactly what was shown.
function upcomingPlan() {
  if (!nextPlan) nextPlan = buildPlan(currentExercise(), resolveRoot());
  return nextPlan;
}

function stepAt(plan, t) {
  for (const s of plan.steps) if (t >= s.start && t < s.end) return s;
  return null;
}

// Signed cents from the target, optionally folded into the nearest octave.
function centsFrom(hz, targetMidi, anyOctave) {
  let c = (hzToMidi(hz) - targetMidi) * 100;
  if (anyOctave) c = ((((c + 600) % 1200) + 1200) % 1200) - 600;
  return c;
}

// ===========================================================================
// Vocal range and automatic roots
// ===========================================================================
const voiceRange = () => (window.Practice ? Practice.range() : null);
const rangeText = (r) => `${noteName(r.low)}–${noteName(r.high)}`;

// How far a pattern reaches above and below its root, in semitones.
function patternSpan(ex) {
  return { span: Math.max(0, ...ex.steps), below: -Math.min(0, ...ex.steps) };
}

// The root that centres this exercise in the singer's range, or null without a range.
function autoRootFor(ex) {
  if (!voiceRange()) return null;
  const { span, below } = patternSpan(ex);
  const r = Practice.rootFor(span, below);
  return r == null ? null : clamp(r, 24, 96);
}

// The Root select holds a fixed note (MIDI number), 'auto' (fits your range) or
// 'orig' (the exercise's own note, e.g. the C3 to G2 jumps or an imported melody).
function resolveRoot() {
  const ex = currentExercise();
  const v = rootSelect.value;
  if (v === 'auto') return autoRootFor(ex) ?? ex.root ?? DEFAULT_ROOT;
  if (v === 'orig') return ex.root ?? DEFAULT_ROOT;
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : DEFAULT_ROOT;
}

// Rebuild the special options at the top of the Root select for the current
// exercise. With pickDefault, choose what a freshly picked exercise should use.
function refreshRootOptions(pickDefault) {
  const before = rootSelect.value;
  const beforeRoot = rootSelect.options.length ? resolveRootFor(before) : DEFAULT_ROOT;
  rootSelect.querySelectorAll('option.special').forEach((o) => o.remove());
  const ex = currentExercise();
  const specials = [];
  const auto = autoRootFor(ex);
  if (auto != null) specials.push(['auto', `Auto: ${noteName(auto)} (fits your range)`]);
  if (ex.root != null) specials.push(['orig', ex.spectro ? `Original: ${noteName(ex.root)}` : `Exercise’s note: ${noteName(ex.root)}`]);
  specials.reverse().forEach(([value, label]) => {
    const o = document.createElement('option');
    o.value = value;
    o.textContent = label;
    o.className = 'special';
    rootSelect.insertBefore(o, rootSelect.firstChild);
  });
  const has = (v) => [...rootSelect.options].some((o) => o.value === v);
  let want = before;
  if (pickDefault) {
    // Built-in exercises written for a fixed note keep it; everything else fits
    // the range when there is one, otherwise keeps the root you had.
    if (ex.root != null && !ex.spectro) want = 'orig';
    else if (auto != null) want = 'auto';
    else if (ex.root != null) want = 'orig';
    else if (before === 'auto' || before === 'orig') want = String(clamp(beforeRoot, ROOT_LOW_MIDI, ROOT_HIGH_MIDI));
  }
  if (!has(want)) want = String(clamp(beforeRoot, ROOT_LOW_MIDI, ROOT_HIGH_MIDI));
  rootSelect.value = has(want) ? want : String(DEFAULT_ROOT);

  function resolveRootFor(v) {
    if (v === 'auto' || v === 'orig') return resolveRoot();
    const n = parseInt(v, 10);
    return Number.isFinite(n) ? n : DEFAULT_ROOT;
  }
}

function renderRangeBadge() {
  const r = voiceRange();
  const b = $('rangeBadge');
  b.textContent = r ? `Your range: ${rangeText(r)}` : 'Find your range';
  b.classList.toggle('set', !!r);
}

// ===========================================================================
// Imported melody (from the Spectro page)
// ===========================================================================
// Spectro saves a transcribed phrase as { name, created, notes: [{ midi, start, dur }] }.
// It becomes an exercise whose steps are relative to its lowest note, so it can be
// transposed like any other exercise; 'orig' keeps it at the recorded pitch.
function loadSpectroExercise() {
  let m = null;
  try { m = JSON.parse(localStorage.getItem(SPECTRO_KEY)); } catch (_) { return null; }
  if (!m || !Array.isArray(m.notes)) return null;
  const notes = m.notes
    .filter((n) => n && Number.isFinite(n.midi) && Number.isFinite(n.start) && Number.isFinite(n.dur) && n.dur > 0.05)
    .map((n) => ({ midi: Math.round(n.midi), start: n.start, dur: n.dur }))
    .sort((a, b) => a.start - b.start)
    .slice(0, 60);
  if (!notes.length) return null;
  const t0 = notes[0].start;
  // Overlapping notes can't both be sung: end each one where the next begins.
  notes.forEach((n, i) => {
    n.start -= t0;
    const next = notes[i + 1];
    if (next && next.start - t0 < n.start + n.dur) n.dur = Math.max(0.05, next.start - t0 - n.start);
  });
  const low = Math.min(...notes.map((n) => n.midi));
  const name = String(m.name || 'melody').slice(0, 40);
  return {
    id: 'spectro',
    spectro: true,
    name: `From Spectro: ${name}`,
    desc: `${notes.length} notes from your recording`,
    root: low,
    steps: notes.map((n) => n.midi - low),
    times: notes.map((n) => ({ start: n.start, dur: n.dur })),
  };
}

// ===========================================================================
// Pitch detection (YIN)
// ===========================================================================
function detectPitch(x, sr) {
  const W = Math.floor(x.length / 2);
  const minTau = Math.max(2, Math.floor(sr / MAX_F0));
  const maxTau = Math.min(Math.ceil(sr / MIN_F0), x.length - W - 1);
  if (!yinBuf || yinBuf.length < maxTau + 2) yinBuf = new Float32Array(maxTau + 2);
  const d = yinBuf;

  for (let tau = 1; tau <= maxTau; tau++) {
    let s = 0;
    for (let j = 0; j < W; j++) {
      const diff = x[j] - x[j + tau];
      s += diff * diff;
    }
    d[tau] = s;
  }
  // Cumulative mean normalised difference.
  d[0] = 1;
  let running = 0;
  for (let tau = 1; tau <= maxTau; tau++) {
    running += d[tau];
    d[tau] = running > 0 ? (d[tau] * tau) / running : 1;
  }

  let tau = -1;
  for (let t = minTau; t <= maxTau; t++) {
    if (d[t] < YIN_THRESHOLD) {
      while (t + 1 <= maxTau && d[t + 1] < d[t]) t++;
      tau = t;
      break;
    }
  }
  if (tau < 0) return 0;

  // Parabolic refinement of the dip.
  let better = tau;
  if (tau > 1 && tau < maxTau) {
    const a = d[tau - 1], b = d[tau], c = d[tau + 1];
    const denom = a - 2 * b + c;
    if (denom !== 0) better = tau + Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / denom));
  }
  return sr / better;
}

function analyseFrame() {
  analyser.getFloatTimeDomainData(timeBuf);
  let sum = 0;
  for (let i = 0; i < timeBuf.length; i++) sum += timeBuf[i] * timeBuf[i];
  const db = 20 * Math.log10(Math.sqrt(sum / timeBuf.length) + 1e-9);
  const hz = db > VOICE_GATE_DB ? detectPitch(timeBuf, audioCtx.sampleRate) : 0;
  live = { hz, db };
  const t = audioCtx.currentTime;
  trace.push({ t, hz });
  while (trace.length && trace[0].t < t - SCROLL_WINDOW_S - 2) trace.shift();
}

// A held note: the pitch stays within HOLD_TOL of where it settled, allowing
// short dropouts and the odd stray frame (an octave slip), for a while.
function makeHold() { return { start: null, last: 0, vals: [], out: 0 }; }
function feedHold(h, t, hz) {
  if (!hz) {
    if (h.start != null && t - h.last > HOLD_GAP_S) Object.assign(h, makeHold());
    return;
  }
  const m = hzToMidi(hz);
  const ref = h.vals.length ? median(h.vals.slice(-40)) : null;
  if (ref != null && Math.abs(m - ref) <= HOLD_TOL) {
    h.vals.push(m);
    h.out = 0;
    h.last = t;
  } else if (ref != null && ++h.out < 4) {
    // A few stray frames are ignored rather than restarting the hold.
  } else {
    Object.assign(h, { start: t, last: t, vals: [m], out: 0 });
  }
}
const holdFrac = (h, need) => (h.start == null ? 0 : clamp01((h.last - h.start) / need));

// ===========================================================================
// Audio: context, mic, reference tone, piano
// ===========================================================================
// The context is made inside the tap that needs it (browsers only start audio
// from a user gesture), before waiting on the mic permission prompt.
function ensureCtx() {
  if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
  return audioCtx;
}

async function ensureMic() {
  if (analyser) return true;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    setStatus('This browser has no getUserMedia support.', true);
    return false;
  }
  ensureCtx();
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
  } catch (err) {
    setStatus(
      err && err.name === 'NotAllowedError'
        ? 'Microphone permission denied. Allow it via the padlock in the address bar, then try again.'
        : `Could not open the microphone: ${err && err.message ? err.message : err}`,
      true
    );
    return false;
  }
  if (audioCtx.state === 'suspended') { try { await audioCtx.resume(); } catch (_) {} }
  analyser = audioCtx.createAnalyser();
  analyser.fftSize = 4096;
  analyser.smoothingTimeConstant = 0;
  sourceNode = audioCtx.createMediaStreamSource(stream);
  sourceNode.connect(analyser);
  timeBuf = new Float32Array(analyser.fftSize);
  ensureLoop();
  return true;
}

function playTone(midi, when, dur) {
  const osc = audioCtx.createOscillator();
  const g = audioCtx.createGain();
  osc.type = 'triangle';
  osc.frequency.value = midiToHz(midi);
  g.gain.setValueAtTime(0, when);
  g.gain.linearRampToValueAtTime(0.25, when + 0.03);
  g.gain.setValueAtTime(0.25, when + Math.max(0.04, dur - 0.08));
  g.gain.linearRampToValueAtTime(0, when + dur);
  osc.connect(g).connect(audioCtx.destination);
  osc.start(when);
  osc.stop(when + dur + 0.02);
  return osc;
}

// The piano runs on its own audio context, so times on the mic context are
// moved across by their distance from "now".
function playPianoAt(midi, ctxWhen, dur, vol = 0.34) {
  const h = Piano.play(midi, Piano.now + Math.max(0, ctxWhen - audioCtx.currentTime), dur, vol);
  return h ? { stop: () => h.stop() } : { stop() {} };
}

// Piano is generated on first use (Sing back, Intervals), not on page load.
let pianoStarted = false;
function ensurePiano() {
  if (pianoStarted || !window.Piano) return;
  pianoStarted = true;
  Piano.init({ indicator: true });
  Piano.onChange(() => updatePianoButtons());
}
const pianoBuilt = () => !!(window.Piano && Piano.built);
function updatePianoButtons() {
  const ok = pianoBuilt();
  ['sbPlayBtn', 'sbNewBtn', 'sbSingBtn', 'ivNextBtn', 'ivReplayBtn'].forEach((id) => {
    const b = $(id);
    if (!ok) b.title = 'The piano sounds are still being generated';
    else b.removeAttribute('title');
  });
  // Buttons that always need the piano wait for it; the rest follow their own state.
  if (!run || run.result) $('sbSingBtn').disabled = !ok;
  $('sbPlayBtn').disabled = !ok;
  $('ivNextBtn').disabled = !ok;
  $('ivReplayBtn').disabled = !ok || !iv.q;
}

// ===========================================================================
// Recording the take (for "Play my take")
// ===========================================================================
// Raw samples are captured alongside the analyser, so the take lines up exactly
// with the drawn pitch trace. Memory only; the last run replaces the one before.
let capture = null;   // { node, chunks, t0 }
let take = null;      // { buffer, lead, run }
let takePlay = null;  // { src, t0 }

function startCapture() {
  stopCapture();
  if (!sourceNode || !audioCtx.createScriptProcessor) return;
  const node = audioCtx.createScriptProcessor(4096, 1, 1);
  const cap = { node, chunks: [], t0: null, samples: 0 };
  node.onaudioprocess = (e) => {
    const x = e.inputBuffer.getChannelData(0);
    if (cap.t0 == null) cap.t0 = audioCtx.currentTime - x.length / audioCtx.sampleRate;
    if (cap.samples > MAX_TAKE_S * audioCtx.sampleRate) return;
    cap.chunks.push(new Float32Array(x));
    cap.samples += x.length;
  };
  sourceNode.connect(node);
  node.connect(audioCtx.destination); // outputs silence; needed for it to run
  capture = cap;
}

function stopCapture() {
  if (!capture) return null;
  const cap = capture;
  capture = null;
  try { sourceNode.disconnect(cap.node); } catch (_) {}
  try { cap.node.disconnect(); } catch (_) {}
  cap.node.onaudioprocess = null;
  return cap;
}

// Cut the sung part out of the capture: lane time 0 is the start of singing.
function makeTake(cap, r) {
  if (!cap || cap.t0 == null || !cap.samples) return null;
  const sr = audioCtx.sampleRate;
  const all = new Float32Array(cap.samples);
  let k = 0;
  cap.chunks.forEach((c) => { all.set(c, k); k += c.length; });
  const offset = Math.round((r.t0Sing - cap.t0) * sr);
  const from = clamp(offset, 0, all.length);
  const len = Math.min(all.length - from, Math.round((r.singDur + 0.3) * sr));
  if (len < sr * 0.3) return null;
  const buffer = audioCtx.createBuffer(1, len, sr);
  buffer.copyToChannel(all.subarray(from, from + len), 0);
  return { buffer, lead: (from - offset) / sr, run: r };
}

function playTake() {
  if (takePlay) { stopTake(); return; }
  if (!take) return;
  ensureCtx();
  const src = audioCtx.createBufferSource();
  src.buffer = take.buffer;
  // A touch of gain: mic recordings are usually quiet next to the reference.
  const g = audioCtx.createGain();
  g.gain.value = 1.6;
  src.connect(g).connect(audioCtx.destination);
  const t0 = audioCtx.currentTime + 0.05;
  src.start(t0);
  src.onended = () => { if (takePlay && takePlay.src === src) { takePlay = null; takeBtn.textContent = '▶ Play my take'; } };
  takePlay = { src, t0 };
  takeBtn.textContent = '■ Stop playback';
  ensureLoop();
}

function stopTake() {
  if (!takePlay) return;
  try { takePlay.src.stop(); } catch (_) {}
  takePlay = null;
  takeBtn.textContent = '▶ Play my take';
}

// ===========================================================================
// Running an exercise or a sing-back
// ===========================================================================
// opts.listen: play the pattern first; opts.voice: 'tone' (steady reference,
// easiest to match) or 'piano' (sing-back); opts.anyOctave.
async function startRun(plan, opts) {
  if (!(await ensureMic())) return;
  stopTake();
  const now = audioCtx.currentTime + 0.1;
  const tones = [];
  const ref = (midi, when, dur) => (opts.voice === 'piano' ? playPianoAt(midi, when, dur) : playTone(midi, when, dur));

  let listenDur = 0;
  if (opts.listen) {
    // Exercises with their own note lengths are previewed at those lengths, since
    // the rhythm is part of the exercise; the rest get a quick even preview.
    const noteLen = plan.steps.length === 1 ? LISTEN_SUSTAIN_S : LISTEN_NOTE_S;
    plan.listenSteps = plan.varied
      ? plan.steps.map((s) => ({ start: s.start, end: s.end }))
      : plan.steps.map((s, i) => ({ start: i * noteLen, end: (i + 1) * noteLen }));
    plan.listenSteps.forEach((ls, i) =>
      tones.push(ref(plan.steps[i].midi, now + ls.start, (ls.end - ls.start) * 0.92)));
    listenDur = plan.listenSteps[plan.listenSteps.length - 1].end;
  } else {
    plan.listenSteps = null;
  }
  // Starting pitch again just before singing, as a cue.
  const cueAt = now + listenDur + COUNT_IN_S - 0.45;
  tones.push(ref(plan.steps[0].midi, cueAt, opts.voice === 'piano' ? 0.4 : 0.3));

  run = {
    ...plan,
    kind: opts.kind,
    anyOctave: !!opts.anyOctave,
    t0Listen: now,
    listenDur,
    t0Sing: now + listenDur + COUNT_IN_S,
    frames: [],
    tones,
    result: null,
  };
  resultCard.hidden = true;
  startCapture();
  setRunButtons(true);
  setStatus(listenDur ? 'Listen to the pattern…' : 'Get ready…');
  ensureLoop();
}

function abortRun(message) {
  if (!run || run.result) return;
  run.tones.forEach((o) => { try { o.stop(); } catch (_) {} });
  stopCapture();
  const kind = run.kind;
  run = null;
  setRunButtons(false);
  setStatus(message || 'Stopped. Nothing was scored.');
  if (kind === 'singback') sb.plan && drawLane();
}

function finishRun() {
  run.result = scoreRun(run);
  saveResult(run, run.result);
  take = makeTake(stopCapture(), run);
  setRunButtons(false);
  showResult(run.result);
  renderHistory();
  Practice.log('train');
  if (run.kind === 'singback') {
    countStep('singback');
    setStatus(`Done: ${run.result.score}/100. Press Play melody to compare, Sing to try again, or New melody.`);
  } else {
    countStep('exercises');
    setStatus(`Done — ${run.ex.name} on ${noteName(run.root)}: ${run.result.score}/100. Press Start to go again.`);
  }
}

function setRunButtons(running) {
  runBtn.textContent = running ? '■ Stop' : '● Start exercise';
  runBtn.classList.toggle('recording', running);
  const sing = $('sbSingBtn');
  sing.textContent = running ? '■ Stop' : '● Sing';
  sing.classList.toggle('recording', running);
  if (!running) sing.disabled = !pianoBuilt();
  [exerciseSelect, rootSelect, listenBox, anyOctaveBox, $('sbNewBtn'), $('sbPlayBtn'), $('sbAnyOctave')].forEach((el) => (el.disabled = running));
  if (!running) $('sbPlayBtn').disabled = $('sbNewBtn').disabled = !pianoBuilt();
  document.querySelectorAll('#trainModes button').forEach((b) => (b.disabled = running));
}

function phaseOf(r) {
  if (!r || !audioCtx) return 'idle';
  if (r.result) return 'done';
  const t = audioCtx.currentTime;
  if (t < r.t0Listen + r.listenDur) return 'listen';
  if (t < r.t0Sing) return 'countin';
  return 'sing';
}

function tickRun() {
  const phase = phaseOf(run);
  if (phase === 'sing') {
    const t = audioCtx.currentTime - run.t0Sing;
    if (t >= run.singDur) {
      finishRun();
    } else {
      run.frames.push({ t, hz: live.hz });
      if (run.frames.length === 1) setStatus('Sing!');
    }
  } else if (phase === 'countin' && statusText.textContent !== 'Get ready…') {
    setStatus('Get ready…');
  }
  return phaseOf(run);
}

// ===========================================================================
// Scoring
// ===========================================================================
function scoreRun(r) {
  const perStep = r.steps.map((s) => ({ midi: s.midi, total: 0, voiced: 0, inTune: 0, accSum: 0, cents: [] }));

  for (const f of r.frames) {
    const i = r.steps.findIndex((s) => f.t >= s.start && f.t < s.end);
    if (i < 0) continue;
    const s = r.steps[i];
    if (f.t < s.start + Math.min(GRACE_S, (s.end - s.start) / 3)) continue;
    const p = perStep[i];
    p.total++;
    if (!f.hz) continue;
    const c = centsFrom(f.hz, s.midi, r.anyOctave);
    p.voiced++;
    p.cents.push(c);
    p.accSum += clamp01(1 - (Math.abs(c) - GOOD_CENTS) / (ZERO_CENTS - GOOD_CENTS));
    if (Math.abs(c) <= IN_TUNE_CENTS) p.inTune++;
  }

  let accW = 0, stabW = 0, voicedAll = 0, totalAll = 0, inTuneAll = 0, centsSum = 0;
  for (const p of perStep) {
    p.accuracy = p.voiced ? p.accSum / p.voiced : 0;
    p.mean = p.voiced ? p.cents.reduce((a, b) => a + b, 0) / p.voiced : 0;
    const sd = p.voiced > 1
      ? Math.sqrt(p.cents.reduce((a, c) => a + (c - p.mean) ** 2, 0) / (p.voiced - 1))
      : STAB_ZERO_SD;
    p.sd = sd;
    p.stability = clamp01(1 - (sd - STAB_GOOD_SD) / (STAB_ZERO_SD - STAB_GOOD_SD));
    p.coverage = p.total ? p.voiced / p.total : 0;
    // A per-note score for sing-back, where the question is "did you get this
    // note": pitch accuracy over what was sung, a little credit for holding it
    // steady, scaled by coverage. A wrong note scores 0 however steady it was.
    p.score = Math.round(100 * p.coverage * p.accuracy * (0.75 + 0.25 * p.stability));
    accW += p.accuracy * p.voiced;
    stabW += p.stability * p.voiced;
    voicedAll += p.voiced;
    totalAll += p.total;
    inTuneAll += p.inTune;
    centsSum += p.mean * p.voiced;
  }

  const accuracy = voicedAll ? accW / voicedAll : 0;
  const stability = voicedAll ? stabW / voicedAll : 0;
  const coverage = totalAll ? voicedAll / totalAll : 0;
  // Accuracy and stability only count for what was sung; coverage then scales
  // how much of the exercise that was.
  const score = Math.round(100 * (0.5 * accuracy * coverage + 0.25 * stability * coverage + 0.25 * coverage));

  return {
    score,
    accuracy: Math.round(accuracy * 100),
    stability: Math.round(stability * 100),
    coverage: Math.round(coverage * 100),
    inTune: totalAll ? Math.round((inTuneAll / totalAll) * 100) : 0,
    meanOffset: voicedAll ? Math.round(centsSum / voicedAll) : 0,
    steps: perStep.map((p) => ({
      midi: p.midi,
      mean: Math.round(p.mean),
      sd: Math.round(p.sd),
      voiced: p.voiced > 0,
      accuracy: Math.round(p.accuracy * 100),
      score: p.score,
    })),
  };
}

function gradeFor(score) {
  if (score >= 90) return 'Excellent';
  if (score >= 75) return 'Good';
  if (score >= 60) return 'Fair';
  if (score >= 40) return 'Getting there';
  return 'Keep practising';
}

function tipFor(res) {
  const tips = [];
  if (res.coverage < 70) tips.push('Sing through the whole of each note — a lot of it was silent or unclear.');
  if (Math.abs(res.meanOffset) >= 8)
    tips.push(`On average you were ${Math.abs(res.meanOffset)}¢ ${res.meanOffset < 0 ? 'flat' : 'sharp'}.`);
  if (res.stability < 60) tips.push('Pitch wavered while holding notes — focus on steady breath support.');
  const worst = res.steps.filter((s) => s.voiced).sort((a, b) => a.accuracy - b.accuracy)[0];
  if (worst && worst.accuracy < 60)
    tips.push(`Hardest note: ${noteName(worst.midi)} (${worst.mean >= 0 ? '+' : ''}${worst.mean}¢).`);
  return tips.length ? tips.join(' ') : 'Clean run. Try a higher root or a harder exercise.';
}

function colorForCents(c) {
  const a = Math.abs(c);
  if (a <= GOOD_CENTS) return '#66bb6a';
  if (a <= IN_TUNE_CENTS) return '#ffca28';
  return '#ef5350';
}
const colorForScore = (s) => (s >= 75 ? '#66bb6a' : s >= 50 ? '#ffca28' : '#ef5350');

function showResult(res) {
  resultCard.hidden = false;
  $('scoreValue').textContent = res.score;
  $('scoreValue').style.color = colorForScore(res.score);
  $('scoreGrade').textContent = gradeFor(res.score);
  const metrics = [
    ['Accuracy', `${res.accuracy}`],
    ['Stability', `${res.stability}`],
    ['Coverage', `${res.coverage}%`],
    ['In tune (±25¢)', `${res.inTune}%`],
    ['Avg offset', `${res.meanOffset >= 0 ? '+' : ''}${res.meanOffset}¢`],
  ];
  $('metricGrid').innerHTML = metrics
    .map(([l, v]) => `<div class="metric"><div class="mLabel">${l}</div><div class="mValue">${v}</div></div>`)
    .join('');
  // Sing-back shows a score per note (the point is which notes you got), exercises the offset.
  const perNote = run && run.kind === 'singback';
  $('noteChips').innerHTML = res.steps
    .map((s) => {
      const off = s.voiced ? `${s.mean >= 0 ? '+' : ''}${s.mean}¢` : '—';
      const col = s.voiced ? (perNote ? colorForScore(s.score) : colorForCents(s.mean)) : '#5c6675';
      const label = perNote ? `${s.voiced ? s.score : 0} <small>${off}</small>` : off;
      return `<span class="chip${perNote ? ' big' : ''}" style="border-left-color:${col}">${noteName(s.midi)} ${label}</span>`;
    })
    .join('');
  $('tipText').textContent = tipFor(res);
  takeBtn.hidden = !take;
  takeBtn.textContent = '▶ Play my take';
}

// ===========================================================================
// History
// ===========================================================================
function loadHistory() {
  try { return JSON.parse(localStorage.getItem(HISTORY_KEY)) || []; } catch (_) { return []; }
}

function saveResult(r, res) {
  const h = loadHistory();
  h.push({
    exercise: r.ex.id,
    root: r.root,
    anyOctave: r.anyOctave,
    date: new Date().toISOString(),
    score: res.score,
    accuracy: res.accuracy,
    stability: res.stability,
    coverage: res.coverage,
    inTune: res.inTune,
    meanOffset: res.meanOffset,
  });
  localStorage.setItem(HISTORY_KEY, JSON.stringify(h.slice(-1000)));
}

const historyExercise = () => (mode === 'singback' ? SINGBACK_EX : currentExercise());

function renderHistory() {
  const ex = historyExercise();
  $('historyExName').textContent = `· ${ex.name}`;
  $('clearHistoryBtn').textContent = mode === 'singback' ? 'Clear sing-back history' : 'Clear this exercise’s history';
  const rows = loadHistory().filter((h) => h.exercise === ex.id);
  const stats = $('historyStats');
  if (!rows.length) {
    stats.textContent = 'No sessions yet.';
  } else {
    const best = Math.max(...rows.map((r) => r.score));
    const last5 = rows.slice(-5);
    const avg5 = Math.round(last5.reduce((a, r) => a + r.score, 0) / last5.length);
    stats.innerHTML = `Sessions <b>${rows.length}</b> · Best <b>${best}</b> · Last <b>${rows[rows.length - 1].score}</b> · Avg of last ${last5.length} <b>${avg5}</b>`;
  }
  drawHistoryChart(rows.slice(-30));
}

function drawHistoryChart(rows) {
  const dpr = fitCanvas(historyCanvas);
  const w = historyCanvas.width, h = historyCanvas.height;
  hctx.clearRect(0, 0, w, h);
  const padL = 22 * dpr, padR = 6 * dpr, padT = 6 * dpr, padB = 6 * dpr;
  const pw = w - padL - padR, ph = h - padT - padB;
  const y = (v) => padT + (1 - v / 100) * ph;

  hctx.font = `${9 * dpr}px -apple-system, sans-serif`;
  hctx.textAlign = 'right';
  hctx.textBaseline = 'middle';
  for (const v of [0, 50, 100]) {
    hctx.strokeStyle = 'rgba(255,255,255,0.07)';
    hctx.lineWidth = dpr;
    hctx.beginPath();
    hctx.moveTo(padL, y(v));
    hctx.lineTo(w - padR, y(v));
    hctx.stroke();
    hctx.fillStyle = '#5c6675';
    hctx.fillText(String(v), padL - 4 * dpr, y(v));
  }
  if (!rows.length) return;

  const x = (i) => padL + (rows.length === 1 ? pw / 2 : (i / (rows.length - 1)) * pw);
  hctx.strokeStyle = '#4fc3f7';
  hctx.lineWidth = 1.5 * dpr;
  hctx.beginPath();
  rows.forEach((r, i) => (i ? hctx.lineTo(x(i), y(r.score)) : hctx.moveTo(x(i), y(r.score))));
  hctx.stroke();
  hctx.fillStyle = '#4fc3f7';
  rows.forEach((r, i) => {
    hctx.beginPath();
    hctx.arc(x(i), y(r.score), (i === rows.length - 1 ? 3 : 1.8) * dpr, 0, Math.PI * 2);
    hctx.fill();
  });
}

// ===========================================================================
// Sing back a melody
// ===========================================================================
const MAJOR = [0, 2, 4, 5, 7, 9, 11];
const degreeToSemis = (d) => Math.floor(d / 7) * 12 + MAJOR[((d % 7) + 7) % 7];
const sb = { plan: null, preview: null };   // preview: { t0 (piano time), handles }

// A short phrase in a major key: mostly steps, a few small leaps, ending on a
// stable note, at a walking pace with the last note held. Pitched to fit the
// singer's range, or around the chosen root without one.
function makeMelody() {
  const n = randInt(4, 6);
  const degs = [weighted([[0, 3], [2, 2], [4, 2]])];
  for (let i = 1; i < n; i++) {
    const prev = degs[i - 1];
    let d = prev + weighted([[1, 30], [-1, 30], [2, 11], [-2, 11], [0, 6], [3, 3], [-3, 3]]);
    if (d < -3 || d > 9) d = prev - Math.sign(d - prev || 1);
    degs.push(d);
  }
  // Land on do, mi or sol if one is within a step or a third of the previous note.
  const prev = degs[n - 2];
  const homes = [0, 2, 4, 7, -3].filter((h) => Math.abs(h - prev) <= 2 && h !== prev);
  if (homes.length) degs[n - 1] = homes.sort((a, b) => Math.abs(a - degs[n - 1]) - Math.abs(b - degs[n - 1]))[0];
  const semis = degs.map(degreeToSemis);
  const lo = Math.min(...semis), hi = Math.max(...semis);

  let tonic;
  const r = voiceRange();
  if (r) {
    // Any key that keeps the whole phrase a semitone inside the range, at random.
    const min = r.low + 1 - lo, max = r.high - 1 - hi;
    tonic = min <= max ? randInt(min, max) : Practice.rootFor(hi - lo, 0) - lo;
  } else {
    const base = resolveRoot();
    tonic = base + randInt(-2, 3);
  }

  const beat = 0.6;
  let t = 0;
  const steps = semis.map((s, i) => {
    const beats = i === n - 1 ? weighted([[2, 2], [3, 1]]) : weighted([[1, 6], [2, 2], [1.5, 1]]);
    const start = t;
    t += beats * beat;
    return { midi: tonic + s, start, end: t };
  });
  const key = NOTE_NAMES[((tonic % 12) + 12) % 12];
  return {
    ex: SINGBACK_EX,
    root: tonic,
    steps,
    singDur: t,
    varied: true,
    title: `Sing back · ${key} major · ${n} notes`,
  };
}

function newMelody(autoplay) {
  stopMelody();
  sb.plan = makeMelody();
  if (run && run.kind === 'singback' && run.result) { run = null; resultCard.hidden = true; }
  drawLane();
  if (autoplay) playMelody();
}

function playMelody() {
  if (!sb.plan) return;
  ensurePiano();
  Piano.when(() => {
    stopMelody();
    const t0 = Piano.now + 0.08;
    const handles = sb.plan.steps.map((s) => Piano.play(s.midi, t0 + s.start, (s.end - s.start) * 0.95, 0.34)).filter(Boolean);
    sb.preview = { t0, handles, end: t0 + sb.plan.singDur + 0.2 };
    setStatus('Listen… then press Sing and sing it back.');
    ensureLoop();
  });
}

function stopMelody() {
  if (!sb.preview) return;
  sb.preview.handles.forEach((h) => h.stop());
  sb.preview = null;
}

function startSingback() {
  if (!sb.plan) newMelody(false);
  stopMelody();
  ensurePiano();
  // The tap that pressed Sing also starts the piano's audio, if it wasn't yet.
  Piano.when(() => {
    if (run && !run.result) return;
    run = null;
    startRun(sb.plan, { kind: 'singback', listen: false, voice: 'piano', anyOctave: $('sbAnyOctave').checked });
  });
}

// ===========================================================================
// Sing an interval
// ===========================================================================
const INTERVALS = [
  [1, 'minor second'], [2, 'major second'], [3, 'minor third'], [4, 'major third'],
  [5, 'perfect fourth'], [6, 'tritone'], [7, 'perfect fifth'], [8, 'minor sixth'],
  [9, 'major sixth'], [10, 'minor seventh'], [11, 'major seventh'], [12, 'octave'],
];
// Common intervals come up more often than the awkward ones.
const INTERVAL_WEIGHTS = { 1: 3, 2: 4, 3: 4, 4: 4, 5: 4, 6: 1, 7: 4, 8: 2, 9: 3, 10: 2, 11: 1, 12: 3 };

const iv = { q: null, phase: 'idle', listenAt: 0, hold: makeHold(), right: 0, total: 0, reveal: [] };

function newQuestion() {
  const r = voiceRange();
  // Both notes must sit comfortably inside the range (or an octave above the root).
  const lo = r ? r.low + 1 : resolveRoot();
  const hi = r ? Math.max(r.high - 1, lo + 12) : resolveRoot() + 12;
  const dirPref = $('ivDir').value;
  for (let tries = 0; tries < 40; tries++) {
    const [semis, name] = weighted(INTERVALS.map((x) => [x, INTERVAL_WEIGHTS[x[0]]]));
    const dir = dirPref === 'both' ? (Math.random() < 0.6 ? 1 : -1) : dirPref === 'up' ? 1 : -1;
    const refs = [];
    for (let m = lo; m <= hi; m++) if (m + dir * semis >= lo && m + dir * semis <= hi) refs.push(m);
    if (!refs.length) continue;
    const ref = refs[randInt(0, refs.length - 1)];
    return { ref, semis, dir, name, target: ref + dir * semis };
  }
  return { ref: lo, semis: 7, dir: 1, name: 'perfect fifth', target: lo + 7 };
}

async function nextInterval() {
  ensurePiano();
  if (!(await ensureMic())) return;
  iv.reveal.forEach((h) => h && h.stop());
  iv.reveal = [];
  iv.q = newQuestion();
  iv.phase = 'ref';
  renderIntervalCard();
  Piano.when(() => playReference());
  $('ivNextBtn').textContent = '■ Skip';
  updatePianoButtons();
}

// Play the reference; listening starts once it has died away, so the piano
// itself isn't taken as the answer.
function playReference() {
  if (!iv.q) return;
  Piano.when(() => {
    Piano.play(iv.q.ref, Piano.now + 0.05, 1.1, 0.36);
    if (iv.phase === 'ref' || iv.phase === 'listen') {
      iv.phase = 'ref';
      iv.listenAt = audioCtx.currentTime + 1.6;
      iv.hold = makeHold();
      setStatus(`Listen to ${noteName(iv.q.ref)}…`);
      renderIntervalCard();
    }
  });
}

function tickIntervals() {
  if (!audioCtx) return;
  const t = audioCtx.currentTime;
  if (iv.phase === 'ref' && t >= iv.listenAt) {
    iv.phase = 'listen';
    iv.hold = makeHold();
    setStatus(`Now sing a ${iv.q.name} ${iv.q.dir > 0 ? 'above' : 'below'} and hold it.`);
  }
  if (iv.phase === 'listen') {
    feedHold(iv.hold, t, live.hz);
    if (holdFrac(iv.hold, IV_HOLD_S) >= 1) answerInterval(median(iv.hold.vals));
  }
  const bar = $('ivHold').firstElementChild;
  bar.style.width = `${Math.round((iv.phase === 'listen' ? holdFrac(iv.hold, IV_HOLD_S) : iv.phase === 'answered' ? 1 : 0) * 100)}%`;
}

function answerInterval(sungMidi) {
  const q = iv.q;
  const anyOct = $('ivAnyOctave').checked;
  let cents = (sungMidi - q.target) * 100;
  if (anyOct) cents = ((((cents + 600) % 1200) + 1200) % 1200) - 600;
  const ok = Math.abs(cents) <= IV_CORRECT_CENTS;
  q.sung = sungMidi;
  q.cents = cents;
  q.ok = ok;
  iv.total++;
  if (ok) iv.right++;
  iv.phase = 'answered';
  Practice.log('train');
  countStep('intervals');
  // Play the right answer: reference, target, then both together.
  const t = Piano.now + 0.35;
  iv.reveal = [
    Piano.play(q.ref, t, 0.7, 0.34), Piano.play(q.target, t + 0.75, 0.7, 0.34),
    Piano.play(q.ref, t + 1.6, 1.3, 0.28), Piano.play(q.target, t + 1.6, 1.3, 0.28),
  ];
  setStatus(ok ? 'Correct. Listen to the interval, then press Next.' : 'Not quite. Listen to the right interval, then press Next.');
  $('ivNextBtn').textContent = '● Next interval';
  renderIntervalCard();
}

// Abandon the current question (an answered one stays on screen).
function stopIntervals() {
  if (iv.phase === 'ref' || iv.phase === 'listen') { iv.phase = 'idle'; iv.q = null; }
  $('ivNextBtn').textContent = iv.total ? '● Next interval' : '● Start';
  renderIntervalCard();
  updatePianoButtons();
}

function renderIntervalCard() {
  const q = iv.q;
  $('ivScore').textContent = iv.total ? `${iv.right} / ${iv.total} right` : '';
  if (!q) {
    $('ivQuestion').textContent = 'Press Start for a question.';
    $('ivRef').textContent = voiceRange() ? '' : 'Tip: find your range first so the notes fit your voice.';
    $('ivResult').innerHTML = '';
    return;
  }
  $('ivQuestion').textContent = `Sing a ${q.name} ${q.dir > 0 ? 'above' : 'below'}`;
  $('ivRef').textContent = `Reference: ${noteName(q.ref)}`;
  if (iv.phase !== 'answered') { $('ivResult').innerHTML = ''; return; }
  const sung = Math.round(q.sung);
  const off = `${signed(q.cents)}¢ from ${noteName(q.target)}`;
  $('ivResult').innerHTML = q.ok
    ? `<span class="ivOk">Correct</span> <span class="ivDetail">You sang ${noteName(sung)}, ${off}.</span>`
    : `<span class="ivNo">Not quite</span> <span class="ivDetail">You sang ${noteName(sung)}, ${off}. The ${q.name} ${q.dir > 0 ? 'above' : 'below'} ${noteName(q.ref)} is ${noteName(q.target)}.</span>`;
}

// ===========================================================================
// Drone
// ===========================================================================
const DRONE_DEGREES = ['root', 'minor 2nd', 'major 2nd', 'minor 3rd', 'major 3rd', 'perfect 4th', 'tritone',
  'perfect 5th', 'minor 6th', 'major 6th', 'minor 7th', 'major 7th'];
const drone = { on: null, secs: 0, logged: false };

// A warm pad: a detuned pair of saws and a sine on the note, a soft sub-octave,
// and an optional fifth, all through a lowpass whose cutoff drifts slowly so the
// sound breathes. Fades in and out gently.
function startDrone() {
  ensureCtx();
  const ac = audioCtx;
  const now = ac.currentTime;
  const root = parseInt($('droneRoot').value, 10);
  const f = midiToHz(root);
  const master = ac.createGain();
  master.gain.value = 0;
  const lp = ac.createBiquadFilter();
  lp.type = 'lowpass';
  lp.Q.value = 0.6;
  lp.frequency.value = Math.min(2400, f * 5 + 300);
  const lfo = ac.createOscillator();
  const lfoGain = ac.createGain();
  lfo.frequency.value = 0.07;
  lfoGain.gain.value = lp.frequency.value * 0.25;
  lfo.connect(lfoGain).connect(lp.frequency);
  lp.connect(master).connect(ac.destination);

  const oscs = [];
  const voice = (ratio, type, detune, gain, bus) => {
    const o = ac.createOscillator();
    o.type = type;
    o.frequency.value = f * ratio;
    o.detune.value = detune;
    const g = ac.createGain();
    g.gain.value = gain;
    o.connect(g).connect(bus);
    oscs.push({ o, ratio });
  };
  const rootBus = ac.createGain();
  const fifthBus = ac.createGain();
  rootBus.connect(lp);
  fifthBus.connect(lp);
  fifthBus.gain.value = $('droneFifth').checked ? 1 : 0;
  voice(1, 'sawtooth', -7, 0.10, rootBus);
  voice(1, 'sawtooth', 7, 0.10, rootBus);
  voice(1, 'sine', 0, 0.30, rootBus);
  voice(0.5, 'sine', 0, 0.16, rootBus);
  voice(1.5, 'sawtooth', -5, 0.055, fifthBus);   // a pure 3:2 fifth: no beating
  voice(1.5, 'sawtooth', 6, 0.055, fifthBus);
  voice(1.5, 'sine', 0, 0.12, fifthBus);
  oscs.forEach(({ o }) => o.start(now));
  lfo.start(now);
  master.gain.setTargetAtTime(droneLevel(), now, 0.5);
  drone.on = { root, master, lp, lfoGain, lfo, oscs, fifthBus };
  drone.secs = 0;
  drone.logged = false;
  $('droneBtn').textContent = '■ Stop drone';
  $('droneBtn').classList.add('recording');
  setStatus(`Drone on ${noteName(root)}. Sing against it; the mic shows your pitch.`);
  ensureLoop();
  // The drone plays even if the mic is refused.
  ensureMic();
}

const droneLevel = () => Math.pow(parseInt($('droneVol').value, 10) / 100, 2) * 0.9;

function stopDrone() {
  if (!drone.on) return;
  const d = drone.on;
  drone.on = null;
  const now = audioCtx.currentTime;
  d.master.gain.cancelScheduledValues(now);
  d.master.gain.setValueAtTime(d.master.gain.value, now);
  d.master.gain.setTargetAtTime(0, now, 0.35);
  d.oscs.forEach(({ o }) => o.stop(now + 2));
  d.lfo.stop(now + 2);
  $('droneBtn').textContent = '● Start drone';
  $('droneBtn').classList.remove('recording');
  if (drone.secs >= 30 && !drone.logged) Practice.log('train');
  setStatus(`Drone stopped after ${formatTime(drone.secs)}.`);
}

function retuneDrone() {
  if (!drone.on) return;
  const root = parseInt($('droneRoot').value, 10);
  const f = midiToHz(root), now = audioCtx.currentTime;
  drone.on.root = root;
  drone.on.oscs.forEach(({ o, ratio }) => o.frequency.setTargetAtTime(f * ratio, now, 0.06));
  drone.on.lp.frequency.setTargetAtTime(Math.min(2400, f * 5 + 300), now, 0.1);
}

const formatTime = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

function tickDrone(dt) {
  if (!drone.on) return;
  drone.secs += dt;
  $('droneTime').textContent = formatTime(drone.secs);
  // A drone session counts as one finished item after a minute.
  if (!drone.logged && drone.secs >= 60) { drone.logged = true; Practice.log('train'); }
  countStep('drone', dt / 60);
}

// ===========================================================================
// Vocal range finder
// ===========================================================================
const rf = { phase: 'idle', low: null, high: null, hold: makeHold(), saved: false };

async function startRange(which) {
  if (!(await ensureMic())) return;
  rf.phase = which || (rf.low == null ? 'low' : rf.high == null ? 'high' : 'low');
  if (!which) { rf.low = rf.high = null; rf.phase = 'low'; }
  rf.hold = makeHold();
  rf.saved = false;
  renderRangeCard();
}

function tickRange() {
  if (rf.phase !== 'low' && rf.phase !== 'high') return;
  const t = audioCtx.currentTime;
  feedHold(rf.hold, t, live.hz);
  if (holdFrac(rf.hold, RANGE_HOLD_S) >= 1) {
    const note = Math.round(median(rf.hold.vals));
    rf.hold = makeHold();
    if (rf.phase === 'high' && rf.low != null && note <= rf.low + 2) {
      setStatus(`${noteName(note)} isn't above your lowest note (${noteName(rf.low)}). Slide up and hold a high note.`, true);
      return;
    }
    if (rf.phase === 'low' && rf.high != null && note >= rf.high - 2) {
      setStatus(`${noteName(note)} isn't below your highest note (${noteName(rf.high)}). Slide down and hold a low note.`, true);
      return;
    }
    rf[rf.phase] = note;
    rf.phase = rf.low == null ? 'low' : rf.high == null ? 'high' : 'done';
    renderRangeCard();
  }
  $('rangeHold').firstElementChild.style.width = `${Math.round(holdFrac(rf.hold, RANGE_HOLD_S) * 100)}%`;
}

function saveRange() {
  if (rf.low == null || rf.high == null) return;
  Practice.setRange(rf.low, rf.high);
  rf.saved = true;
  rf.phase = 'idle';
  Practice.log('train');
  countStep('range');
  renderRangeBadge();
  refreshRootOptions(true);
  nextPlan = null;
  setStatus(`Saved your range: ${rangeText(voiceRange())}. Exercises now pick a root that fits it.`);
  renderRangeCard();
}

function renderRangeCard() {
  // Before finding it again, the rows show the saved range (dimmed).
  const saved = voiceRange();
  const showNote = (el, v, sv) => {
    el.textContent = v != null ? noteName(v) : sv != null && rf.phase === 'idle' ? noteName(sv) : '–';
    el.classList.toggle('saved', v == null && sv != null && rf.phase === 'idle');
  };
  showNote($('rangeLowVal'), rf.low, saved && rf.high == null ? saved.low : null);
  showNote($('rangeHighVal'), rf.high, saved && rf.low == null ? saved.high : null);
  $('redoLowBtn').disabled = rf.low == null;
  $('redoHighBtn').disabled = rf.high == null;
  $('rangeLowRow').classList.toggle('active', rf.phase === 'low');
  $('rangeHighRow').classList.toggle('active', rf.phase === 'high');
  const listening = rf.phase === 'low' || rf.phase === 'high';
  const btn = $('rangeBtn');
  btn.classList.toggle('recording', listening);
  if (listening) btn.textContent = '■ Stop';
  else if (rf.phase === 'done') btn.textContent = 'Save range';
  else btn.textContent = rf.saved || voiceRange() ? '● Find it again' : '● Start';
  const prompts = {
    idle: rf.saved ? 'Saved. Press “Find it again” any time your voice changes.' : 'Press Start, then sing your lowest comfortable note and hold it.',
    low: 'Sing your lowest comfortable note (not a growl) and hold it steady.',
    high: 'Now your highest comfortable note (no straining) and hold it.',
    done: `Found ${noteName(rf.low)} to ${noteName(rf.high)}. Redo either, or save it.`,
  };
  $('rangePrompt').textContent = prompts[rf.phase];
  if (listening || rf.phase === 'done') setStatus(prompts[rf.phase]);
  const r = voiceRange();
  $('rangeSaved').textContent = r ? `Saved range: ${rangeText(r)} (${r.high - r.low} semitones)` : 'No range saved yet.';
  $('rangeHold').firstElementChild.style.width = '0%';
}

// ===========================================================================
// Drawing: the exercise lane (exercises, sing-back)
// ===========================================================================
function fitCanvas(c) {
  const dpr = window.devicePixelRatio || 1;
  const rect = c.getBoundingClientRect();
  const w = Math.max(1, Math.round(rect.width * dpr));
  const h = Math.max(1, Math.round(rect.height * dpr));
  if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
  return dpr;
}

function drawLane() {
  if (mode === 'exercises' || mode === 'singback') drawPlanLane();
  else drawScrollLane();
}

function lanePlan() {
  if (mode === 'singback') return run && run.kind === 'singback' ? run : sb.plan;
  return run && run.kind === 'exercise' ? run : upcomingPlan();
}

function drawPlanLane() {
  const dpr = fitCanvas(canvas);
  const w = canvas.width, h = canvas.height;
  ctx.fillStyle = '#0b0d12';
  ctx.fillRect(0, 0, w, h);

  const plan = lanePlan();
  if (!plan) return;
  const laneRun = plan === run ? run : null;
  const phase = phaseOf(laneRun);
  const midis = plan.steps.map((s) => s.midi);
  const lo = Math.min(...midis) - 3, hi = Math.max(...midis) + 3;
  const narrow = w / dpr < 480;
  const gutter = (narrow ? 40 : 56) * dpr, padT = 28 * dpr, padB = 26 * dpr, padR = (narrow ? 10 : 16) * dpr;
  const plotW = w - gutter - padR, plotH = h - padT - padB;
  if (plotW <= 0 || plotH <= 0) return;
  const Y = (m) => padT + ((hi - m) / (hi - lo)) * plotH;
  const X = (t) => gutter + (t / plan.singDur) * plotW;

  // Semitone grid.
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  const rowH = plotH / (hi - lo);
  for (let m = lo; m <= hi; m++) {
    const isC = m % 12 === 0;
    ctx.strokeStyle = isC ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,0.05)';
    ctx.lineWidth = dpr;
    ctx.beginPath();
    ctx.moveTo(gutter, Y(m));
    ctx.lineTo(gutter + plotW, Y(m));
    ctx.stroke();
    if (rowH < 9 * dpr && !midis.includes(m) && !isC) continue;
    ctx.fillStyle = midis.includes(m) ? 'rgba(255,255,255,0.85)' : 'rgba(255,255,255,0.4)';
    ctx.font = `${midis.includes(m) || isC ? 'bold ' : ''}${10 * dpr}px -apple-system, sans-serif`;
    ctx.fillText(noteName(m), gutter - 8 * dpr, Y(m));
  }

  // Time labels (thinned out for long melodies).
  ctx.fillStyle = '#7b8494';
  ctx.font = `${10 * dpr}px -apple-system, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  const every = Math.max(1, Math.ceil(plan.singDur / (plotW / (34 * dpr))));
  for (let s = 0; s <= Math.floor(plan.singDur); s += every) {
    ctx.fillText(`${s}s`, X(s), padT + plotH + 6 * dpr);
  }

  // Which bar is "active": the one being played in the listen pass or a piano
  // preview, or sung. activeFrac is how far through that note we are (0-1).
  const tNow = audioCtx ? audioCtx.currentTime : 0;
  let activeIdx = -1, activeFrac = 0;
  const progress = (spans, t) => {
    activeIdx = spans.findIndex((sp) => t >= sp.start && t < sp.end);
    if (activeIdx >= 0) {
      const sp = spans[activeIdx];
      activeFrac = (t - sp.start) / (sp.end - sp.start);
    }
  };
  if (phase === 'listen' && laneRun.listenSteps) progress(laneRun.listenSteps, tNow - laneRun.t0Listen);
  if (phase === 'sing') progress(plan.steps, tNow - laneRun.t0Sing);
  if (!laneRun && mode === 'singback' && sb.preview && window.Piano) progress(plan.steps, Piano.now - sb.preview.t0);
  const replaying = takePlay && take && take.run === laneRun;
  if (replaying) progress(plan.steps, take.lead + audioCtx.currentTime - takePlay.t0);

  // Target bars: ±IN_TUNE_CENTS band with a centre line.
  plan.steps.forEach((s, i) => {
    const x0 = X(s.start) + 2 * dpr, x1 = Math.max(X(s.start) + 4 * dpr, X(s.end) - 2 * dpr);
    const band = IN_TUNE_CENTS / 100;
    const active = i === activeIdx;
    ctx.fillStyle = active ? 'rgba(79,195,247,0.30)' : 'rgba(79,195,247,0.12)';
    ctx.fillRect(x0, Y(s.midi + band), x1 - x0, Y(s.midi - band) - Y(s.midi + band));
    if (active) {
      // Filling bar: grows left to right over the note's length.
      ctx.fillStyle = 'rgba(79,195,247,0.45)';
      ctx.fillRect(x0, Y(s.midi + band), (x1 - x0) * activeFrac, Y(s.midi - band) - Y(s.midi + band));
    }
    ctx.strokeStyle = active ? 'rgba(79,195,247,1)' : 'rgba(79,195,247,0.55)';
    ctx.lineWidth = 1.5 * dpr;
    ctx.beginPath();
    ctx.moveTo(x0, Y(s.midi));
    ctx.lineTo(x1, Y(s.midi));
    ctx.stroke();
    if (x1 - x0 > 14 * dpr || plan.steps.length < 20) {
      ctx.fillStyle = active ? '#4fc3f7' : 'rgba(79,195,247,0.7)';
      ctx.font = `bold ${10 * dpr}px -apple-system, sans-serif`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.fillText(noteName(s.midi), x0 + 2 * dpr, Y(s.midi + band) - 3 * dpr);
    }
  });

  // Sung trace, coloured by distance from the target at that moment.
  if (laneRun && laneRun.frames.length) {
    ctx.lineWidth = 2.5 * dpr;
    ctx.lineCap = 'round';
    let prev = null;
    for (const f of laneRun.frames) {
      const s = stepAt(plan, f.t);
      if (!f.hz || !s) { prev = null; continue; }
      const c = centsFrom(f.hz, s.midi, laneRun.anyOctave);
      const m = Math.min(hi, Math.max(lo, s.midi + c / 100));
      const pt = { x: X(f.t), y: Y(m), c };
      if (prev && pt.x - prev.x < 12 * dpr) {
        ctx.strokeStyle = colorForCents((c + prev.c) / 2);
        ctx.beginPath();
        ctx.moveTo(prev.x, prev.y);
        ctx.lineTo(pt.x, pt.y);
        ctx.stroke();
      }
      prev = pt;
    }
  }

  // Playhead: while singing, or while your take plays back.
  let headT = null;
  if (phase === 'sing') headT = tNow - laneRun.t0Sing;
  if (replaying) headT = take.lead + audioCtx.currentTime - takePlay.t0;
  if (headT != null && headT >= 0 && headT <= plan.singDur) {
    const px = X(headT);
    ctx.strokeStyle = replaying ? '#ffca28' : '#ffffff';
    ctx.lineWidth = 1.5 * dpr;
    ctx.beginPath();
    ctx.moveTo(px, padT);
    ctx.lineTo(px, padT + plotH);
    ctx.stroke();
  }

  // Header line inside the canvas.
  ctx.fillStyle = '#d9dee6';
  ctx.font = `bold ${12 * dpr}px -apple-system, sans-serif`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  const header = plan.title || `${plan.ex.name} · root ${noteName(plan.root)} · ${plan.ex.desc}`;
  ctx.fillText(fitText(header, w - gutter - padR), gutter, padT / 2);

  // Phase overlay.
  let overlay = null;
  if (phase === 'listen') overlay = 'Listen…';
  if (phase === 'countin') overlay = `Sing in ${Math.max(0, laneRun.t0Sing - tNow).toFixed(1)}`;
  if (phase === 'idle' && !analyser && mode === 'exercises') overlay = 'Press “Start exercise”';
  if (phase === 'idle' && !analyser && mode === 'singback' && !sb.preview) overlay = 'Play the melody, then press “Sing”';
  if (overlay) drawOverlay(overlay, gutter, padT, plotW, plotH, dpr);
}

function drawOverlay(text, x, y, w, h, dpr) {
  ctx.fillStyle = 'rgba(11,13,18,0.6)';
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = '#d9dee6';
  const size = Math.min(22, Math.max(14, w / dpr / 16));
  ctx.font = `bold ${size * dpr}px -apple-system, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(fitText(text, w - 16 * dpr), x + w / 2, y + h / 2);
}

// Shorten text with an ellipsis to fit the current font in maxW pixels.
function fitText(text, maxW) {
  if (ctx.measureText(text).width <= maxW) return text;
  let s = text;
  while (s.length > 4 && ctx.measureText(s + '…').width > maxW) s = s.slice(0, -1);
  return s + '…';
}

// ===========================================================================
// Drawing: the scrolling lane (intervals, drone, range)
// ===========================================================================
// The last few seconds of pitch scroll right to left, over a semitone grid with
// reference lines (drone notes, the interval's notes, your range's ends).
const view = { lo: 45, hi: 69 };

function scrollConfig() {
  const marks = [];
  let title = '', overlay = null, colorOf = (hz) => colorForCents((hzToMidi(hz) - Math.round(hzToMidi(hz))) * 100);
  let minSpan = 18, fixed = null;
  const r = voiceRange();
  if (mode === 'drone') {
    const root = drone.on ? drone.on.root : parseInt($('droneRoot').value, 10);
    const lo = r ? Math.min(r.low, root) - 2 : root - 5;
    const hi = r ? Math.max(r.high, root + 12) + 2 : root + 19;
    for (let m = root - 24; m <= hi + 12; m += 12) {
      marks.push({ midi: m, label: noteName(m), color: '#8a8cf7', strong: true });
      if ($('droneFifth').checked) marks.push({ midi: m + 7, label: noteName(m + 7), color: 'rgba(138,140,247,0.55)' });
    }
    fixed = [lo, hi];
    title = drone.on ? `Drone · ${noteName(root)}${$('droneFifth').checked ? ' + fifth' : ''}` : 'Drone · press Start drone';
    if (!drone.on) overlay = 'Press “Start drone”';
  } else if (mode === 'intervals') {
    const q = iv.q;
    if (q) {
      marks.push({ midi: q.ref, label: `Reference ${noteName(q.ref)}`, color: '#8a8cf7', strong: true });
      if (iv.phase === 'answered') marks.push({ midi: q.target, label: `Target ${noteName(q.target)}`, color: '#66bb6a', strong: true });
      title = `Sing a ${q.name} ${q.dir > 0 ? 'above' : 'below'} ${noteName(q.ref)}`;
      // Don't give the answer away by colour before it's been sung.
      if (iv.phase !== 'answered') colorOf = () => '#4fc3f7';
      else colorOf = (hz) => colorForCents(centsFrom(hz, q.target, $('ivAnyOctave').checked));
      minSpan = 16;
    } else {
      title = 'Intervals';
      overlay = 'Press “Start” for a question';
    }
  } else if (mode === 'range') {
    if (rf.low != null) marks.push({ midi: rf.low, label: `Lowest ${noteName(rf.low)}`, color: '#66bb6a', strong: true });
    if (rf.high != null) marks.push({ midi: rf.high, label: `Highest ${noteName(rf.high)}`, color: '#66bb6a', strong: true });
    if (rf.low == null && rf.high == null && r) {
      marks.push({ midi: r.low, label: `Saved low ${noteName(r.low)}`, color: 'rgba(102,187,106,0.5)' });
      marks.push({ midi: r.high, label: `Saved high ${noteName(r.high)}`, color: 'rgba(102,187,106,0.5)' });
    }
    title = rf.phase === 'low' ? 'Lowest comfortable note: hold it' : rf.phase === 'high' ? 'Highest comfortable note: hold it'
      : rf.phase === 'done' ? `Found ${noteName(rf.low)}–${noteName(rf.high)}` : 'Vocal range';
    if (rf.phase === 'idle') overlay = r ? `Your range: ${rangeText(r)}` : 'Press “Start” to find your range';
    minSpan = 24;
  }
  return { marks, title, overlay, colorOf, minSpan, fixed };
}

function drawScrollLane() {
  const dpr = fitCanvas(canvas);
  const w = canvas.width, h = canvas.height;
  ctx.fillStyle = '#0b0d12';
  ctx.fillRect(0, 0, w, h);
  const cfg = scrollConfig();
  const narrow = w / dpr < 480;
  const gutter = (narrow ? 40 : 56) * dpr, padT = 28 * dpr, padB = 14 * dpr, padR = (narrow ? 10 : 16) * dpr;
  const plotW = w - gutter - padR, plotH = h - padT - padB;
  if (plotW <= 0 || plotH <= 0) return;
  const now = audioCtx ? audioCtx.currentTime : 0;

  // Vertical extent: fixed for the drone, otherwise follow the marks and the
  // recent pitch, eased so it doesn't jump around.
  const recent = trace.filter((f) => f.hz && f.t > now - SCROLL_WINDOW_S).map((f) => hzToMidi(f.hz));
  let lo, hi;
  if (cfg.fixed) {
    [lo, hi] = cfg.fixed;
    if (recent.length) { lo = Math.min(lo, Math.floor(Math.min(...recent)) - 1); hi = Math.max(hi, Math.ceil(Math.max(...recent)) + 1); }
  } else {
    const pts = recent.concat(cfg.marks.map((m) => m.midi));
    lo = pts.length ? Math.min(...pts) - 3 : view.lo;
    hi = pts.length ? Math.max(...pts) + 3 : view.hi;
    if (hi - lo < cfg.minSpan) { const c = (hi + lo) / 2; lo = c - cfg.minSpan / 2; hi = c + cfg.minSpan / 2; }
  }
  lo = clamp(lo, 24, 100); hi = clamp(hi, lo + 6, 108);
  // Snap when nothing is animating (no mic loop), otherwise glide.
  const ease = prefersReducedMotion || !analyser ? 1 : 0.12;
  view.lo += (lo - view.lo) * ease;
  view.hi += (hi - view.hi) * ease;
  const vLo = view.lo, vHi = view.hi;
  const Y = (m) => padT + ((vHi - m) / (vHi - vLo)) * plotH;
  const X = (t) => gutter + plotW * (1 - (now - t) / SCROLL_WINDOW_S);

  // Semitone grid, labelling as many notes as fit.
  const rowH = plotH / (vHi - vLo);
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (let m = Math.ceil(vLo); m <= Math.floor(vHi); m++) {
    const isC = m % 12 === 0;
    const natural = [0, 2, 4, 5, 7, 9, 11].includes(((m % 12) + 12) % 12);
    ctx.strokeStyle = isC ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,0.05)';
    ctx.lineWidth = dpr;
    ctx.beginPath();
    ctx.moveTo(gutter, Y(m));
    ctx.lineTo(gutter + plotW, Y(m));
    ctx.stroke();
    if (rowH >= 11 * dpr || (rowH >= 6 * dpr && natural) || isC) {
      ctx.fillStyle = isC ? 'rgba(255,255,255,0.7)' : 'rgba(255,255,255,0.4)';
      ctx.font = `${isC ? 'bold ' : ''}${10 * dpr}px -apple-system, sans-serif`;
      ctx.fillText(noteName(m), gutter - 8 * dpr, Y(m));
    }
  }

  // Reference lines.
  ctx.textAlign = 'left';
  ctx.textBaseline = 'bottom';
  for (const mk of cfg.marks) {
    if (mk.midi < vLo || mk.midi > vHi) continue;
    ctx.strokeStyle = mk.color;
    ctx.lineWidth = (mk.strong ? 2 : 1) * dpr;
    ctx.setLineDash(mk.strong ? [] : [5 * dpr, 4 * dpr]);
    ctx.beginPath();
    ctx.moveTo(gutter, Y(mk.midi));
    ctx.lineTo(gutter + plotW, Y(mk.midi));
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = mk.color;
    ctx.font = `bold ${10 * dpr}px -apple-system, sans-serif`;
    ctx.fillText(mk.label, gutter + 4 * dpr, Y(mk.midi) - 3 * dpr);
  }

  // Pitch trace.
  ctx.lineWidth = 2.5 * dpr;
  ctx.lineCap = 'round';
  let prev = null;
  for (const f of trace) {
    if (!f.hz || f.t < now - SCROLL_WINDOW_S) { prev = null; continue; }
    const m = hzToMidi(f.hz);
    const pt = { x: X(f.t), y: Y(clamp(m, vLo, vHi)), col: cfg.colorOf(f.hz) };
    if (prev && pt.x - prev.x < 12 * dpr) {
      ctx.strokeStyle = pt.col;
      ctx.beginPath();
      ctx.moveTo(prev.x, prev.y);
      ctx.lineTo(pt.x, pt.y);
      ctx.stroke();
    }
    prev = pt;
  }
  // The current pitch as a dot at the right edge.
  if (live.hz && analyser) {
    const m = hzToMidi(live.hz);
    ctx.fillStyle = cfg.colorOf(live.hz);
    ctx.beginPath();
    ctx.arc(gutter + plotW, Y(clamp(m, vLo, vHi)), 4.5 * dpr, 0, Math.PI * 2);
    ctx.fill();
  }

  // Hold progress across the top while a held note is being measured.
  const holdF = mode === 'range' && (rf.phase === 'low' || rf.phase === 'high') ? holdFrac(rf.hold, RANGE_HOLD_S)
    : mode === 'intervals' && iv.phase === 'listen' ? holdFrac(iv.hold, IV_HOLD_S) : 0;
  if (holdF > 0) {
    ctx.fillStyle = 'rgba(255,255,255,0.08)';
    ctx.fillRect(gutter, padT - 4 * dpr, plotW, 3 * dpr);
    const g = ctx.createLinearGradient(gutter, 0, gutter + plotW, 0);
    g.addColorStop(0, '#4fc3f7');
    g.addColorStop(1, '#8a8cf7');
    ctx.fillStyle = g;
    ctx.fillRect(gutter, padT - 4 * dpr, plotW * holdF, 3 * dpr);
  }

  ctx.fillStyle = '#d9dee6';
  ctx.font = `bold ${12 * dpr}px -apple-system, sans-serif`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(fitText(cfg.title, plotW), gutter, padT / 2 - 2 * dpr);

  if (cfg.overlay && !(mode === 'range' && analyser && rf.phase !== 'idle')) drawOverlay(cfg.overlay, gutter, padT, plotW, plotH, dpr);
  else if (!analyser && mode !== 'drone') drawOverlay('The mic starts when you press Start', gutter, padT, plotW, plotH, dpr);
}

const prefersReducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// ===========================================================================
// Live readout
// ===========================================================================
function updateLiveCard(phase) {
  let target = null, anyOct = false, targetLabel = '';
  if (phase === 'sing') { target = stepAt(run, audioCtx.currentTime - run.t0Sing); anyOct = run.anyOctave; }
  if (mode === 'intervals' && iv.phase === 'answered' && iv.q) { target = { midi: iv.q.target }; anyOct = $('ivAnyOctave').checked; }
  if (!live.hz) {
    liveNote.textContent = '–';
    liveHz.textContent = !analyser ? 'mic off' : live.db > VOICE_GATE_DB ? 'unclear pitch' : 'no pitch';
    needle.style.opacity = 0.3;
    needle.style.left = '50%';
  } else {
    const exact = hzToMidi(live.hz);
    const nearest = Math.round(exact);
    // Against the target while singing, otherwise against the nearest note.
    const cents = target ? centsFrom(live.hz, target.midi, anyOct) : (exact - nearest) * 100;
    liveNote.textContent = noteName(nearest);
    liveHz.textContent = `${live.hz.toFixed(1)} Hz · ${cents >= 0 ? '+' : ''}${Math.round(cents)}¢${target ? ' vs target' : ''}`;
    needle.style.opacity = 1;
    needle.style.left = `${50 + Math.max(-50, Math.min(50, cents))}%`;
    needle.style.background = colorForCents(cents);
    if (mode === 'drone' && drone.on) {
      const deg = ((nearest - drone.on.root) % 12 + 12) % 12;
      targetLabel = `Over ${NOTE_NAMES[drone.on.root % 12]}: ${DRONE_DEGREES[deg]}`;
    }
  }
  if (target && phase === 'sing') targetLabel = `Target: ${noteName(target.midi)}`;
  if (mode === 'intervals' && iv.phase === 'answered' && iv.q) targetLabel = `Target: ${noteName(iv.q.target)}`;
  if (mode === 'range' && (rf.phase === 'low' || rf.phase === 'high')) targetLabel = `Hold ${Math.round(holdFrac(rf.hold, RANGE_HOLD_S) * 100)}%`;
  liveTarget.textContent = targetLabel;
}

// ===========================================================================
// Main loop
// ===========================================================================
function ensureLoop() {
  if (!rafHandle) rafHandle = requestAnimationFrame(loop);
}

function loop() {
  rafHandle = null;
  const t = audioCtx ? audioCtx.currentTime : 0;
  const dt = lastFrameT ? Math.min(0.25, Math.max(0, t - lastFrameT)) : 0;
  lastFrameT = t;
  if (analyser) analyseFrame();

  const phase = audioCtx ? tickRun() : 'idle';
  if (mode === 'intervals') tickIntervals();
  if (mode === 'range' && analyser) tickRange();
  tickDrone(dt);
  if (sb.preview && window.Piano && Piano.now > sb.preview.end) sb.preview = null;

  updateLiveCard(phase);
  drawLane();
  // Counts as practice time while something is actually being sung or played.
  Practice.busy = !!((run && !run.result) || drone.on || iv.phase === 'ref' || iv.phase === 'listen'
    || rf.phase === 'low' || rf.phase === 'high' || takePlay || sb.preview);
  if (analyser || drone.on || sb.preview || takePlay) ensureLoop();
}

// ===========================================================================
// Modes
// ===========================================================================
const MODE_STATUS = {
  exercises: 'Pick an exercise and press “Start exercise”. Headphones help keep the reference tone out of the mic.',
  singback: 'Listen to the melody on the piano, then press Sing and sing it back.',
  intervals: 'A reference note plays, then you sing the interval asked for. Headphones help.',
  drone: 'Pick a note and start the drone, then sing scales against it.',
  range: 'Find your lowest and highest comfortable notes, so exercises fit your voice.',
};

// Stop whatever the current mode has running before switching.
function stopActivity() {
  if (run && !run.result) abortRun();
  stopTake();
  stopMelody();
  if (drone.on) stopDrone();
  if (iv.phase === 'ref' || iv.phase === 'listen') stopIntervals();
  if (rf.phase === 'low' || rf.phase === 'high') { rf.phase = rf.low != null && rf.high != null ? 'done' : 'idle'; renderRangeCard(); }
}

function setMode(m, { quiet } = {}) {
  if (!MODES.includes(m)) m = 'exercises';
  if (m !== mode) stopActivity();
  mode = m;
  document.body.dataset.trainMode = m;
  document.querySelectorAll('#trainModes button').forEach((b) => {
    b.setAttribute('aria-selected', String(b.dataset.mode === m));
    b.tabIndex = b.dataset.mode === m ? 0 : -1;
  });
  // On a phone the pills scroll sideways: keep the current one in view.
  const pill = document.querySelector(`#trainModes button[data-mode="${m}"]`);
  const bar = $('trainModes');
  if (bar.scrollWidth > bar.clientWidth) bar.scrollLeft = Math.max(0, pill.offsetLeft - bar.offsetLeft - (bar.clientWidth - pill.offsetWidth) / 2);
  document.querySelectorAll('.modeCtrls').forEach((el) => (el.hidden = el.dataset.mode !== m));
  document.querySelectorAll('#sidePanel .card[data-modes]').forEach((el) => {
    const show = el.dataset.modes.split(' ').includes(m);
    // The result card is shown only once there is a result for this mode.
    if (el === resultCard) el.hidden = !(show && run && run.result && run.kind === (m === 'singback' ? 'singback' : 'exercise'));
    else el.hidden = !show;
  });
  if (m === 'singback' || m === 'intervals') { ensurePiano(); updatePianoButtons(); }
  if (m === 'singback' && !sb.plan) newMelody(false);
  if (m === 'range') renderRangeCard();
  if (m === 'intervals') renderIntervalCard();
  if (!quiet) setStatus(MODE_STATUS[m]);
  renderHistory();
  // Keep the address in step, so a refresh or a shared link opens the same mode.
  const u = new URL(location.href);
  if (m === 'exercises') u.searchParams.delete('mode'); else { u.searchParams.set('mode', m); u.searchParams.delete('ex'); }
  history.replaceState(null, '', u);
  drawLane();
}

// The primary action of the current mode (Space bar, and the big button).
function primaryButton() {
  return { exercises: runBtn, singback: $('sbSingBtn'), intervals: $('ivNextBtn'), drone: $('droneBtn'), range: $('rangeBtn') }[mode];
}

// ===========================================================================
// Today plan steps (?step=&goal=)
// ===========================================================================
let stepMode = null, stepCount = 0, stepDone = false;
function countStep(m, n = 1) {
  if (!Practice.step || stepDone || m !== stepMode) return;
  stepCount += n;
  const goal = Practice.goal || STEP_GOALS[m];
  if (stepCount >= goal - 1e-9) {
    stepDone = true;
    const msg = { exercises: 'Exercise done.', singback: 'Melodies sung.', intervals: 'Intervals done.', drone: 'Drone practice done.', range: 'Range saved.' }[m];
    Practice.completeStep(undefined, msg);
  }
}

// ===========================================================================
// Wiring
// ===========================================================================
function setStatus(text, isError) {
  statusText.textContent = text;
  statusText.classList.toggle('error', !!isError);
}

function savePrefs() {
  localStorage.setItem(PREFS_KEY, JSON.stringify({
    exercise: exerciseSelect.value,
    root: rootSelect.value,
    listen: listenBox.checked,
    anyOctave: anyOctaveBox.checked,
    sbAnyOctave: $('sbAnyOctave').checked,
    ivAnyOctave: $('ivAnyOctave').checked,
    ivDir: $('ivDir').value,
    droneRoot: $('droneRoot').value,
    droneFifth: $('droneFifth').checked,
    droneVol: $('droneVol').value,
  }));
}

function init() {
  const spectroEx = loadSpectroExercise();
  if (spectroEx) exercises.push(spectroEx);
  exercises.forEach((ex) => {
    const o = document.createElement('option');
    o.value = ex.id;
    o.textContent = ex.name;
    exerciseSelect.appendChild(o);
  });
  for (let m = ROOT_LOW_MIDI; m <= ROOT_HIGH_MIDI; m++) {
    const o = document.createElement('option');
    o.value = String(m);
    o.textContent = `${noteName(m)} (${midiToHz(m).toFixed(0)} Hz)`;
    rootSelect.appendChild(o);
  }
  for (let m = 36; m <= 60; m++) {
    const o = document.createElement('option');
    o.value = String(m);
    o.textContent = noteName(m);
    $('droneRoot').appendChild(o);
  }

  let prefs = {};
  try { prefs = JSON.parse(localStorage.getItem(PREFS_KEY)) || {}; } catch (_) {}
  const params = new URLSearchParams(location.search);
  const exParam = params.get('ex');
  const wantEx = exercises.some((e) => e.id === exParam) ? exParam : prefs.exercise;
  exerciseSelect.value = exercises.some((e) => e.id === wantEx) ? wantEx : exercises[0].id;
  rootSelect.value = /^\d+$/.test(prefs.root || '') ? prefs.root : String(DEFAULT_ROOT);
  if (!rootSelect.value) rootSelect.value = String(DEFAULT_ROOT);
  // A deep-linked exercise starts on its default root; otherwise keep the saved choice.
  refreshRootOptions(!!exParam);
  if (!exParam && (prefs.root === 'auto' || prefs.root === 'orig') && [...rootSelect.options].some((o) => o.value === prefs.root)) rootSelect.value = prefs.root;
  if (typeof prefs.listen === 'boolean') listenBox.checked = prefs.listen;
  if (typeof prefs.anyOctave === 'boolean') anyOctaveBox.checked = prefs.anyOctave;
  if (typeof prefs.sbAnyOctave === 'boolean') $('sbAnyOctave').checked = prefs.sbAnyOctave;
  if (typeof prefs.ivAnyOctave === 'boolean') $('ivAnyOctave').checked = prefs.ivAnyOctave;
  if (['both', 'up', 'down'].includes(prefs.ivDir)) $('ivDir').value = prefs.ivDir;
  if (typeof prefs.droneFifth === 'boolean') $('droneFifth').checked = prefs.droneFifth;
  if (prefs.droneVol != null) $('droneVol').value = prefs.droneVol;
  const r = voiceRange();
  // The drone defaults to a note low in your range: scales then run up from it.
  const droneDefault = r ? clamp(r.low + 3, 36, 60) : DEFAULT_ROOT;
  $('droneRoot').value = /^\d+$/.test(prefs.droneRoot || '') ? prefs.droneRoot : String(droneDefault);

  // Picking an exercise picks its default root (auto, or the exercise's own note).
  exerciseSelect.addEventListener('change', () => refreshRootOptions(true));

  [exerciseSelect, rootSelect, listenBox, anyOctaveBox].forEach((el) =>
    el.addEventListener('change', () => {
      savePrefs();
      nextPlan = null;
      if (run && run.result && run.kind === 'exercise') { run = null; resultCard.hidden = true; stopTake(); }
      renderHistory();
      drawLane();
    })
  );
  ['sbAnyOctave', 'ivAnyOctave', 'ivDir', 'droneFifth', 'droneRoot'].forEach((id) => $(id).addEventListener('change', savePrefs));

  runBtn.addEventListener('click', () => {
    if (run && !run.result) abortRun();
    else startRun(upcomingPlanOnce(), { kind: 'exercise', listen: listenBox.checked, voice: 'tone', anyOctave: anyOctaveBox.checked });
  });

  // Mode pills.
  document.querySelectorAll('#trainModes button').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));
  $('trainModes').addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    const i = MODES.indexOf(mode) + (e.key === 'ArrowRight' ? 1 : -1);
    const next = MODES[(i + MODES.length) % MODES.length];
    setMode(next);
    document.querySelector(`#trainModes button[data-mode="${next}"]`).focus();
  });
  $('rangeBadge').addEventListener('click', () => setMode('range'));

  // Sing back.
  $('sbNewBtn').addEventListener('click', () => { ensurePiano(); newMelody(true); });
  $('sbPlayBtn').addEventListener('click', () => (sb.preview ? (stopMelody(), setStatus(MODE_STATUS.singback)) : playMelody()));
  $('sbSingBtn').addEventListener('click', () => {
    if (run && !run.result) abortRun();
    else startSingback();
  });

  // Intervals.
  $('ivNextBtn').addEventListener('click', () => {
    if (iv.phase === 'ref' || iv.phase === 'listen') { stopIntervals(); setStatus('Skipped.'); }
    else nextInterval();
  });
  $('ivReplayBtn').addEventListener('click', () => {
    if (!iv.q) return;
    if (iv.phase === 'answered') Piano.when(() => Piano.play(iv.q.ref, Piano.now + 0.05, 1.1, 0.36));
    else playReference();
  });

  // Drone.
  $('droneBtn').addEventListener('click', () => (drone.on ? stopDrone() : startDrone()));
  $('droneRoot').addEventListener('change', () => { retuneDrone(); drawLane(); });
  $('droneFifth').addEventListener('change', () => {
    if (drone.on) drone.on.fifthBus.gain.setTargetAtTime($('droneFifth').checked ? 1 : 0, audioCtx.currentTime, 0.2);
    drawLane();
  });
  $('droneVol').addEventListener('input', () => {
    if (drone.on) drone.on.master.gain.setTargetAtTime(droneLevel(), audioCtx.currentTime, 0.08);
  });
  $('droneVol').addEventListener('change', savePrefs);

  // Range.
  $('rangeBtn').addEventListener('click', () => {
    if (rf.phase === 'low' || rf.phase === 'high') {
      rf.phase = rf.low != null && rf.high != null ? 'done' : 'idle';
      renderRangeCard();
      setStatus('Stopped listening.');
    } else if (rf.phase === 'done') saveRange();
    else startRange();
  });
  $('redoLowBtn').addEventListener('click', () => { rf.low = null; startRange('low'); });
  $('redoHighBtn').addEventListener('click', () => { rf.high = null; startRange('high'); });

  // Record and compare.
  takeBtn.addEventListener('click', playTake);

  $('clearHistoryBtn').addEventListener('click', () => {
    const ex = historyExercise();
    localStorage.setItem(HISTORY_KEY, JSON.stringify(loadHistory().filter((h) => h.exercise !== ex.id)));
    renderHistory();
  });

  document.addEventListener('keydown', (e) => {
    const tag = e.target.tagName;
    if (e.code === 'Space' && tag !== 'SELECT' && tag !== 'INPUT' && tag !== 'BUTTON') {
      e.preventDefault();
      const b = primaryButton();
      if (b && !b.disabled) b.click();
    }
  });

  // A hidden tab stops requestAnimationFrame, which would leave holes in the run.
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) return;
    if (run && !run.result) abortRun('Stopped because the tab was hidden. Nothing was scored.');
    if (drone.on) stopDrone();
    if (iv.phase === 'ref' || iv.phase === 'listen') stopIntervals();
    if (rf.phase === 'low' || rf.phase === 'high') { rf.phase = rf.low != null && rf.high != null ? 'done' : 'idle'; renderRangeCard(); }
  });

  window.addEventListener('resize', () => { drawLane(); renderHistory(); });
  window.addEventListener('beforeunload', () => {
    if (stream) stream.getTracks().forEach((t) => t.stop());
    if (audioCtx) audioCtx.close();
  });

  renderRangeBadge();

  // Deep links: ?mode=… or ?ex=… (exercises), with &step=&goal= from Today.
  const modeParam = params.get('mode');
  const startMode = MODES.includes(modeParam) ? modeParam : 'exercises';
  if (Practice.step) stepMode = startMode;
  setMode(startMode);

  if (location.protocol === 'file:') {
    setStatus(
      'Opened from file:// — Chrome blocks microphone access there. Serve the folder ' +
      '(e.g. "python3 -m http.server 8000") and open http://localhost:8000/train.html.',
      true
    );
  }

  renderHistory();
  drawLane();
}

// The plan shown on screen is the one that runs; the next run gets a fresh one
// (new random lengths), built when it's next needed.
function upcomingPlanOnce() {
  const plan = upcomingPlan();
  nextPlan = null;
  return plan;
}

init();
