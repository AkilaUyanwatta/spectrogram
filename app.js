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

  const x = (currentTime / duration) * w;
  overviewCtx.strokeStyle = '#4fc3f7';
  overviewCtx.lineWidth = 2 * dpr;
  overviewCtx.beginPath();
  overviewCtx.moveTo(x, 0);
  overviewCtx.lineTo(x, h);
  overviewCtx.stroke();
}

function renderFrame() {
  const t = audioEl ? audioEl.currentTime : 0;
  drawMain(t);
  drawOverview(t);
}

function startRenderLoop() {
  cancelRenderLoop();
  const loop = () => {
    renderFrame();
    if (audioEl && !audioEl.paused && !audioEl.ended) {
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
  if (audioEl.paused) {
    audioEl.play();
  } else {
    audioEl.pause();
  }
});

stopBtn.addEventListener('click', () => {
  if (!audioEl) return;
  audioEl.pause();
  audioEl.currentTime = 0;
  renderFrame();
});

const SEEK_STEP_SECONDS = 5;

document.addEventListener('keydown', (e) => {
  if (!audioEl || !spectrogram) return;
  if (e.code === 'Space') {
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
overviewCanvas.addEventListener('click', seekFromOverviewEvent);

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

// initial idle paint
renderFrame();
