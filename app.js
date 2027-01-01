// ---------------------------------------------------------------------------
// Spectrogram Player
//
// The whole spectrogram is computed once (offline) right after a file loads,
// and rasterized into an off-screen canvas whose x-axis is time (1px/frame)
// and whose y-axis is already log-frequency-warped so it lines up with
// musical notes. During playback we only ever blit a window of that image
// onto the visible canvas (drawImage), so there is zero per-frame FFT work
// while the track is playing.
// ---------------------------------------------------------------------------

// ----- Analysis parameters --------------------------------------------------
const FFT_SIZE = 8192;          // large window -> good low-note frequency resolution
const HOP_SIZE = 2048;          // ~46ms/frame at 44.1kHz
const DISPLAY_ROWS = 512;       // vertical resolution of the precomputed image
const MIN_FREQ = 27.5;          // A0
const MAX_FREQ = 4186.01;       // C8
const DYNAMIC_RANGE_DB = 80;    // color floor below the loudest bin
const WINDOW_SECONDS = 10;      // total time span visible in the main view
const LABEL_GUTTER = 56;        // px reserved on the left for note labels
const TIME_AXIS_HEIGHT = 26;    // px reserved at the bottom for time labels

// ----- DOM references --------------------------------------------------------
const fileInput = document.getElementById('fileInput');
const fileNameEl = document.getElementById('fileName');
const playBtn = document.getElementById('playBtn');
const stopBtn = document.getElementById('stopBtn');
const timeDisplay = document.getElementById('timeDisplay');
const progressWrap = document.getElementById('progressWrap');
const progressBarInner = document.getElementById('progressBarInner');
const mainCanvas = document.getElementById('mainCanvas');
const overviewCanvas = document.getElementById('overviewCanvas');
const hint = document.getElementById('hint');
const mainCtx = mainCanvas.getContext('2d');
const overviewCtx = overviewCanvas.getContext('2d');

// ----- State ------------------------------------------------------------------
let audioEl = null;
let objectUrl = null;
let spectrogram = null; // { canvas, numFrames, frameDuration, duration, sampleRate }
let rafHandle = null;

// ===========================================================================
// FFT (iterative radix-2 Cooley-Tukey, in place)
// ===========================================================================
function fft(re, im) {
  const n = re.length;

  // bit-reversal permutation
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }

  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const ang = (-2 * Math.PI) / len;
    const wRe = Math.cos(ang), wIm = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let curRe = 1, curIm = 0;
      for (let k = 0; k < half; k++) {
        const uRe = re[i + k], uIm = im[i + k];
        const vRe = re[i + k + half] * curRe - im[i + k + half] * curIm;
        const vIm = re[i + k + half] * curIm + im[i + k + half] * curRe;
        re[i + k] = uRe + vRe;
        im[i + k] = uIm + vIm;
        re[i + k + half] = uRe - vRe;
        im[i + k + half] = uIm - vIm;
        const nextRe = curRe * wRe - curIm * wIm;
        const nextIm = curRe * wIm + curIm * wRe;
        curRe = nextRe;
        curIm = nextIm;
      }
    }
  }
}

const hannWindow = (() => {
  const w = new Float32Array(FFT_SIZE);
  for (let i = 0; i < FFT_SIZE; i++) {
    w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FFT_SIZE - 1));
  }
  return w;
})();

// ===========================================================================
// Frequency <-> row mapping (log scale, fixed regardless of audio)
// row 0 = top = MAX_FREQ, row DISPLAY_ROWS-1 = bottom = MIN_FREQ
// ===========================================================================
const LOG_MIN = Math.log2(MIN_FREQ);
const LOG_MAX = Math.log2(MAX_FREQ);

function freqForRowEdge(r) {
  // r in [0, DISPLAY_ROWS], fraction from the top
  const t = r / DISPLAY_ROWS;
  return Math.pow(2, LOG_MAX - t * (LOG_MAX - LOG_MIN));
}

function rowForFreq(f) {
  const clamped = Math.min(Math.max(f, MIN_FREQ), MAX_FREQ);
  const t = (LOG_MAX - Math.log2(clamped)) / (LOG_MAX - LOG_MIN);
  return t * DISPLAY_ROWS;
}

function midiToFreq(n) {
  return 440 * Math.pow(2, (n - 69) / 12);
}

const MIN_MIDI = Math.ceil(69 + 12 * Math.log2(MIN_FREQ / 440));
const MAX_MIDI = Math.floor(69 + 12 * Math.log2(MAX_FREQ / 440));
const MIDI_COUNT_RANGE = MAX_MIDI - MIN_MIDI + 1;

// Fixed row -> nearest-note mapping, used to find the loudest note at a
// given instant (independent of any loaded audio, since the freq/row
// mapping never changes).
const ROW_TO_MIDI = (() => {
  const arr = new Int16Array(DISPLAY_ROWS);
  for (let r = 0; r < DISPLAY_ROWS; r++) {
    const t = (r + 0.5) / DISPLAY_ROWS;
    const freq = Math.pow(2, LOG_MAX - t * (LOG_MAX - LOG_MIN));
    arr[r] = Math.round(69 + 12 * Math.log2(freq / 440));
  }
  return arr;
})();

const midiEnergySum = new Float32Array(MIDI_COUNT_RANGE);
const midiEnergyCount = new Int32Array(MIDI_COUNT_RANGE);

function loudestMidiAtFrame(dbData, frameIndex) {
  midiEnergySum.fill(0);
  midiEnergyCount.fill(0);
  const base = frameIndex * DISPLAY_ROWS;
  for (let r = 0; r < DISPLAY_ROWS; r++) {
    const idx = ROW_TO_MIDI[r] - MIN_MIDI;
    if (idx < 0 || idx >= MIDI_COUNT_RANGE) continue;
    midiEnergySum[idx] += dbData[base + r];
    midiEnergyCount[idx]++;
  }
  let bestIdx = -1, bestAvg = -Infinity;
  for (let i = 0; i < MIDI_COUNT_RANGE; i++) {
    if (midiEnergyCount[i] === 0) continue;
    const avg = midiEnergySum[i] / midiEnergyCount[i];
    if (avg > bestAvg) {
      bestAvg = avg;
      bestIdx = i;
    }
  }
  return bestIdx >= 0 ? MIN_MIDI + bestIdx : null;
}

// ===========================================================================
// Colormap (magma-ish), t in [0,1]
// ===========================================================================
const COLOR_STOPS = [
  [0.00, [0, 0, 4]],
  [0.13, [24, 15, 61]],
  [0.28, [68, 15, 118]],
  [0.42, [120, 28, 109]],
  [0.56, [165, 44, 96]],
  [0.70, [207, 68, 70]],
  [0.83, [237, 105, 37]],
  [0.92, [251, 155, 6]],
  [1.00, [252, 255, 164]],
];

function colormap(t) {
  t = Math.min(1, Math.max(0, t));
  for (let i = 0; i < COLOR_STOPS.length - 1; i++) {
    const [p0, c0] = COLOR_STOPS[i];
    const [p1, c1] = COLOR_STOPS[i + 1];
    if (t >= p0 && t <= p1) {
      const f = p1 === p0 ? 0 : (t - p0) / (p1 - p0);
      return [
        Math.round(c0[0] + (c1[0] - c0[0]) * f),
        Math.round(c0[1] + (c1[1] - c0[1]) * f),
        Math.round(c0[2] + (c1[2] - c0[2]) * f),
      ];
    }
  }
  return COLOR_STOPS[COLOR_STOPS.length - 1][1];
}

// ===========================================================================
// Offline analysis: decode -> STFT -> log-frequency resample -> colorize
// ===========================================================================
async function analyzeAudioBuffer(audioBuffer, onProgress) {
  const sampleRate = audioBuffer.sampleRate;
  const numChannels = audioBuffer.numberOfChannels;
  const length = audioBuffer.length;

  // mixdown to mono
  const mono = new Float32Array(length);
  for (let ch = 0; ch < numChannels; ch++) {
    const data = audioBuffer.getChannelData(ch);
    for (let i = 0; i < length; i++) mono[i] += data[i] / numChannels;
  }

  const numFrames = Math.max(1, Math.floor((length - FFT_SIZE) / HOP_SIZE) + 1);
  const binHz = sampleRate / FFT_SIZE;
  const numBins = FFT_SIZE / 2;

  // precompute [binStart, binEnd) per display row for averaging
  const rowBinRanges = new Array(DISPLAY_ROWS);
  for (let r = 0; r < DISPLAY_ROWS; r++) {
    const fHigh = freqForRowEdge(r);
    const fLow = freqForRowEdge(r + 1);
    let b0 = Math.floor(fLow / binHz);
    let b1 = Math.ceil(fHigh / binHz);
    b0 = Math.max(0, Math.min(numBins - 1, b0));
    b1 = Math.max(b0 + 1, Math.min(numBins, b1));
    rowBinRanges[r] = [b0, b1];
  }

  const dbData = new Float32Array(numFrames * DISPLAY_ROWS);
  const re = new Float32Array(FFT_SIZE);
  const im = new Float32Array(FFT_SIZE);
  let maxDb = -Infinity;

  const YIELD_EVERY = 40;
  for (let f = 0; f < numFrames; f++) {
    const offset = f * HOP_SIZE;
    for (let i = 0; i < FFT_SIZE; i++) {
      const sample = offset + i < length ? mono[offset + i] : 0;
      re[i] = sample * hannWindow[i];
      im[i] = 0;
    }
    fft(re, im);

    const rowBase = f * DISPLAY_ROWS;
    for (let r = 0; r < DISPLAY_ROWS; r++) {
      const [b0, b1] = rowBinRanges[r];
      let sum = 0;
      for (let b = b0; b < b1; b++) {
        const mag = Math.sqrt(re[b] * re[b] + im[b] * im[b]);
        sum += mag;
      }
      const avgMag = sum / (b1 - b0);
      const db = 20 * Math.log10(avgMag + 1e-9);
      dbData[rowBase + r] = db;
      if (db > maxDb) maxDb = db;
    }

    if (f % YIELD_EVERY === 0) {
      onProgress(f / numFrames);
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }
  onProgress(1);

  const floorDb = maxDb - DYNAMIC_RANGE_DB;
  const canvas = document.createElement('canvas');
  canvas.width = numFrames;
  canvas.height = DISPLAY_ROWS;
  const ctx = canvas.getContext('2d');
  const imgData = ctx.createImageData(numFrames, DISPLAY_ROWS);

  for (let f = 0; f < numFrames; f++) {
    const rowBase = f * DISPLAY_ROWS;
    for (let r = 0; r < DISPLAY_ROWS; r++) {
      const db = dbData[rowBase + r];
      const t = (db - floorDb) / (maxDb - floorDb);
      const [rr, gg, bb] = colormap(t);
      const pixelIndex = (r * numFrames + f) * 4;
      imgData.data[pixelIndex] = rr;
      imgData.data[pixelIndex + 1] = gg;
      imgData.data[pixelIndex + 2] = bb;
      imgData.data[pixelIndex + 3] = 255;
    }
  }
  ctx.putImageData(imgData, 0, 0);

  return {
    canvas,
    numFrames,
    frameDuration: HOP_SIZE / sampleRate,
    duration: audioBuffer.duration,
    sampleRate,
    dbData,
    mono, // kept for "Find melody"; handed to the worker and dropped after
  };
}

// ===========================================================================
// Rendering
// ===========================================================================
function fitCanvasToDisplaySize(canvas) {
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(1, Math.round(rect.width * dpr));
  const h = Math.max(1, Math.round(rect.height * dpr));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  return dpr;
}

function formatTime(seconds) {
  if (!isFinite(seconds) || seconds < 0) seconds = 0;
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

function noteName(midi) {
  const names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const octave = Math.floor(midi / 12) - 1;
  return names[midi % 12] + octave;
}

function drawMain(currentTime) {
  const dpr = fitCanvasToDisplaySize(mainCanvas);
  const w = mainCanvas.width;
  const h = mainCanvas.height;
  const gutter = LABEL_GUTTER * dpr;
  const axisH = TIME_AXIS_HEIGHT * dpr;
  const plotW = w - gutter;
  const plotH = h - axisH;

  mainCtx.fillStyle = '#0b0d12';
  mainCtx.fillRect(0, 0, w, h);

  if (!spectrogram) return;

  const { canvas: specCanvas, numFrames, frameDuration, duration } = spectrogram;
  const halfWindow = WINDOW_SECONDS / 2;
  const startTime = currentTime - halfWindow;
  const endTime = currentTime + halfWindow;
  const startFrame = startTime / frameDuration;
  const endFrame = endTime / frameDuration;
  const totalFrameSpan = endFrame - startFrame;
  const pxPerFrame = plotW / totalFrameSpan;

  const srcStart = Math.max(0, startFrame);
  const srcEnd = Math.min(numFrames, endFrame);
  if (srcEnd > srcStart) {
    const destX = gutter + (srcStart - startFrame) * pxPerFrame;
    const destW = (srcEnd - srcStart) * pxPerFrame;
    mainCtx.imageSmoothingEnabled = false;
    mainCtx.drawImage(
      specCanvas,
      srcStart, 0, srcEnd - srcStart, DISPLAY_ROWS,
      destX, 0, destW, plotH
    );
  }

  drawMelodyOverlay(dpr, gutter, plotW, plotH, startTime);

  let highlightMidi = null;
  if (spectrogram.dbData) {
    const frameIndex = Math.min(numFrames - 1, Math.max(0, Math.round(currentTime / frameDuration)));
    highlightMidi = loudestMidiAtFrame(spectrogram.dbData, frameIndex);
  }

  drawNoteAxis(dpr, gutter, plotW, plotH, highlightMidi);
  drawTimeAxis(dpr, gutter, plotW, plotH, axisH, currentTime, duration);
  drawPlayhead(dpr, gutter, plotW, plotH);
  drawTimestamp(dpr, currentTime, duration);
}

function drawNoteAxis(dpr, gutter, plotW, plotH, highlightMidi) {
  mainCtx.save();
  mainCtx.textBaseline = 'middle';
  mainCtx.textAlign = 'right';

  for (let midi = MIN_MIDI; midi <= MAX_MIDI; midi++) {
    const freq = midiToFreq(midi);
    const row = rowForFreq(freq);
    const y = (row / DISPLAY_ROWS) * plotH;
    const isC = midi % 12 === 0;
    const isHighlighted = midi === highlightMidi;

    mainCtx.strokeStyle = isHighlighted
      ? 'rgba(255,255,255,0.45)'
      : isC ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,0.05)';
    mainCtx.lineWidth = (isHighlighted ? 1.5 : 1) * dpr;
    mainCtx.beginPath();
    mainCtx.moveTo(gutter, y);
    mainCtx.lineTo(gutter + plotW, y);
    mainCtx.stroke();

    mainCtx.fillStyle = isHighlighted ? 'rgba(255,255,255,1)' : 'rgba(255,255,255,0.5)';
    mainCtx.font = `${isHighlighted || isC ? 'bold ' : ''}${(isC ? 11 : 10) * dpr}px -apple-system, sans-serif`;
    mainCtx.fillText(noteName(midi), gutter - 8 * dpr, y);
  }
  mainCtx.restore();
}

function drawTimeAxis(dpr, gutter, plotW, plotH, axisH, currentTime, duration) {
  mainCtx.save();
  mainCtx.font = `${11 * dpr}px -apple-system, sans-serif`;
  mainCtx.textBaseline = 'top';
  mainCtx.fillStyle = '#0b0d12';
  mainCtx.fillRect(0, plotH, gutter + plotW, axisH);

  const halfWindow = WINDOW_SECONDS / 2;
  const startTime = currentTime - halfWindow;
  const endTime = currentTime + halfWindow;
  const firstTick = Math.ceil(startTime);
  const lastTick = Math.floor(endTime);

  for (let tSec = firstTick; tSec <= lastTick; tSec++) {
    if (tSec < 0 || tSec > duration) continue;
    const x = gutter + ((tSec - startTime) / WINDOW_SECONDS) * plotW;
    const isNow = tSec === Math.round(currentTime);
    mainCtx.strokeStyle = isNow ? 'rgba(79,195,247,0.5)' : 'rgba(255,255,255,0.10)';
    mainCtx.lineWidth = 1 * dpr;
    mainCtx.beginPath();
    mainCtx.moveTo(x, 0);
    mainCtx.lineTo(x, plotH);
    mainCtx.stroke();

    mainCtx.fillStyle = '#7b8494';
    mainCtx.textAlign = 'center';
    mainCtx.fillText(formatTime(tSec), x, plotH + 6 * dpr);
  }
  mainCtx.restore();
}

function drawPlayhead(dpr, gutter, plotW, plotH) {
  const x = gutter + plotW / 2;
  mainCtx.save();
  mainCtx.strokeStyle = '#4fc3f7';
  mainCtx.lineWidth = 2 * dpr;
  mainCtx.beginPath();
  mainCtx.moveTo(x, 0);
  mainCtx.lineTo(x, plotH);
  mainCtx.stroke();
  mainCtx.restore();
}

function drawTimestamp(dpr, currentTime, duration) {
  mainCtx.save();
  mainCtx.font = `bold ${13 * dpr}px -apple-system, sans-serif`;
  mainCtx.fillStyle = '#e6ecf5';
  mainCtx.textAlign = 'left';
  mainCtx.textBaseline = 'top';
  const label = `${formatTime(currentTime)} / ${formatTime(duration)}`;
  const pad = 8 * dpr;
  const metrics = mainCtx.measureText(label);
  mainCtx.fillStyle = 'rgba(11,13,18,0.7)';
  mainCtx.fillRect(pad - 4 * dpr, pad - 3 * dpr, metrics.width + 8 * dpr, 18 * dpr);
  mainCtx.fillStyle = '#4fc3f7';
  mainCtx.fillText(label, pad, pad);
  mainCtx.restore();
}

function drawOverview(currentTime) {
  const dpr = fitCanvasToDisplaySize(overviewCanvas);
  const w = overviewCanvas.width;
  const h = overviewCanvas.height;
  overviewCtx.fillStyle = '#0b0d12';
  overviewCtx.fillRect(0, 0, w, h);

  if (!spectrogram) return;
  const { canvas: specCanvas, numFrames, duration } = spectrogram;
  overviewCtx.imageSmoothingEnabled = true;
  overviewCtx.drawImage(specCanvas, 0, 0, numFrames, DISPLAY_ROWS, 0, 0, w, h);

  if (passage && melody) {
    const x0 = (passage.start / duration) * w, x1 = (passage.end / duration) * w;
    overviewCtx.fillStyle = 'rgba(79,195,247,0.22)';
    overviewCtx.fillRect(x0, 0, x1 - x0, h);
    overviewCtx.fillStyle = '#4fc3f7';
    overviewCtx.fillRect(x0, 0, 1.5 * dpr, h);
    overviewCtx.fillRect(x1 - 1.5 * dpr, 0, 1.5 * dpr, h);
  }

  const x = (currentTime / duration) * w;
  overviewCtx.strokeStyle = '#4fc3f7';
  overviewCtx.lineWidth = 2 * dpr;
  overviewCtx.beginPath();
  overviewCtx.moveTo(x, 0);
  overviewCtx.lineTo(x, h);
  overviewCtx.stroke();
}

function renderFrame() {
  const t = viewTime();
  drawMain(t);
  drawOverview(t);
}

function startRenderLoop() {
  cancelRenderLoop();
  const loop = () => {
    renderFrame();
    if ((audioEl && !audioEl.paused && !audioEl.ended) || (melodyPlay && !melodyPlay.withSong)) {
      rafHandle = requestAnimationFrame(loop);
    }
  };
  rafHandle = requestAnimationFrame(loop);
}

function cancelRenderLoop() {
  if (rafHandle) cancelAnimationFrame(rafHandle);
  rafHandle = null;
}

// ===========================================================================
// UI wiring
// ===========================================================================
function setProgress(fraction) {
  progressBarInner.style.width = `${Math.round(fraction * 100)}%`;
}

function resetPlaybackUI() {
  playBtn.textContent = '▶';
  playBtn.disabled = !spectrogram;
  stopBtn.disabled = !spectrogram;
  timeDisplay.textContent = `0:00 / ${spectrogram ? formatTime(spectrogram.duration) : '0:00'}`;
}

fileInput.addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;

  cancelRenderLoop();
  if (audioEl) {
    audioEl.pause();
    audioEl.src = '';
  }
  if (objectUrl) URL.revokeObjectURL(objectUrl);

  fileNameEl.textContent = file.name;
  resetMelody(file.name);
  hint.textContent = 'Analyzing audio…';
  hint.hidden = false;
  playBtn.disabled = true;
  stopBtn.disabled = true;
  spectrogram = null;
  progressWrap.hidden = false;
  setProgress(0);

  try {
    const arrayBuffer = await file.arrayBuffer();
    const decodeCtx = new (window.AudioContext || window.webkitAudioContext)();
    const audioBuffer = await decodeCtx.decodeAudioData(arrayBuffer.slice(0));
    decodeCtx.close();

    spectrogram = await analyzeAudioBuffer(audioBuffer, setProgress);

    objectUrl = URL.createObjectURL(file);
    audioEl = new Audio(objectUrl);
    audioEl.preload = 'auto';

    audioEl.addEventListener('play', () => {
      playBtn.textContent = '⏸';
      startRenderLoop();
    });
    audioEl.addEventListener('pause', () => {
      if (melodyPlay && melodyPlay.withSong && melodyPlay.started) stopMelody();
      playBtn.textContent = '▶';
      cancelRenderLoop();
      renderFrame();
    });
    audioEl.addEventListener('ended', () => {
      playBtn.textContent = '▶';
      cancelRenderLoop();
      renderFrame();
    });
    audioEl.addEventListener('timeupdate', () => {
      timeDisplay.textContent = `${formatTime(audioEl.currentTime)} / ${formatTime(spectrogram.duration)}`;
    });
    audioEl.addEventListener('seeked', renderFrame);

    hint.hidden = true;
    progressWrap.hidden = true;
    melodyPanel.hidden = false;
    findMelodyBtn.disabled = false;
    resetPlaybackUI();
    renderFrame();
  } catch (err) {
    console.error(err);
    hint.textContent = 'Could not load/analyze this file. Try another MP3 or WAV.';
    progressWrap.hidden = true;
  }
});

playBtn.addEventListener('click', () => {
  if (!audioEl) return;
  if (melodyPlay) stopMelody();
  if (audioEl.paused) {
    audioEl.play();
  } else {
    audioEl.pause();
  }
});

stopBtn.addEventListener('click', () => {
  if (!audioEl) return;
  if (melodyPlay) stopMelody();
  audioEl.pause();
  audioEl.currentTime = 0;
  renderFrame();
});

const SEEK_STEP_SECONDS = 5;

document.addEventListener('keydown', (e) => {
  if (!audioEl || !spectrogram) return;
  if (e.target.closest && e.target.closest('button, a, input, select, label')) return;
  if (e.code === 'Space') {
    if (melodyPlay) stopMelody();
    e.preventDefault();
    if (audioEl.paused) audioEl.play();
    else audioEl.pause();
  } else if (e.code === 'ArrowRight') {
    e.preventDefault();
    audioEl.currentTime = Math.min(spectrogram.duration, audioEl.currentTime + SEEK_STEP_SECONDS);
    renderFrame();
  } else if (e.code === 'ArrowLeft') {
    e.preventDefault();
    audioEl.currentTime = Math.max(0, audioEl.currentTime - SEEK_STEP_SECONDS);
    renderFrame();
  }
});

function seekFromOverviewEvent(e) {
  if (!audioEl || !spectrogram) return;
  const rect = overviewCanvas.getBoundingClientRect();
  const x = e.clientX - rect.left;
  const fraction = Math.min(1, Math.max(0, x / rect.width));
  audioEl.currentTime = fraction * spectrogram.duration;
  renderFrame();
}
// Tap to jump there; once a melody exists, drag sideways to select a passage.
let overviewDrag = null;
function overviewTime(e) {
  const rect = overviewCanvas.getBoundingClientRect();
  return Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)) * spectrogram.duration;
}
overviewCanvas.addEventListener('pointerdown', (e) => {
  if (!audioEl || !spectrogram) return;
  overviewDrag = { x0: e.clientX, t0: overviewTime(e), selecting: false };
  try { overviewCanvas.setPointerCapture(e.pointerId); } catch (_) {}
});
overviewCanvas.addEventListener('pointermove', (e) => {
  if (!overviewDrag || !melody) return;
  if (!overviewDrag.selecting && Math.abs(e.clientX - overviewDrag.x0) < 8) return;
  overviewDrag.selecting = true;
  const t = overviewTime(e);
  setPassage(Math.min(t, overviewDrag.t0), Math.max(t, overviewDrag.t0), false);
});
overviewCanvas.addEventListener('pointerup', (e) => {
  if (!overviewDrag) return;
  const d = overviewDrag;
  overviewDrag = null;
  if (d.selecting) {
    if (melodyPlay) stopMelody();
    setPassage(passage.start, passage.end, true);
    if (audioEl) audioEl.currentTime = passage.start;
    renderFrame();
  } else seekFromOverviewEvent(e);
});
overviewCanvas.addEventListener('pointercancel', () => { overviewDrag = null; });

// Clicking directly on the main scrolling view seeks relative to the visible window
mainCanvas.addEventListener('click', (e) => {
  if (!audioEl || !spectrogram) return;
  const dpr = window.devicePixelRatio || 1;
  const rect = mainCanvas.getBoundingClientRect();
  const xCss = e.clientX - rect.left;
  const gutterCss = LABEL_GUTTER;
  const plotWCss = rect.width - gutterCss;
  if (xCss < gutterCss) return;
  const halfWindow = WINDOW_SECONDS / 2;
  const currentTime = audioEl.currentTime;
  const startTime = currentTime - halfWindow;
  const clickedTime = startTime + ((xCss - gutterCss) / plotWCss) * WINDOW_SECONDS;
  audioEl.currentTime = Math.min(spectrogram.duration, Math.max(0, clickedTime));
  renderFrame();
});

window.addEventListener('resize', () => {
  renderFrame();
});

// ===========================================================================
// Melody estimation core (runs in a Web Worker built from this function's source)
//
// Per 10 ms frame: spectral peaks -> harmonic-sum salience over E2–C6 (10-cent
// bins) -> the strongest pitch candidates. Candidates are linked into contours and
// down-weighted where the pitch is dead steady (pads, keys) rather than moving like
// a voice. A Viterbi pass with a jump penalty picks the line, and a salience
// threshold decides where somebody is actually singing. segment() turns the line
// into notes (tuning-corrected semitones, >= 120 ms).
// ===========================================================================
// MELODY-CORE-BEGIN
// Predominant melody estimation. Self-contained (no outside references) so it can
// run both on the page and inside a Web Worker made from its source text.
function melodyCore() {
  const LOW = 40, HIGH = 84;           // E2 … C6
  const CENTS = 10;                     // salience resolution
  const NB = (HIGH - LOW) * (100 / CENTS) + 1;
  const TARGET_RATE = 11025;
  const HOP_S = 0.01;

  function fft(re, im) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const half = len >> 1, ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
      for (let i = 0; i < n; i += len) {
        let cr = 1, ci = 0;
        for (let k = 0; k < half; k++) {
          const a = i + k, b = a + half;
          const vr = re[b] * cr - im[b] * ci, vi = re[b] * ci + im[b] * cr;
          re[b] = re[a] - vr; im[b] = im[a] - vi; re[a] += vr; im[a] += vi;
          const nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr;
        }
      }
    }
  }

  // Low-pass and decimate to about 11 kHz (voices and their useful overtones fit below 5 kHz).
  function downsample(x, sr) {
    const D = Math.max(1, Math.round(sr / TARGET_RATE));
    if (D === 1) return { y: x, fs: sr };
    const taps = 16 * D + 1, mid = (taps - 1) / 2, fc = 0.9 / (2 * D);
    const h = new Float32Array(taps);
    let sum = 0;
    for (let i = 0; i < taps; i++) {
      const k = i - mid;
      const sinc = k === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * k) / (Math.PI * k);
      h[i] = sinc * (0.42 - 0.5 * Math.cos(2 * Math.PI * i / (taps - 1)) + 0.08 * Math.cos(4 * Math.PI * i / (taps - 1)));
      sum += h[i];
    }
    for (let i = 0; i < taps; i++) h[i] /= sum;
    const n = Math.floor(x.length / D), y = new Float32Array(n);
    for (let j = 0; j < n; j++) {
      const c = j * D - mid;
      let s = 0;
      if (c >= 0 && c + taps <= x.length) for (let i = 0; i < taps; i++) s += h[i] * x[c + i];
      else for (let i = 0; i < taps; i++) { const k = c + i; if (k >= 0 && k < x.length) s += h[i] * x[k]; }
      y[j] = s;
    }
    return { y, fs: sr / D };
  }

  // Returns { hop, t0, pitch: Float32Array (MIDI, 0 = no melody), sal: Float32Array }.
  function extract(mono, sampleRate, onProgress, opts) {
    const o = Object.assign({ win: 0.07, harmonics: 30, beta: 0.5, peaksDb: 40, jump: 0.5, voicing: 0.2, voiceRefQ: 0.75, minMove: 0, moveWin: 25, smoothR: 2, topK: 8, k1: 52, k2: 500, link: 0.6, gapFrames: 5, flatWeight: 0.35, moveRef: 15 }, opts || {});
    const { y, fs } = downsample(mono, sampleRate);
    const W = Math.round(o.win * fs);
    let NFFT = 1; while (NFFT < W * 2) NFFT <<= 1;
    const H = Math.max(1, Math.round(HOP_S * fs));
    const nFrames = Math.max(1, Math.floor((y.length - W) / H) + 1);
    const win = new Float32Array(W);
    for (let i = 0; i < W; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (W - 1));
    const re = new Float32Array(NFFT), im = new Float32Array(NFFT), mag = new Float32Array(NFFT / 2);
    const binHz = fs / NFFT;
    const kLo = Math.max(2, Math.floor(60 / binHz)), kHi = Math.min(NFFT / 2 - 2, Math.floor(Math.min(5000, fs * 0.45) / binHz));
    const sal = new Float32Array(NB);
    // cos² spreading over ±1 semitone (±10 bins)
    const SPREAD = 100 / CENTS;
    const spreadW = new Float32Array(2 * SPREAD + 1);
    for (let d = -SPREAD; d <= SPREAD; d++) spreadW[d + SPREAD] = Math.pow(Math.cos((d / SPREAD) * Math.PI / 2), 2);
    const K = o.topK;
    const candP = new Float32Array(nFrames * K), candS = new Float32Array(nFrames * K), candN = new Uint8Array(nFrames);
    const energy = new Float32Array(nFrames);
    const pf = [], pa = [];
    // Global magnitude reference, so quiet frames (silence, fades) don't produce loud salience.
    let globalMax = 1e-9;

    const mags = [];
    for (let f = 0; f < nFrames; f++) {
      const off = f * H;
      let e = 0;
      for (let i = 0; i < W; i++) { const s = y[off + i] * win[i]; re[i] = s; e += s * s; }
      re.fill(0, W); im.fill(0);
      energy[f] = e;
      fft(re, im);
      let fmax = 0;
      for (let k = kLo - 1; k <= kHi + 1; k++) { const m = Math.sqrt(re[k] * re[k] + im[k] * im[k]); mag[k] = m; if (m > fmax) fmax = m; }
      if (fmax > globalMax) globalMax = fmax;
      // spectral peaks
      pf.length = 0; pa.length = 0;
      const thr = fmax * Math.pow(10, -o.peaksDb / 20);
      for (let k = kLo; k <= kHi; k++) {
        const m = mag[k];
        if (m > thr && m > mag[k - 1] && m >= mag[k + 1]) {
          const a = Math.log(mag[k - 1] + 1e-12), b = Math.log(m + 1e-12), c = Math.log(mag[k + 1] + 1e-12);
          const den = a - 2 * b + c, p = den < 0 ? 0.5 * (a - c) / den : 0;
          pf.push((k + p) * binHz);
          pa.push(Math.exp(b - 0.25 * (a - c) * p));
        }
      }
      mags.push(Float32Array.from(pf), Float32Array.from(pa));
      if (onProgress && f % 500 === 0) onProgress(0.5 * f / nFrames);
    }

    const floorMag = globalMax * Math.pow(10, -60 / 20);
    for (let f = 0; f < nFrames; f++) {
      const PF = mags[2 * f], PA = mags[2 * f + 1];
      sal.fill(0);
      for (let i = 0; i < PF.length; i++) {
        if (PA[i] < floorMag) continue;
        const amp = o.beta === 1 ? PA[i] : Math.pow(PA[i], o.beta);
        const m1 = 69 + 12 * Math.log2(PF[i] / 440);
        for (let h = 1; h <= o.harmonics; h++) {
          const m0 = m1 - 12 * Math.log2(h);
          if (m0 < LOW - 1) break;
          if (m0 > HIGH + 1) continue;
          const c = (m0 - LOW) * (100 / CENTS);
          const ci = Math.round(c);
          // Weight each overtone by its own frequency, not its number (after Klapuri):
          // a partial counts about as much whichever pitch it is credited to, so the true
          // pitch, which explains all the partials, beats the octave above it (which only
          // explains every other one) even when a voice's formants boost high overtones.
          const w = amp * (PF[i] / h + o.k1) / (PF[i] + o.k2);
          for (let d = -SPREAD; d <= SPREAD; d++) {
            const b = ci + d;
            if (b < 0 || b >= NB) continue;
            const dist = Math.abs(b - c);
            if (dist >= SPREAD) continue;
            const cw = Math.cos((dist / SPREAD) * Math.PI / 2);
            sal[b] += w * cw * cw;
          }
        }
      }
      // keep the top K local maxima
      let n = 0;
      let smax = 0;
      for (let b = 0; b < NB; b++) if (sal[b] > smax) smax = sal[b];
      if (smax > 0) {
        for (let b = 1; b < NB - 1; b++) {
          const s = sal[b];
          if (s < smax * 0.1 || !(s > sal[b - 1] && s >= sal[b + 1])) continue;
          const den = sal[b - 1] - 2 * s + sal[b + 1];
          const p = den < 0 ? 0.5 * (sal[b - 1] - sal[b + 1]) / den : 0;
          const midi = LOW + (b + p) * CENTS / 100;
          // insert sorted by salience
          let j = Math.min(n, K - 1);
          if (n === K && s <= candS[f * K + K - 1]) continue;
          while (j > 0 && candS[f * K + j - 1] < s) { candS[f * K + j] = candS[f * K + j - 1]; candP[f * K + j] = candP[f * K + j - 1]; j--; }
          candS[f * K + j] = s; candP[f * K + j] = midi;
          if (n < K) n++;
        }
      }
      candN[f] = n;
      mags[2 * f] = mags[2 * f + 1] = null;
      if (onProgress && f % 500 === 0) onProgress(0.5 + 0.4 * f / nFrames);
    }

    // ---- pitch contours: link candidates across frames ------------------------
    // A sung line wobbles (vibrato, scoops, drift) while keyboards and pads hold a
    // dead-steady pitch, so each candidate is weighted by how voice-like the contour
    // it belongs to is.
    const candC = new Int32Array(nFrames * K).fill(-1);
    const contours = []; // { last, lastF, frames: [idx] }
    let active = [];
    for (let f = 0; f < nFrames; f++) {
      const n = candN[f];
      const taken = new Uint8Array(n);
      const next = [];
      // strongest contours pick first
      active.sort((a, b) => b.sum / b.frames.length - a.sum / a.frames.length);
      for (const c of active) {
        let bj = -1, bd = o.link;
        for (let j = 0; j < n; j++) {
          if (taken[j]) continue;
          const d = Math.abs(candP[f * K + j] - c.last);
          if (d < bd) { bd = d; bj = j; }
        }
        if (bj >= 0) {
          taken[bj] = 1; candC[f * K + bj] = c.id;
          c.frames.push(f * K + bj); c.last = candP[f * K + bj]; c.lastF = f; c.sum += candS[f * K + bj];
          next.push(c);
        } else if (f - c.lastF <= o.gapFrames) next.push(c);
      }
      for (let j = 0; j < n; j++) {
        if (taken[j]) continue;
        const c = { id: contours.length, last: candP[f * K + j], lastF: f, frames: [f * K + j], sum: candS[f * K + j] };
        contours.push(c); candC[f * K + j] = c.id; next.push(c);
      }
      active = next;
    }
    // Movement is measured locally (about half a second around each frame), because
    // one contour can run from a sung note straight into a pad holding the same pitch.
    const candM = new Float32Array(nFrames * K);
    const R = 15, RL = o.moveWin;
    for (const c of contours) {
      const L = c.frames.length;
      const p = new Float32Array(L);
      for (let i = 0; i < L; i++) p[i] = candP[c.frames[i]];
      // light smoothing first, so frame-to-frame estimation jitter on weak, noisy
      // peaks doesn't count as movement (vibrato at 5–7 Hz survives it)
      const ps = new Float32Array(L);
      for (let i = 0; i < L; i++) {
        let s = 0, k = 0;
        for (let q = Math.max(0, i - o.smoothR); q <= Math.min(L - 1, i + o.smoothR); q++) { s += p[q]; k++; }
        ps[i] = s / k;
      }
      // deviation from a ~0.3 s moving average (vibrato, jitter, scoops, not slow drift)
      const d2 = new Float32Array(L + 1);
      let s = 0, lo = 0, hi = -1;
      for (let i = 0; i < L; i++) {
        const a0 = Math.max(0, i - R), a1 = Math.min(L - 1, i + R);
        while (hi < a1) s += p[++hi];
        while (lo < a0) s -= p[lo++];
        const d = ps[i] - s / (hi - lo + 1);
        d2[i + 1] = d2[i] + d * d;
      }
      const shortC = L * HOP_S < 0.08;
      for (let i = 0; i < L; i++) {
        const a0 = Math.max(0, i - RL), a1 = Math.min(L, i + RL + 1);
        const move = 100 * Math.sqrt((d2[a1] - d2[a0]) / (a1 - a0));
        let w = o.flatWeight + (1 - o.flatWeight) * Math.min(1, move / o.moveRef);
        if (shortC) w *= 0.6;
        candM[c.frames[i]] = move;
        candS[c.frames[i]] *= w;
      }
    }

    // ---- tracking: Viterbi over the candidates, penalising jumps --------------
    let smean = 0, cnt = 0;
    for (let f = 0; f < nFrames; f++) if (candN[f]) { smean += candS[f * K]; cnt++; }
    smean = cnt ? smean / cnt : 1;
    const score = new Float32Array(nFrames * K), back = new Int8Array(nFrames * K).fill(-1);
    const emit = (s) => Math.log(s / smean + 0.05);
    let prevF = -1;
    for (let f = 0; f < nFrames; f++) {
      const n = candN[f];
      if (!n) continue;
      for (let j = 0; j < n; j++) {
        const e = emit(candS[f * K + j]);
        if (prevF < 0) { score[f * K + j] = e; continue; }
        let best = -Infinity, bi = -1;
        const gap = f - prevF;
        for (let i = 0; i < candN[prevF]; i++) {
          const dm = Math.abs(candP[f * K + j] - candP[prevF * K + i]);
          const pen = o.jump * Math.max(0, dm - 0.3) / Math.sqrt(gap);
          const v = score[prevF * K + i] - pen;
          if (v > best) { best = v; bi = i; }
        }
        score[f * K + j] = best + e;
        back[f * K + j] = bi;
      }
      // normalise to avoid drift
      let mx = -Infinity;
      for (let j = 0; j < n; j++) mx = Math.max(mx, score[f * K + j]);
      for (let j = 0; j < n; j++) score[f * K + j] -= mx;
        prevF = f;
    }
    const pitch = new Float32Array(nFrames), pathS = new Float32Array(nFrames), pathMove = new Float32Array(nFrames);
    // backtrack (frames without candidates break the chain)
    let f = nFrames - 1;
    while (f >= 0 && !candN[f]) f--;
    let j = -1;
    if (f >= 0) { let mx = -Infinity; for (let i = 0; i < candN[f]; i++) if (score[f * K + i] > mx) { mx = score[f * K + i]; j = i; } }
    while (f >= 0) {
      pitch[f] = candP[f * K + j];
      pathS[f] = candS[f * K + j];
      pathMove[f] = candM[f * K + j];
      const bj = back[f * K + j];
      let pf2 = f - 1;
      while (pf2 >= 0 && !candN[pf2]) pf2--;
      if (pf2 < 0) break;
      if (bj < 0) { let mx = -Infinity; j = 0; for (let i = 0; i < candN[pf2]; i++) if (score[pf2 * K + i] > mx) { mx = score[pf2 * K + i]; j = i; } }
      else j = bj;
      f = pf2;
    }

    // ---- voicing: keep frames whose melody salience is strong enough ---------
    // The reference is a high quantile of the (log) path salience, which sits inside
    // the sung parts whenever singing covers at least a quarter of the track.
    // Salience is smoothed over ~50 ms first so single frames don't flicker.
    const logS = new Float32Array(nFrames);
    for (let i = 0; i < nFrames; i++) {
      let s = 0, k = 0;
      for (let q = Math.max(0, i - 2); q <= Math.min(nFrames - 1, i + 2); q++) { s += pathS[q]; k++; }
      logS[i] = Math.log10(s / k + 1e-9);
    }
    const sorted = Array.from(logS).filter((x) => x > -8).sort((a, b) => a - b);
    const ref = sorted.length ? sorted[Math.floor(o.voiceRefQ * (sorted.length - 1))] : 0;
    const thr = ref - o.voicing;
    const voiced = new Uint8Array(nFrames);
    for (let i = 0; i < nFrames; i++) voiced[i] = logS[i] > thr && pathMove[i] >= o.minMove ? 1 : 0;
    // fill short gaps (< 40 ms) inside the line, then drop short blips (< 60 ms)
    const runs = (val, maxLen, set) => {
      for (let i = 0; i < nFrames;) {
        if (voiced[i] !== val) { i++; continue; }
        let e = i; while (e < nFrames && voiced[e] === val) e++;
        if (e - i < maxLen && i > 0 && e < nFrames) voiced.fill(set, i, e);
        i = e;
      }
    };
    runs(0, 4, 1);
    runs(1, 6, 0);
    const out = new Float32Array(nFrames);
    for (let i = 0; i < nFrames; i++) out[i] = voiced[i] ? pitch[i] : 0;
    if (onProgress) onProgress(1);
    return { hop: H / fs, t0: (W / 2) / fs, pitch: out, raw: pitch, sal: pathS, move: pathMove };
  }

  // Melody frames -> notes [{ midi, start, dur }] (seconds, absolute).
  function segment(track, opts) {
    const o = Object.assign({ minDur: 0.12, gapSplit: 0.05, blipDur: 0.25 }, opts || {});
    const { pitch, hop, t0 } = track;
    const n = pitch.length;
    // global tuning offset (circular mean of the fractional part)
    let sx = 0, sy = 0;
    for (let i = 0; i < n; i++) if (pitch[i] > 0) { const a = 2 * Math.PI * pitch[i]; sx += Math.cos(a); sy += Math.sin(a); }
    const tune = (sx || sy) ? Math.atan2(sy, sx) / (2 * Math.PI) : 0;
    // smooth inside voiced runs: median (90 ms) then mean (~170 ms) to remove vibrato
    const med = new Float32Array(n), sm = new Float32Array(n);
    const MW = 4, AW = 8;
    const buf = [];
    for (let i = 0; i < n; i++) {
      if (!(pitch[i] > 0)) continue;
      buf.length = 0;
      for (let k = i - MW; k <= i + MW; k++) if (k >= 0 && k < n && pitch[k] > 0) buf.push(pitch[k]);
      buf.sort((a, b) => a - b);
      med[i] = buf[buf.length >> 1];
    }
    for (let i = 0; i < n; i++) {
      if (!(med[i] > 0)) continue;
      let s = 0, c = 0;
      for (let k = i - AW; k <= i + AW; k++) if (k >= 0 && k < n && med[k] > 0 && Math.abs(med[k] - med[i]) < 1.5) { s += med[k]; c++; }
      sm[i] = s / c;
    }
    // runs of the same semitone
    let segs = [];
    for (let i = 0; i < n; i++) {
      if (!(sm[i] > 0)) continue;
      const q = Math.round(sm[i] - tune);
      const last = segs[segs.length - 1];
      if (last && last.q === q && last.e === i) last.e = i + 1;
      else segs.push({ q, s: i, e: i + 1 });
    }
    const minF = Math.round(o.minDur / hop);
    // absorb short pieces into an adjacent, touching segment (shortest first)
    for (;;) {
      let bi = -1, bl = Infinity;
      for (let k = 0; k < segs.length; k++) { const L = segs[k].e - segs[k].s; if (L < minF && L < bl) { bl = L; bi = k; } }
      if (bi < 0) break;
      const s = segs[bi], p = segs[bi - 1], nx = segs[bi + 1];
      const pt = p && p.e === s.s, nt = nx && nx.s === s.e;
      if (!pt && !nt) { segs.splice(bi, 1); continue; }
      let into;
      if (pt && nt) into = Math.abs(p.q - s.q) <= Math.abs(nx.q - s.q) ? p : nx;
      else into = pt ? p : nx;
      into.s = Math.min(into.s, s.s); into.e = Math.max(into.e, s.e);
      segs.splice(bi, 1);
      // merge neighbours that now share a pitch and touch
      for (let k = segs.length - 1; k > 0; k--) if (segs[k].q === segs[k - 1].q && segs[k - 1].e === segs[k].s) { segs[k - 1].e = segs[k].e; segs.splice(k, 1); }
    }
    // join same-pitch notes separated by a tiny gap (breath noise, a dropped frame)
    const gapF = Math.round(o.gapSplit / hop);
    const merged = [];
    for (const s of segs) {
      const last = merged[merged.length - 1];
      if (last && last.q === s.q && s.s - last.e <= gapF) last.e = s.e; else merged.push({ ...s });
    }
    // drop blips: a short note that leaps far away from both neighbours and back
    const out = merged.filter((s, k) => {
      const p = merged[k - 1], nx = merged[k + 1];
      if ((s.e - s.s) * hop >= o.blipDur || !p || !nx) return true;
      const near = (a, b) => (b.s - a.e) * hop < 0.15;
      return !(near(p, s) && near(s, nx) && Math.abs(s.q - p.q) >= 7 && Math.abs(s.q - nx.q) >= 7);
    });
    return out.map((s) => {
      // the note's pitch: median of the unsmoothed frames
      const v = [];
      for (let i = s.s; i < s.e; i++) if (pitch[i] > 0) v.push(pitch[i]);
      v.sort((a, b) => a - b);
      const midi = v.length ? Math.round(v[v.length >> 1] - tune) : s.q;
      return { midi, start: t0 + s.s * hop, dur: (s.e - s.s) * hop };
    });
  }

  return { extract, segment, LOW, HIGH };
}
// MELODY-CORE-END

// ===========================================================================
// Melody: find the main (usually sung) line, show it, pick a passage, and send
// it to Train as an exercise.
// ===========================================================================
const melodyPanel = document.getElementById('melodyPanel');
const overviewLabel = document.getElementById('overviewLabel');
const OVERVIEW_LABEL = overviewLabel.textContent;
const findMelodyBtn = document.getElementById('findMelodyBtn');
const melodyProgress = document.getElementById('melodyProgress');
const melodyProgressText = document.getElementById('melodyProgressText');
const melodyProgressBar = document.getElementById('melodyProgressBar');
const showMelodyWrap = document.getElementById('showMelodyWrap');
const showMelodyToggle = document.getElementById('showMelodyToggle');
const melodyStatus = document.getElementById('melodyStatus');
const passageBox = document.getElementById('passageBox');
const passageRange = document.getElementById('passageRange');
const passageCount = document.getElementById('passageCount');
const useHereBtn = document.getElementById('useHereBtn');
const noteList = document.getElementById('noteList');
const withSongToggle = document.getElementById('withSongToggle');
const playMelodyBtn = document.getElementById('playMelodyBtn');
const toTrainBtn = document.getElementById('toTrainBtn');

const MELODY_KEY = 'spectro.melody.v1';
const MAX_PASSAGE_NOTES = 30;
const PASSAGE_SECONDS = 10;

let melody = null;        // { pitch: Float32Array (MIDI, 0 = none), hop, t0, notes: [{ midi, start, dur }] }
let melodyWorker = null;
let passage = null;       // { start, end } in seconds
let melodyPlay = null;    // the "Play melody" run in progress
let melodyAudio = null;   // AudioContext for the check tone
let songTitle = '';
let melodiesFound = 0;

// The time the views should show: the song's position, or the tone playback's
// position when the melody plays without the song.
function viewTime() {
  if (melodyPlay && !melodyPlay.withSong && melodyAudio) {
    return Math.min(melodyPlay.end, melodyPlay.start + Math.max(0, melodyAudio.currentTime - melodyPlay.t0));
  }
  return audioEl ? audioEl.currentTime : 0;
}

function resetMelody(fileName) {
  if (melodyPlay) stopMelody();
  if (melodyWorker) { melodyWorker.terminate(); melodyWorker = null; }
  melody = null;
  passage = null;
  // "Song - 2026-08-31, 21.53.mp3" -> "Song"
  songTitle = fileName.replace(/\.[a-z0-9]{2,4}$/i, '').replace(/\s*[-–]\s*\d{4}-\d{2}-\d{2}.*$/, '').trim() || fileName;
  melodyPanel.hidden = true;
  findMelodyBtn.hidden = false;
  findMelodyBtn.disabled = true;
  melodyProgress.hidden = true;
  showMelodyWrap.hidden = true;
  passageBox.hidden = true;
  melodyStatus.textContent = '';
  overviewLabel.textContent = OVERVIEW_LABEL;
}

let roundedFontCache = '';
function roundedFont() {
  if (!roundedFontCache) roundedFontCache = getComputedStyle(document.documentElement).getPropertyValue('--rounded').trim() || 'sans-serif';
  return roundedFontCache;
}

function noteLabel(midi) { return noteName(midi).replace('#', '♯'); }

function fmtRange(a, b) { return `${formatTime(a)}–${formatTime(b)}`; }

// ----- Analysis (in a worker made from the core's own source) ---------------
findMelodyBtn.addEventListener('click', () => {
  if (!spectrogram || !spectrogram.mono || melodyWorker) return;
  const mono = spectrogram.mono, sr = spectrogram.sampleRate;
  findMelodyBtn.disabled = true;
  findMelodyBtn.hidden = true;
  melodyProgress.hidden = false;
  melodyStatus.textContent = '';
  setMelodyProgress(0);

  const done = (res) => {
    melodyWorker = null;
    spectrogram.mono = null;
    melody = { pitch: res.pitch, hop: res.hop, t0: res.t0, notes: res.notes };
    melodyProgress.hidden = true;
    onMelodyReady();
  };
  const fail = (err) => {
    console.error(err);
    melodyWorker = null;
    melodyProgress.hidden = true;
    findMelodyBtn.hidden = false;
    findMelodyBtn.disabled = false;
    melodyStatus.textContent = 'Could not find a melody in this file.';
  };

  let worker = null;
  try {
    const src = `${melodyCore.toString()}
const core = melodyCore();
self.onmessage = (e) => {
  const { mono, sr } = e.data;
  let last = 0;
  const tr = core.extract(mono, sr, (p) => { if (p - last > 0.02 || p === 1) { last = p; self.postMessage({ progress: p }); } });
  const notes = core.segment(tr);
  self.postMessage({ result: { pitch: tr.pitch, hop: tr.hop, t0: tr.t0, notes } }, [tr.pitch.buffer]);
};`;
    const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
    worker = new Worker(url);
    URL.revokeObjectURL(url);
  } catch (_) { worker = null; }

  if (worker) {
    melodyWorker = worker;
    worker.onmessage = (e) => {
      if (worker !== melodyWorker) return;
      if (e.data.progress != null) setMelodyProgress(e.data.progress);
      if (e.data.result) { worker.terminate(); done(e.data.result); }
    };
    worker.onerror = (e) => { worker.terminate(); if (worker === melodyWorker) fail(e.message || e); };
    // The samples aren't needed on the page afterwards, so hand them over.
    worker.postMessage({ mono, sr }, [mono.buffer]);
  } else {
    // No workers (very old browser): run here, after the progress bar has painted.
    setTimeout(() => {
      try {
        const core = melodyCore();
        const tr = core.extract(mono, sr);
        done({ pitch: tr.pitch, hop: tr.hop, t0: tr.t0, notes: core.segment(tr) });
      } catch (err) { fail(err); }
    }, 50);
  }
});

function setMelodyProgress(p) {
  const pct = Math.round(p * 100);
  melodyProgressBar.style.width = `${pct}%`;
  melodyProgressText.textContent = `Finding the melody… ${pct}%`;
}

function onMelodyReady() {
  showMelodyWrap.hidden = false;
  if (!melody.notes.length) {
    melodyStatus.textContent = 'No clear melody found.';
    renderFrame();
    return;
  }
  melodyStatus.textContent = `${melody.notes.length} notes found.`;
  overviewLabel.textContent = 'Full track: tap to jump there, drag sideways to pick a passage';
  passageBox.hidden = false;
  usePassageFrom(viewTime());
  if (window.Practice) {
    Practice.log('spectro');
    melodiesFound++;
    if (Practice.step && melodiesFound >= (Practice.goal || 1)) Practice.completeStep(undefined, 'Melody found.');
  }
}

showMelodyToggle.addEventListener('change', renderFrame);

// ----- Passage ----------------------------------------------------------------
function passageNotes() {
  if (!melody || !passage) return [];
  return melody.notes.filter((n) => n.start >= passage.start - 0.02 && n.start < passage.end).slice(0, MAX_PASSAGE_NOTES);
}

// Set the passage; with snap, widen it a little so no note is cut off and trim it
// to at most MAX_PASSAGE_NOTES notes.
function setPassage(start, end, snap) {
  const dur = spectrogram.duration;
  start = Math.max(0, Math.min(start, dur - 1));
  end = Math.max(start + 1, Math.min(end, dur));
  if (snap && melody) {
    const inside = melody.notes.filter((n) => n.start >= start - 0.02 && n.start < end);
    if (inside.length) {
      const first = inside[0];
      const last = inside[Math.min(inside.length, MAX_PASSAGE_NOTES) - 1];
      start = Math.min(start, first.start);
      end = Math.min(dur, Math.max(inside.length > MAX_PASSAGE_NOTES ? 0 : end, last.start + last.dur + 0.05));
      if (inside.length > MAX_PASSAGE_NOTES) end = Math.min(end, inside[MAX_PASSAGE_NOTES].start);
    }
  }
  passage = { start, end };
  updatePassageUI();
  renderFrame();
}

// A phrase of about 8–15 s starting at the note under (or just after) time t: it
// ends at the longest pause in that span, or after ~10 s if there is no pause.
function usePassageFrom(t) {
  if (!melody) return;
  const notes = melody.notes;
  let k = notes.findIndex((x) => x.start + x.dur > t + 0.05);
  if (k < 0) k = Math.max(0, notes.length - 1);
  const start = notes.length ? Math.min(notes[k].start, Math.max(t, notes[k].start - 1)) : t;
  let end = start + PASSAGE_SECONDS, bestGap = 0.25;
  const last = Math.min(notes.length, k + MAX_PASSAGE_NOTES) - 1;
  for (let i = k; i <= last; i++) {
    const n = notes[i], noteEnd = n.start + n.dur;
    if (noteEnd - start > 15) break;
    const gap = i < notes.length - 1 ? notes[i + 1].start - noteEnd : Infinity;
    if (noteEnd - start >= 8 && gap > bestGap) { bestGap = gap; end = noteEnd + 0.05; }
    if (i === last && bestGap === 0.25) end = Math.min(end, noteEnd + 0.05);
  }
  setPassage(start, end, true);
}

function updatePassageUI() {
  if (!passage) return;
  const notes = passageNotes();
  passageRange.textContent = fmtRange(passage.start, passage.end);
  passageCount.textContent = `· ${notes.length} note${notes.length === 1 ? '' : 's'}`;
  noteList.innerHTML = '';
  if (!notes.length) {
    const li = document.createElement('li');
    li.className = 'mEmpty';
    li.textContent = 'No notes here';
    noteList.appendChild(li);
  }
  for (const n of notes) {
    const li = document.createElement('li');
    li.textContent = noteLabel(n.midi);
    noteList.appendChild(li);
  }
  noteList.scrollLeft = 0;
  playMelodyBtn.disabled = !notes.length;
  toTrainBtn.classList.toggle('disabled', !notes.length);
  toTrainBtn.setAttribute('aria-disabled', String(!notes.length));
}

useHereBtn.addEventListener('click', () => {
  if (melodyPlay) stopMelody();
  usePassageFrom(audioEl ? audioEl.currentTime : 0);
});

passageBox.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-edge]');
  if (!b || !passage) return;
  if (melodyPlay) stopMelody();
  const step = Number(b.dataset.step);
  let { start, end } = passage;
  if (b.dataset.edge === 'start') start = Math.max(0, Math.min(end - 1, start + step));
  else end = Math.min(spectrogram.duration, Math.max(start + 1, end + step));
  setPassage(start, end, false);
  if (audioEl && audioEl.paused) { audioEl.currentTime = b.dataset.edge === 'start' ? start : Math.max(start, end - 2); renderFrame(); }
});

// ----- Send to Train -------------------------------------------------------------
toTrainBtn.addEventListener('click', (e) => {
  const notes = passageNotes();
  if (!notes.length) { e.preventDefault(); return; }
  const t0 = notes[0].start;
  const data = {
    name: `${songTitle} ${fmtRange(passage.start, passage.end)}`,
    created: new Date().toISOString(),
    notes: notes.map((n) => ({
      midi: Math.round(n.midi),
      start: Math.round((n.start - t0) * 1000) / 1000,
      dur: Math.round(n.dur * 1000) / 1000,
    })),
  };
  try { localStorage.setItem(MELODY_KEY, JSON.stringify(data)); } catch (_) {
    e.preventDefault();
    melodyStatus.textContent = 'Could not save the passage on this device.';
  }
  if (melodyPlay) stopMelody();
  // the link itself goes on to train.html?ex=spectro
});

// ----- Play the extracted notes ---------------------------------------------------
playMelodyBtn.addEventListener('click', () => {
  if (melodyPlay) { stopMelody(); return; }
  const notes = passageNotes();
  if (!notes.length) return;
  if (!melodyAudio) melodyAudio = new (window.AudioContext || window.webkitAudioContext)();
  melodyAudio.resume();
  const ac = melodyAudio;
  const withSong = withSongToggle.checked && !!audioEl;
  const lead = 0.15;
  const t0 = ac.currentTime + lead;
  const out = ac.createGain();
  out.gain.value = 1;
  out.connect(ac.destination);
  for (const n of notes) tone(ac, out, n.midi, t0 + (n.start - passage.start), n.dur, withSong ? 0.2 : 0.16);
  const length = passage.end - passage.start;
  melodyPlay = { start: passage.start, end: passage.end, t0, withSong, out, timer: 0, volume: audioEl ? audioEl.volume : 1 };
  melodyPlay.timer = setTimeout(stopMelody, (lead + length + 0.3) * 1000);
  if (window.Practice) Practice.busy = true;
  playMelodyBtn.textContent = 'Stop';
  playMelodyBtn.setAttribute('aria-pressed', 'true');
  if (withSong) {
    const mp = melodyPlay;
    audioEl.pause();
    audioEl.currentTime = passage.start;
    audioEl.volume = Math.min(mp.volume, 0.5);
    setTimeout(() => { if (melodyPlay === mp) { mp.started = true; audioEl.play(); } }, lead * 1000);
  } else {
    if (audioEl && !audioEl.paused) audioEl.pause();
    startRenderLoop();
  }
});

// A soft, clear tone (pitch is easy to judge against the song).
function tone(ac, dest, midi, when, dur, vol) {
  const f = midiToFreq(midi);
  const o1 = ac.createOscillator(), o2 = ac.createOscillator();
  o1.type = 'triangle'; o1.frequency.value = f;
  o2.type = 'sine'; o2.frequency.value = f * 2;
  const g2 = ac.createGain(); g2.gain.value = 0.25;
  const g = ac.createGain();
  const d = Math.max(0.08, dur - 0.02);
  g.gain.setValueAtTime(0, when);
  g.gain.linearRampToValueAtTime(vol, when + 0.02);
  g.gain.setTargetAtTime(vol * 0.7, when + 0.02, 0.15);
  g.gain.setValueAtTime(vol * 0.7, when + d);
  g.gain.setTargetAtTime(0, when + d, 0.04);
  o1.connect(g); o2.connect(g2).connect(g); g.connect(dest);
  o1.start(when); o2.start(when);
  o1.stop(when + d + 0.3); o2.stop(when + d + 0.3);
}

function stopMelody() {
  const mp = melodyPlay;
  if (!mp) return;
  melodyPlay = null;
  clearTimeout(mp.timer);
  try {
    const t = melodyAudio.currentTime;
    mp.out.gain.cancelScheduledValues(t);
    mp.out.gain.setValueAtTime(mp.out.gain.value, t);
    mp.out.gain.setTargetAtTime(0, t, 0.03);
    setTimeout(() => mp.out.disconnect(), 300);
  } catch (_) {}
  if (audioEl) {
    if (mp.withSong && !audioEl.paused) audioEl.pause();
    audioEl.volume = mp.volume;
    if (!mp.withSong) audioEl.currentTime = Math.min(mp.end, Math.max(mp.start, viewTimeAt(mp)));
  }
  if (window.Practice) Practice.busy = false;
  playMelodyBtn.textContent = 'Play melody';
  playMelodyBtn.setAttribute('aria-pressed', 'false');
  renderFrame();
}

function viewTimeAt(mp) {
  return mp.start + Math.max(0, melodyAudio.currentTime - mp.t0);
}

// ----- Drawing ----------------------------------------------------------------------
function drawMelodyOverlay(dpr, gutter, plotW, plotH, startTime) {
  if (!melody) return;
  const xOf = (t) => gutter + ((t - startTime) / WINDOW_SECONDS) * plotW;
  const yOf = (m) => (rowForFreq(midiToFreq(m)) / DISPLAY_ROWS) * plotH;
  const endTime = startTime + WINDOW_SECONDS;
  mainCtx.save();
  mainCtx.beginPath();
  mainCtx.rect(gutter, 0, plotW, plotH);
  mainCtx.clip();

  if (passage && passage.end > startTime && passage.start < endTime) {
    const x0 = xOf(passage.start), x1 = xOf(passage.end);
    mainCtx.fillStyle = 'rgba(79,195,247,0.08)';
    mainCtx.fillRect(x0, 0, x1 - x0, plotH);
    mainCtx.strokeStyle = 'rgba(79,195,247,0.7)';
    mainCtx.lineWidth = 1 * dpr;
    mainCtx.setLineDash([4 * dpr, 4 * dpr]);
    mainCtx.beginPath();
    mainCtx.moveTo(x0, 0); mainCtx.lineTo(x0, plotH);
    mainCtx.moveTo(x1, 0); mainCtx.lineTo(x1, plotH);
    mainCtx.stroke();
    mainCtx.setLineDash([]);
  }

  if (showMelodyToggle.checked) {
    // the notes, as bars one semitone tall
    const semi = Math.max(3 * dpr, yOf(60) - yOf(61));
    const inPassage = (n) => passage && n.start >= passage.start - 0.02 && n.start < passage.end;
    mainCtx.font = `600 ${11 * dpr}px ${roundedFont()}`;
    mainCtx.textAlign = 'left';
    mainCtx.textBaseline = 'bottom';
    for (const n of melody.notes) {
      if (n.start + n.dur < startTime || n.start > endTime) continue;
      const x0 = xOf(n.start), x1 = xOf(n.start + n.dur), y = yOf(n.midi);
      const on = inPassage(n);
      mainCtx.fillStyle = on ? 'rgba(79,195,247,0.35)' : 'rgba(255,255,255,0.12)';
      mainCtx.strokeStyle = on ? '#4fc3f7' : 'rgba(255,255,255,0.45)';
      mainCtx.lineWidth = 1 * dpr;
      mainCtx.fillRect(x0, y - semi / 2, x1 - x0, semi);
      mainCtx.strokeRect(x0, y - semi / 2, x1 - x0, semi);
      if (on && x1 - x0 > 16 * dpr) {
        const label = noteLabel(n.midi);
        mainCtx.fillStyle = 'rgba(11,13,18,0.75)';
        const tw = mainCtx.measureText(label).width;
        mainCtx.fillRect(x0, y - semi / 2 - 15 * dpr, tw + 6 * dpr, 14 * dpr);
        mainCtx.fillStyle = '#e3e7ee';
        mainCtx.fillText(label, x0 + 3 * dpr, y - semi / 2 - 2 * dpr);
      }
    }
    // the melody line itself (dark halo so it reads over bright areas)
    const { pitch, hop, t0 } = melody;
    const i0 = Math.max(0, Math.floor((startTime - t0) / hop)), i1 = Math.min(pitch.length - 1, Math.ceil((endTime - t0) / hop));
    mainCtx.lineJoin = 'round';
    mainCtx.lineCap = 'round';
    for (const [style, width] of [['rgba(11,13,18,0.85)', 4], ['#ffffff', 1.6]]) {
      mainCtx.strokeStyle = style;
      mainCtx.lineWidth = width * dpr;
      mainCtx.beginPath();
      let pen = false;
      for (let i = i0; i <= i1; i++) {
        const p = pitch[i];
        if (!(p > 0)) { pen = false; continue; }
        const x = xOf(t0 + i * hop), y = yOf(p);
        if (pen) mainCtx.lineTo(x, y); else mainCtx.moveTo(x, y);
        pen = true;
      }
      mainCtx.stroke();
    }
  }
  mainCtx.restore();
}

// initial idle paint
renderFrame();
