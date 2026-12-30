// ---------------------------------------------------------------------------
// Voice Training
//
// Each exercise is a sequence of target notes (semitones above a chosen root),
// each held for a fixed time. An optional "listen" pass plays the pattern on a
// reference tone, then a short count-in, then you sing it while the mic is
// pitch-tracked. Each sung frame is compared with the target note at that
// moment and the run is scored 0-100 from accuracy, stability and coverage.
// Results are kept in localStorage so progress can be tracked over time.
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

const HISTORY_KEY = 'voiceTraining.history.v1';
const PREFS_KEY = 'voiceTraining.prefs.v1';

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

// ----- State --------------------------------------------------------------------
let audioCtx = null, analyser = null, stream = null, sourceNode = null;
let timeBuf = null, yinBuf = null;
let rafHandle = null;
let run = null;        // the exercise in progress or last finished
let nextPlan = null;   // what the next run will be, shown before it starts
let live = { hz: 0, db: -100 };

// ===========================================================================
// Note helpers
// ===========================================================================
const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const noteName = (m) => NOTE_NAMES[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1);
const midiToHz = (m) => 440 * Math.pow(2, (m - 69) / 12);
const hzToMidi = (hz) => 69 + 12 * Math.log2(hz / 440);
const clamp01 = (v) => Math.min(1, Math.max(0, v));

function currentExercise() {
  return EXERCISES.find((e) => e.id === exerciseSelect.value) || EXERCISES[0];
}

// Lay an exercise out on a timeline starting at 0. Notes all last ex.dur, or
// a random length in ex.randomDur = [min, max] (rounded to 0.1 s), or the
// exercise's own length per note in ex.durs.
function buildPlan(ex, root) {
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
  if (!nextPlan) nextPlan = buildPlan(currentExercise(), parseInt(rootSelect.value, 10));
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
}

// ===========================================================================
// Mic + reference tone
// ===========================================================================
async function ensureMic() {
  if (audioCtx) return true;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    setStatus('This browser has no getUserMedia support.', true);
    return false;
  }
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
  audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  if (audioCtx.state === 'suspended') await audioCtx.resume();
  analyser = audioCtx.createAnalyser();
  analyser.fftSize = 4096;
  analyser.smoothingTimeConstant = 0;
  sourceNode = audioCtx.createMediaStreamSource(stream);
  sourceNode.connect(analyser);
  timeBuf = new Float32Array(analyser.fftSize);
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

// ===========================================================================
// Running an exercise
// ===========================================================================
async function startRun() {
  if (!(await ensureMic())) return;
  const plan = upcomingPlan();
  nextPlan = null; // the run after this one gets new lengths
  const now = audioCtx.currentTime + 0.1;
  const tones = [];

  let listenDur = 0;
  if (listenBox.checked) {
    // Exercises with their own note lengths are previewed at those lengths, since
    // the rhythm is part of the exercise; the rest get a quick even preview.
    const noteLen = plan.steps.length === 1 ? LISTEN_SUSTAIN_S : LISTEN_NOTE_S;
    plan.listenSteps = plan.varied
      ? plan.steps.map((s) => ({ start: s.start, end: s.end }))
      : plan.steps.map((s, i) => ({ start: i * noteLen, end: (i + 1) * noteLen }));
    plan.listenSteps.forEach((ls, i) =>
      tones.push(playTone(plan.steps[i].midi, now + ls.start, (ls.end - ls.start) * 0.92)));
    listenDur = plan.listenSteps[plan.listenSteps.length - 1].end;
  }
  // Starting pitch again just before singing, as a cue.
  const cueAt = now + listenDur + COUNT_IN_S - 0.45;
  tones.push(playTone(plan.steps[0].midi, cueAt, 0.3));

  run = {
    ...plan,
    anyOctave: anyOctaveBox.checked,
    t0Listen: now,
    listenDur,
    t0Sing: now + listenDur + COUNT_IN_S,
    frames: [],
    tones,
    result: null,
  };
  resultCard.hidden = true;
  runBtn.textContent = '■ Stop';
  runBtn.classList.add('recording');
  setControlsDisabled(true);
  setStatus(listenDur ? 'Listen to the pattern…' : 'Get ready…');
  if (!rafHandle) rafHandle = requestAnimationFrame(loop);
}

function abortRun(message) {
  if (!run || run.result) return;
  run.tones.forEach((o) => { try { o.stop(); } catch (_) {} });
  run = null;
  resetButton();
  setStatus(message || 'Stopped. Nothing was scored.');
}

function finishRun() {
  run.result = scoreRun(run);
  saveResult(run, run.result);
  resetButton();
  showResult(run.result);
  renderHistory();
  setStatus(`Done — ${run.ex.name} on ${noteName(run.root)}: ${run.result.score}/100. Press Start to go again.`);
}

function resetButton() {
  runBtn.textContent = '● Start exercise';
  runBtn.classList.remove('recording');
  setControlsDisabled(false);
}

function setControlsDisabled(dis) {
  [exerciseSelect, rootSelect, listenBox, anyOctaveBox].forEach((el) => (el.disabled = dis));
}

function phaseOf(r) {
  if (!r || !audioCtx) return 'idle';
  if (r.result) return 'done';
  const t = audioCtx.currentTime;
  if (t < r.t0Listen + r.listenDur) return 'listen';
  if (t < r.t0Sing) return 'countin';
  return 'sing';
}

function loop() {
  rafHandle = null;
  if (!audioCtx) return;
  analyseFrame();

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

  updateLiveCard(phase);
  drawLane();
  rafHandle = requestAnimationFrame(loop);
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
    if (f.t < s.start + GRACE_S) continue;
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

function showResult(res) {
  resultCard.hidden = false;
  $('scoreValue').textContent = res.score;
  $('scoreValue').style.color = res.score >= 75 ? '#66bb6a' : res.score >= 50 ? '#ffca28' : '#ef5350';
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
  $('noteChips').innerHTML = res.steps
    .map((s) => {
      const label = s.voiced ? `${s.mean >= 0 ? '+' : ''}${s.mean}¢` : '—';
      const col = s.voiced ? colorForCents(s.mean) : '#5c6675';
      return `<span class="chip" style="border-left-color:${col}">${noteName(s.midi)} ${label}</span>`;
    })
    .join('');
  $('tipText').textContent = tipFor(res);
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

function renderHistory() {
  const ex = currentExercise();
  $('historyExName').textContent = `· ${ex.name}`;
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
// Drawing the exercise lane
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
  const dpr = fitCanvas(canvas);
  const w = canvas.width, h = canvas.height;
  ctx.fillStyle = '#0b0d12';
  ctx.fillRect(0, 0, w, h);

  const plan = run || upcomingPlan();
  const phase = phaseOf(run);
  const midis = plan.steps.map((s) => s.midi);
  const lo = Math.min(...midis) - 3, hi = Math.max(...midis) + 3;
  const gutter = 56 * dpr, padT = 28 * dpr, padB = 26 * dpr, padR = 16 * dpr;
  const plotW = w - gutter - padR, plotH = h - padT - padB;
  if (plotW <= 0 || plotH <= 0) return;
  const Y = (m) => padT + ((hi - m) / (hi - lo)) * plotH;
  const X = (t) => gutter + (t / plan.singDur) * plotW;

  // Semitone grid.
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (let m = lo; m <= hi; m++) {
    const isC = m % 12 === 0;
    ctx.strokeStyle = isC ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,0.05)';
    ctx.lineWidth = dpr;
    ctx.beginPath();
    ctx.moveTo(gutter, Y(m));
    ctx.lineTo(gutter + plotW, Y(m));
    ctx.stroke();
    ctx.fillStyle = midis.includes(m) ? 'rgba(255,255,255,0.85)' : 'rgba(255,255,255,0.4)';
    ctx.font = `${midis.includes(m) || isC ? 'bold ' : ''}${10 * dpr}px -apple-system, sans-serif`;
    ctx.fillText(noteName(m), gutter - 8 * dpr, Y(m));
  }

  // Time labels.
  ctx.fillStyle = '#7b8494';
  ctx.font = `${10 * dpr}px -apple-system, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  for (let s = 0; s <= Math.floor(plan.singDur); s++) {
    ctx.fillText(`${s}s`, X(s), padT + plotH + 6 * dpr);
  }

  // Which bar is "active": the one being played in the listen pass, or sung.
  const tNow = audioCtx ? audioCtx.currentTime : 0;
  // activeFrac is how far through that note we are (0-1), for the filling bar.
  let activeIdx = -1, activeFrac = 0;
  const progress = (spans, t) => {
    activeIdx = spans.findIndex((sp) => t >= sp.start && t < sp.end);
    if (activeIdx >= 0) {
      const sp = spans[activeIdx];
      activeFrac = (t - sp.start) / (sp.end - sp.start);
    }
  };
  if (phase === 'listen' && run.listenSteps) progress(run.listenSteps, tNow - run.t0Listen);
  if (phase === 'sing') progress(plan.steps, tNow - run.t0Sing);

  // Target bars: ±IN_TUNE_CENTS band with a centre line.
  plan.steps.forEach((s, i) => {
    const x0 = X(s.start) + 2 * dpr, x1 = X(s.end) - 2 * dpr;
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
    ctx.fillStyle = active ? '#4fc3f7' : 'rgba(79,195,247,0.7)';
    ctx.font = `bold ${10 * dpr}px -apple-system, sans-serif`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillText(noteName(s.midi), x0 + 2 * dpr, Y(s.midi + band) - 3 * dpr);
  });

  // Sung trace, coloured by distance from the target at that moment.
  if (run && run.frames.length) {
    ctx.lineWidth = 2.5 * dpr;
    ctx.lineCap = 'round';
    let prev = null;
    for (const f of run.frames) {
      const s = stepAt(plan, f.t);
      if (!f.hz || !s) { prev = null; continue; }
      const c = centsFrom(f.hz, s.midi, run.anyOctave);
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

  // Playhead.
  if (phase === 'sing') {
    const px = X(tNow - run.t0Sing);
    ctx.strokeStyle = '#ffffff';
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
  ctx.fillText(`${plan.ex.name} · root ${noteName(plan.root)} · ${plan.ex.desc}`, gutter, padT / 2);

  // Phase overlay.
  let overlay = null;
  if (phase === 'listen') overlay = 'Listen…';
  if (phase === 'countin') overlay = `Sing in ${Math.max(0, run.t0Sing - tNow).toFixed(1)}`;
  if (phase === 'idle' && !audioCtx) overlay = 'Press “Start exercise”';
  if (overlay) {
    ctx.fillStyle = 'rgba(11,13,18,0.6)';
    ctx.fillRect(gutter, padT, plotW, plotH);
    ctx.fillStyle = '#d9dee6';
    ctx.font = `bold ${22 * dpr}px -apple-system, sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText(overlay, gutter + plotW / 2, padT + plotH / 2);
  }
}

// ===========================================================================
// Live readout
// ===========================================================================
function updateLiveCard(phase) {
  const target = phase === 'sing' ? stepAt(run, audioCtx.currentTime - run.t0Sing) : null;
  if (!live.hz) {
    liveNote.textContent = '–';
    liveHz.textContent = live.db > VOICE_GATE_DB ? 'unclear pitch' : 'no pitch';
    needle.style.opacity = 0.3;
    needle.style.left = '50%';
  } else {
    const exact = hzToMidi(live.hz);
    const nearest = Math.round(exact);
    // Against the target while singing, otherwise against the nearest note.
    const cents = target ? centsFrom(live.hz, target.midi, run.anyOctave) : (exact - nearest) * 100;
    liveNote.textContent = noteName(nearest);
    liveHz.textContent = `${live.hz.toFixed(1)} Hz · ${cents >= 0 ? '+' : ''}${Math.round(cents)}¢${target ? ' vs target' : ''}`;
    needle.style.opacity = 1;
    needle.style.left = `${50 + Math.max(-50, Math.min(50, cents))}%`;
    needle.style.background = colorForCents(cents);
  }
  liveTarget.textContent = target ? `Target: ${noteName(target.midi)}` : '';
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
  }));
}

function init() {
  EXERCISES.forEach((ex) => {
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
  let prefs = {};
  try { prefs = JSON.parse(localStorage.getItem(PREFS_KEY)) || {}; } catch (_) {}
  exerciseSelect.value = EXERCISES.some((e) => e.id === prefs.exercise) ? prefs.exercise : EXERCISES[0].id;
  rootSelect.value = prefs.root || String(DEFAULT_ROOT);
  if (!rootSelect.value) rootSelect.value = String(DEFAULT_ROOT);
  if (typeof prefs.listen === 'boolean') listenBox.checked = prefs.listen;
  if (typeof prefs.anyOctave === 'boolean') anyOctaveBox.checked = prefs.anyOctave;

  // Exercises written for a fixed note (e.g. C4 to G4) set the root when picked.
  exerciseSelect.addEventListener('change', () => {
    const ex = currentExercise();
    if (ex.root) rootSelect.value = String(ex.root);
  });

  [exerciseSelect, rootSelect, listenBox, anyOctaveBox].forEach((el) =>
    el.addEventListener('change', () => {
      savePrefs();
      nextPlan = null;
      if (run && run.result) { run = null; resultCard.hidden = true; }
      renderHistory();
      drawLane();
    })
  );

  runBtn.addEventListener('click', () => {
    if (run && !run.result) abortRun();
    else startRun();
  });

  $('clearHistoryBtn').addEventListener('click', () => {
    const ex = currentExercise();
    localStorage.setItem(HISTORY_KEY, JSON.stringify(loadHistory().filter((h) => h.exercise !== ex.id)));
    renderHistory();
  });

  document.addEventListener('keydown', (e) => {
    if (e.code === 'Space' && e.target.tagName !== 'SELECT') {
      e.preventDefault();
      runBtn.click();
    }
  });

  // A hidden tab stops requestAnimationFrame, which would leave holes in the run.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && run && !run.result) abortRun('Stopped because the tab was hidden. Nothing was scored.');
  });

  window.addEventListener('resize', () => { drawLane(); renderHistory(); });
  window.addEventListener('beforeunload', () => {
    if (stream) stream.getTracks().forEach((t) => t.stop());
    if (audioCtx) audioCtx.close();
  });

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

init();
