// ---------------------------------------------------------------------------
// Live Mic Spectrogram
//
// Opens the microphone, runs an AnalyserNode FFT, and keeps a rolling
// 5-second ring buffer of dB columns. Time runs left -> right: the left edge
// is 5 seconds ago, the right edge is "now". Only raw dB values live in the
// ring, so the gain/range controls recolor the whole visible history at once
// instead of only affecting columns captured from then on.
//
// The FFT window is not fixed: it is sized from the selected note range, so
// the resolution follows the notes on screen rather than being spread over a
// spectrum most of which is not displayed. Narrowing the axis buys finer
// frequency detail; widening it buys back time detail.
//
// The frequency mapping, note axis and colormap match app.js so the live view
// and the file player read the same way.
// ---------------------------------------------------------------------------

// ----- Analysis parameters --------------------------------------------------
const MIN_FFT_SIZE = 2048;      // floor, so wide views stay usable
const MAX_FFT_SIZE = 32768;     // AnalyserNode's ceiling
const DISPLAY_ROWS = 512;       // vertical resolution of the ring buffer
const AXIS_LOW_LIMIT_MIDI = 21;   // A0, the lowest note offered
const AXIS_HIGH_LIMIT_MIDI = 120; // C10, the highest note offered
const DEFAULT_LOW_MIDI = 21;      // A0
const DEFAULT_HIGH_MIDI = 108;    // C8
const MIN_AXIS_SPAN = 12;         // never squeeze the axis below an octave
const HISTORY_SECONDS = 5;      // width of the scrolling history
const COLUMN_MS = 20;           // one spectrum column every 20ms (50/s)
const HISTORY_COLUMNS = Math.round((HISTORY_SECONDS * 1000) / COLUMN_MS);
const LABEL_GUTTER = 56;        // px reserved on the left for note labels
const TIME_AXIS_HEIGHT = 26;    // px reserved at the bottom for time labels
const SILENT_DB = -200;         // value the ring is cleared to
const MANUAL_CEIL_DB = -10;     // fixed top of the color scale when Auto is off

// ----- DOM references --------------------------------------------------------
const startBtn = document.getElementById('startBtn');
const freezeBtn = document.getElementById('freezeBtn');
const deviceSelect = document.getElementById('deviceSelect');
const lowSelect = document.getElementById('lowSelect');
const highSelect = document.getElementById('highSelect');
const autoLevelBox = document.getElementById('autoLevel');
const gainSlider = document.getElementById('gainSlider');
const rangeSlider = document.getElementById('rangeSlider');
const levelInner = document.getElementById('levelInner');
const statusText = document.getElementById('statusText');
const scaleText = document.getElementById('scaleText');
const hint = document.getElementById('hint');
const canvas = document.getElementById('micCanvas');
const ctx = canvas.getContext('2d');

// ----- State ------------------------------------------------------------------
let audioCtx = null;
let analyser = null;
let sourceNode = null;
let stream = null;
let running = false;
let frozen = false;
let rafHandle = null;
let nextColumnTime = 0;
let writeIndex = 0;         // ring slot that will be written next == oldest column
let autoCeilDb = -20;       // adaptive ceiling used when "Auto" is on
let hoverX = null, hoverY = null;
let freqData = null;        // Float32Array(fftSize/2), dBFS per bin
let timeData = null;        // Float32Array(fftSize), waveform for the level meter
let fftSize = 8192;         // chosen from the selected range, see chooseFftSize
let numBins = fftSize / 2;
let rowBinRanges = null;    // [binStart, binEnd, centerBin] per display row
let peakBinLo = 1, peakBinHi = 1; // FFT bins spanned by the visible frequency range
let binHz = 0;
let levelDb = -100;
let currentDeviceLabel = 'input';

// dB ring buffer, column-major: column c, row r -> dbRing[c * DISPLAY_ROWS + r]
const dbRing = new Float32Array(HISTORY_COLUMNS * DISPLAY_ROWS);
dbRing.fill(SILENT_DB);

// Top of the color scale as it stood when each column was captured. Recoloring
// reads these rather than the live auto level, so a loud sound now cannot
// re-expose - or black out - seconds of already-drawn history. Past columns
// keep the brightness they were drawn with.
const colCeilRing = new Float32Array(HISTORY_COLUMNS);
colCeilRing.fill(MANUAL_CEIL_DB);

// Peak frequency (Hz) and its level (dB) per column. These drive the white
// trace drawn over the spectrogram; 0 Hz means "no peak worth showing".
const colPeakHz = new Float32Array(HISTORY_COLUMNS);
const colPeakDb = new Float32Array(HISTORY_COLUMNS);
colPeakDb.fill(SILENT_DB);

// How far above the color floor a peak must sit before the trace draws it,
// as a fraction of the visible dynamic range. Tied to the exposure, so
// roughly: if you can see it, the trace follows it.
const PEAK_GATE = 0.3;

// ===========================================================================
// Colormap (magma-ish) -> 256-entry lookup table of packed RGBA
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

const LITTLE_ENDIAN = (() => {
  const buf = new ArrayBuffer(4);
  new Uint32Array(buf)[0] = 1;
  return new Uint8Array(buf)[0] === 1;
})();

const COLOR_LUT = (() => {
  const lut = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    const [r, g, b] = colormap(i / 255);
    lut[i] = LITTLE_ENDIAN
      ? (255 << 24) | (b << 16) | (g << 8) | r
      : (r << 24) | (g << 16) | (b << 8) | 255;
  }
  return lut;
})();

// ===========================================================================
// Frequency <-> row mapping (log scale; the top of the axis is selectable)
// row 0 = top = maxFreq, row DISPLAY_ROWS-1 = bottom = minFreq. Both edges sit
// exactly on the selected notes, so those gridlines bound the plot.
// ===========================================================================
let minMidi = DEFAULT_LOW_MIDI;
let maxMidi = DEFAULT_HIGH_MIDI;
let minFreq = midiToFreq(minMidi);
let maxFreq = midiToFreq(maxMidi);
let logMin = Math.log2(minFreq);
let logMax = Math.log2(maxFreq);

function freqForRowEdge(r) {
  const t = r / DISPLAY_ROWS;
  return Math.pow(2, logMax - t * (logMax - logMin));
}

function rowForFreq(f) {
  const clamped = Math.min(Math.max(f, minFreq), maxFreq);
  const t = (logMax - Math.log2(clamped)) / (logMax - logMin);
  return t * DISPLAY_ROWS;
}

function freqForRow(r) {
  const t = (r + 0.5) / DISPLAY_ROWS;
  return Math.pow(2, logMax - t * (logMax - logMin));
}

function midiToFreq(n) {
  return 440 * Math.pow(2, (n - 69) / 12);
}

function noteName(midi) {
  const names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  return names[((midi % 12) + 12) % 12] + (Math.floor(midi / 12) - 1);
}

function recomputeMapping() {
  minFreq = midiToFreq(minMidi);
  maxFreq = midiToFreq(maxMidi);
  logMin = Math.log2(minFreq);
  logMax = Math.log2(maxFreq);
  if (audioCtx && analyser) applyAnalysisResolution();
  else rowBinRanges = null;
}

// Spend the analysis on the notes actually on screen. Pick the smallest window
// that still puts about one FFT bin behind every display row across the
// selected span: narrow ranges get a long, finely spaced FFT, wide ranges get a
// short one and stay sharp in time. Frequencies outside the range are never
// resolved, so none of the resolution is spent on them.
function chooseFftSize(sampleRate) {
  const span = Math.max(1, maxFreq - minFreq);
  const wanted = (DISPLAY_ROWS * sampleRate) / span;
  let size = MIN_FFT_SIZE;
  while (size < wanted && size < MAX_FFT_SIZE) size *= 2;
  return size;
}

// Everything that depends on both the sample rate and the visible range.
function configureBins(sampleRate) {
  binHz = sampleRate / fftSize;
  numBins = fftSize / 2;
  rowBinRanges = buildRowBinRanges();
  // Leave a bin of headroom each side so the interpolation can read neighbours.
  peakBinLo = Math.max(1, Math.floor(minFreq / binHz));
  peakBinHi = Math.max(peakBinLo, Math.min(numBins - 2, Math.ceil(maxFreq / binHz)));
}

function buildRowBinRanges() {
  const ranges = new Array(DISPLAY_ROWS);
  for (let r = 0; r < DISPLAY_ROWS; r++) {
    const fHigh = freqForRowEdge(r);
    const fLow = freqForRowEdge(r + 1);
    let b0 = Math.floor(fLow / binHz);
    let b1 = Math.ceil(fHigh / binHz);
    b0 = Math.max(0, Math.min(numBins - 1, b0));
    b1 = Math.max(b0 + 1, Math.min(numBins, b1));
    // Fractional bin at the row's center, for rows narrower than one bin.
    ranges[r] = [b0, b1, freqForRow(r) / binHz];
  }
  return ranges;
}

recomputeMapping();

// ===========================================================================
// History ring
// ===========================================================================
function clearHistory() {
  dbRing.fill(SILENT_DB);
  colCeilRing.fill(MANUAL_CEIL_DB);
  colPeakHz.fill(0);
  colPeakDb.fill(SILENT_DB);
  writeIndex = 0;
}

// Capture one column of the spectrum into the ring at writeIndex.
function captureColumn() {
  analyser.getFloatFrequencyData(freqData);
  const base = writeIndex * DISPLAY_ROWS;
  let colMax = -Infinity;

  for (let r = 0; r < DISPLAY_ROWS; r++) {
    const [b0, b1, centerBin] = rowBinRanges[r];
    // The analyser hands back dB per bin; work in the magnitude domain so a row
    // spanning many bins behaves like the offline analyzer's row average.
    let mag;
    if (b1 - b0 >= 2) {
      let sum = 0;
      for (let b = b0; b < b1; b++) sum += Math.pow(10, freqData[b] / 20);
      mag = sum / (b1 - b0);
    } else {
      // Row finer than the FFT: interpolate between neighbouring bins so a
      // zoomed-in view shades smoothly instead of banding into flat blocks.
      const lo = Math.max(0, Math.min(numBins - 1, Math.floor(centerBin)));
      const hi = Math.min(numBins - 1, lo + 1);
      const f = Math.min(1, Math.max(0, centerBin - lo));
      const mLo = Math.pow(10, freqData[lo] / 20);
      mag = mLo + (Math.pow(10, freqData[hi] / 20) - mLo) * f;
    }
    const db = 20 * Math.log10(mag + 1e-12);
    dbRing[base + r] = db;
    if (db > colMax) colMax = db;
  }

  // Peak frequency for this column, taken from the raw FFT bins rather than the
  // display rows and refined by parabolic interpolation, so the trace lands on
  // the actual frequency instead of a row or a semitone.
  let peakBin = -1, peakDb = -Infinity;
  for (let b = peakBinLo; b <= peakBinHi; b++) {
    if (freqData[b] > peakDb) {
      peakDb = freqData[b];
      peakBin = b;
    }
  }
  let peakHz = 0;
  if (peakBin > 0 && isFinite(peakDb)) {
    const yLeft = freqData[peakBin - 1];
    const yMid = freqData[peakBin];
    const yRight = freqData[peakBin + 1];
    const denom = yLeft - 2 * yMid + yRight;
    const delta = isFinite(denom) && denom !== 0
      ? Math.max(-0.5, Math.min(0.5, (0.5 * (yLeft - yRight)) / denom))
      : 0;
    peakHz = (peakBin + delta) * binHz;
  }
  colPeakHz[writeIndex] = peakHz;
  colPeakDb[writeIndex] = isFinite(peakDb) ? peakDb : SILENT_DB;

  // Adaptive ceiling: jump up quickly on a transient, drift down slowly, and
  // never sink so far that a silent room blooms into full-brightness noise.
  if (isFinite(colMax)) {
    const k = colMax > autoCeilDb ? 0.35 : 0.015;
    autoCeilDb = Math.max(-90, autoCeilDb + (colMax - autoCeilDb) * k);
  }

  colCeilRing[writeIndex] = autoCeilDb;
  writeIndex = (writeIndex + 1) % HISTORY_COLUMNS;
}

// Top of the color scale for one ring column. Auto uses the level captured with
// that column; Gain is a manual offset the user applies to the whole view.
function ceilForColumn(c, gainDb) {
  return (autoLevelBox.checked ? colCeilRing[c] : MANUAL_CEIL_DB) - gainDb;
}

// ===========================================================================
// Rendering
// ===========================================================================
const imgCanvas = document.createElement('canvas');
imgCanvas.width = HISTORY_COLUMNS;
imgCanvas.height = DISPLAY_ROWS;
const imgCtx = imgCanvas.getContext('2d');
const imgData = imgCtx.createImageData(HISTORY_COLUMNS, DISPLAY_ROWS);
const imgPixels = new Uint32Array(imgData.data.buffer);

// Paint the ring into imgCanvas, oldest column on the left, newest on the right.
function colorizeHistory(gainDb, rangeDb) {
  const invRange = 255 / Math.max(1e-6, rangeDb);
  for (let x = 0; x < HISTORY_COLUMNS; x++) {
    const col = (writeIndex + x) % HISTORY_COLUMNS;
    const src = col * DISPLAY_ROWS;
    const floorDb = ceilForColumn(col, gainDb) - rangeDb;
    for (let r = 0; r < DISPLAY_ROWS; r++) {
      const v = (dbRing[src + r] - floorDb) * invRange;
      const idx = v <= 0 ? 0 : v >= 255 ? 255 : v | 0;
      imgPixels[r * HISTORY_COLUMNS + x] = COLOR_LUT[idx];
    }
  }
  imgCtx.putImageData(imgData, 0, 0);
}

function fitCanvasToDisplaySize(c) {
  const dpr = window.devicePixelRatio || 1;
  const rect = c.getBoundingClientRect();
  const w = Math.max(1, Math.round(rect.width * dpr));
  const h = Math.max(1, Math.round(rect.height * dpr));
  if (c.width !== w || c.height !== h) {
    c.width = w;
    c.height = h;
  }
  return dpr;
}

// Nearest note to the newest usable peak - only used to emphasise the label in
// the left gutter, so the reading stays legible while the trace itself is exact.
function newestPeakMidi(gainDb, rangeDb) {
  const c = (writeIndex - 1 + HISTORY_COLUMNS) % HISTORY_COLUMNS;
  const hz = colPeakHz[c];
  if (!hz) return null;
  const ceilDb = ceilForColumn(c, gainDb);
  if (colPeakDb[c] < ceilDb - rangeDb * (1 - PEAK_GATE)) return null;
  return Math.round(69 + 12 * Math.log2(hz / 440));
}

function draw() {
  const dpr = fitCanvasToDisplaySize(canvas);
  const w = canvas.width;
  const h = canvas.height;
  const gutter = LABEL_GUTTER * dpr;
  const axisH = TIME_AXIS_HEIGHT * dpr;
  const plotW = w - gutter;
  const plotH = h - axisH;

  ctx.fillStyle = '#0b0d12';
  ctx.fillRect(0, 0, w, h);
  if (plotW <= 0 || plotH <= 0) return;

  const gainDb = parseFloat(gainSlider.value);
  const rangeDb = parseFloat(rangeSlider.value);

  colorizeHistory(gainDb, rangeDb);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(imgCanvas, 0, 0, HISTORY_COLUMNS, DISPLAY_ROWS, gutter, 0, plotW, plotH);

  drawNoteAxis(dpr, gutter, plotW, plotH, newestPeakMidi(gainDb, rangeDb));
  drawTimeAxis(dpr, gutter, plotW, plotH, axisH);
  drawPeakTrace(dpr, gutter, plotW, plotH, gainDb, rangeDb);
  drawNowLine(dpr, gutter, plotW, plotH);
  drawHoverReadout(dpr, gutter, plotW, plotH);
}

function drawNoteAxis(dpr, gutter, plotW, plotH, highlightMidi) {
  ctx.save();
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'right';

  // With a tall axis there is no room to label every semitone; thin out the
  // labels (never the gridlines) so they stay readable.
  const pxPerSemitone = plotH / (maxMidi - minMidi + 1);
  const labelEvery = pxPerSemitone >= 11 * dpr ? 1 : pxPerSemitone >= 5 * dpr ? 3 : 12;

  for (let midi = minMidi; midi <= maxMidi; midi++) {
    const y = (rowForFreq(midiToFreq(midi)) / DISPLAY_ROWS) * plotH;
    const isC = midi % 12 === 0;
    const isHighlighted = midi === highlightMidi;

    // Gridlines stay uniform; the strongest note is shown by the trace itself
    // and by emphasising this note's label in the gutter.
    ctx.strokeStyle = isC ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,0.05)';
    ctx.lineWidth = 1 * dpr;
    ctx.beginPath();
    ctx.moveTo(gutter, y);
    ctx.lineTo(gutter + plotW, y);
    ctx.stroke();

    if (!isHighlighted && !isC && (midi - minMidi) % labelEvery !== 0) continue;
    ctx.fillStyle = isHighlighted ? 'rgba(255,255,255,1)' : 'rgba(255,255,255,0.5)';
    ctx.font = `${isHighlighted || isC ? 'bold ' : ''}${(isC ? 11 : 10) * dpr}px -apple-system, sans-serif`;
    // The two selected notes sit exactly on the plot edges, so nudge their
    // labels inward instead of letting them clip.
    const labelY = Math.min(Math.max(y, 7 * dpr), plotH - 7 * dpr);
    ctx.fillText(noteName(midi), gutter - 8 * dpr, labelY);
  }
  ctx.restore();
}

// Distance from the nearest semitone, 0 (dead on) to 50 cents (quarter-tone,
// as far from a note as a frequency can get).
function centsOffNote(hz) {
  const exact = 69 + 12 * Math.log2(hz / 440);
  return Math.abs(exact - Math.round(exact)) * 100;
}

// White on the note, red a quarter-tone away.
function tuningColor(cents, alpha) {
  const t = Math.min(1, Math.max(0, cents / 50));
  const g = Math.round(255 - 175 * t);
  const b = Math.round(255 - 185 * t);
  return `rgba(255, ${g}, ${b}, ${alpha})`;
}

// Trace over the spectrogram following the strongest frequency through time.
// One point per history column, placed at the interpolated peak frequency - not
// snapped to a note - and broken wherever the peak drops below the gate so it
// never connects across silence. Each segment is tinted by how far that peak
// sits from the nearest semitone, so intonation reads off the color.
const traceX = new Float32Array(HISTORY_COLUMNS);
const traceY = new Float32Array(HISTORY_COLUMNS);
const traceCents = new Float32Array(HISTORY_COLUMNS);
const traceOk = new Uint8Array(HISTORY_COLUMNS);

function drawPeakTrace(dpr, gutter, plotW, plotH, gainDb, rangeDb) {
  const gateOffset = rangeDb * (1 - PEAK_GATE);

  for (let x = 0; x < HISTORY_COLUMNS; x++) {
    const col = (writeIndex + x) % HISTORY_COLUMNS;
    const hz = colPeakHz[col];
    const audible = hz > 0 && colPeakDb[col] >= ceilForColumn(col, gainDb) - gateOffset;
    traceOk[x] = audible ? 1 : 0;
    if (!audible) continue;
    traceX[x] = gutter + ((x + 0.5) / HISTORY_COLUMNS) * plotW;
    traceY[x] = (rowForFreq(hz) / DISPLAY_ROWS) * plotH;
    traceCents[x] = centsOffNote(hz);
  }

  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  // Dark under-stroke in a single pass, so the tinted line stays readable over
  // the brightest parts of the spectrogram.
  ctx.strokeStyle = 'rgba(0,0,0,0.5)';
  ctx.lineWidth = 3.5 * dpr;
  ctx.beginPath();
  let drawing = false;
  for (let x = 0; x < HISTORY_COLUMNS; x++) {
    if (!traceOk[x]) {
      drawing = false;
      continue;
    }
    if (drawing) ctx.lineTo(traceX[x], traceY[x]);
    else ctx.moveTo(traceX[x], traceY[x]);
    drawing = true;
  }
  ctx.stroke();

  // Then one stroke per segment, each with its own tuning color.
  ctx.lineWidth = 1.5 * dpr;
  for (let x = 1; x < HISTORY_COLUMNS; x++) {
    if (!traceOk[x] || !traceOk[x - 1]) continue;
    ctx.strokeStyle = tuningColor((traceCents[x] + traceCents[x - 1]) / 2, 0.95);
    ctx.beginPath();
    ctx.moveTo(traceX[x - 1], traceY[x - 1]);
    ctx.lineTo(traceX[x], traceY[x]);
    ctx.stroke();
  }

  drawPeakHead(dpr, gutter, plotW, plotH, gainDb, gateOffset);
  ctx.restore();
}

// Marker and readout at the live end of the trace.
function drawPeakHead(dpr, gutter, plotW, plotH, gainDb, gateOffset) {
  const col = (writeIndex - 1 + HISTORY_COLUMNS) % HISTORY_COLUMNS;
  const hz = colPeakHz[col];
  if (!hz || colPeakDb[col] < ceilForColumn(col, gainDb) - gateOffset) return;

  const px = gutter + ((HISTORY_COLUMNS - 0.5) / HISTORY_COLUMNS) * plotW;
  const py = (rowForFreq(hz) / DISPLAY_ROWS) * plotH;

  const exact = 69 + 12 * Math.log2(hz / 440);
  const midi = Math.round(exact);
  const cents = Math.round((exact - midi) * 100);
  const label = `${hz.toFixed(1)} Hz · ${noteName(midi)}${cents >= 0 ? '+' : ''}${cents}¢`;
  // Marker and readout carry the same tuning color as the trace.
  const tint = tuningColor(Math.abs(cents), 1);

  ctx.fillStyle = tint;
  ctx.beginPath();
  ctx.arc(px, py, 3 * dpr, 0, Math.PI * 2);
  ctx.fill();

  ctx.font = `bold ${11 * dpr}px -apple-system, sans-serif`;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  const boxW = ctx.measureText(label).width + 10 * dpr;
  const right = px - 8 * dpr;
  ctx.fillStyle = 'rgba(11,13,18,0.75)';
  ctx.fillRect(right - boxW, py - 9 * dpr, boxW, 18 * dpr);
  ctx.fillStyle = tint;
  ctx.fillText(label, right - 5 * dpr, py);
}

function drawTimeAxis(dpr, gutter, plotW, plotH, axisH) {
  ctx.save();
  ctx.fillStyle = '#0b0d12';
  ctx.fillRect(0, plotH, gutter + plotW, axisH);
  ctx.font = `${11 * dpr}px -apple-system, sans-serif`;
  ctx.textBaseline = 'top';
  ctx.textAlign = 'center';

  for (let s = -HISTORY_SECONDS; s <= 0; s++) {
    const x = gutter + ((s + HISTORY_SECONDS) / HISTORY_SECONDS) * plotW;
    if (s !== 0) {
      ctx.strokeStyle = 'rgba(255,255,255,0.10)';
      ctx.lineWidth = 1 * dpr;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, plotH);
      ctx.stroke();
    }
    ctx.fillStyle = s === 0 ? '#4fc3f7' : '#7b8494';
    const label = s === 0 ? 'now' : `${s}s`;
    // Keep the end labels inside the canvas instead of half off it.
    ctx.textAlign = s === 0 ? 'right' : s === -HISTORY_SECONDS ? 'left' : 'center';
    ctx.fillText(label, x, plotH + 6 * dpr);
  }
  ctx.restore();
}

function drawNowLine(dpr, gutter, plotW, plotH) {
  ctx.save();
  ctx.strokeStyle = '#4fc3f7';
  ctx.lineWidth = 2 * dpr;
  ctx.beginPath();
  ctx.moveTo(gutter + plotW - dpr, 0);
  ctx.lineTo(gutter + plotW - dpr, plotH);
  ctx.stroke();
  ctx.restore();
}

function drawHoverReadout(dpr, gutter, plotW, plotH) {
  if (hoverX === null || hoverY === null) return;
  const x = hoverX * dpr;
  const y = hoverY * dpr;
  if (x < gutter || x > gutter + plotW || y < 0 || y > plotH) return;

  ctx.save();
  ctx.strokeStyle = 'rgba(255,255,255,0.35)';
  ctx.lineWidth = 1 * dpr;
  ctx.beginPath();
  ctx.moveTo(gutter, y);
  ctx.lineTo(gutter + plotW, y);
  ctx.moveTo(x, 0);
  ctx.lineTo(x, plotH);
  ctx.stroke();

  const row = (y / plotH) * DISPLAY_ROWS;
  const freq = Math.pow(2, logMax - (row / DISPLAY_ROWS) * (logMax - logMin));
  const midi = Math.round(69 + 12 * Math.log2(freq / 440));
  const cents = Math.round((69 + 12 * Math.log2(freq / 440) - midi) * 100);
  const tAgo = ((x - gutter) / plotW - 1) * HISTORY_SECONDS;
  const label = `${freq.toFixed(1)} Hz · ${noteName(midi)}${cents >= 0 ? '+' : ''}${cents}¢ · ${tAgo.toFixed(2)}s`;

  ctx.font = `${12 * dpr}px -apple-system, sans-serif`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  const pad = 8 * dpr;
  const metrics = ctx.measureText(label);
  ctx.fillStyle = 'rgba(11,13,18,0.78)';
  ctx.fillRect(gutter + pad - 4 * dpr, pad - 3 * dpr, metrics.width + 8 * dpr, 19 * dpr);
  ctx.fillStyle = '#4fc3f7';
  ctx.fillText(label, gutter + pad, pad);
  ctx.restore();
}

// Draw a single frame when the render loop is not running (idle, frozen-ish
// states, resizes, control changes).
function requestDraw() {
  if (!running) draw();
}

// ===========================================================================
// Level meter
// ===========================================================================
function updateLevel() {
  analyser.getFloatTimeDomainData(timeData);
  const n = Math.min(2048, timeData.length);
  const start = timeData.length - n;
  let sum = 0;
  for (let i = start; i < timeData.length; i++) sum += timeData[i] * timeData[i];
  const rms = Math.sqrt(sum / n);
  levelDb = 20 * Math.log10(rms + 1e-9);
  const pct = Math.min(100, Math.max(0, ((levelDb + 60) / 60) * 100));
  levelInner.style.width = `${pct}%`;
  levelInner.classList.toggle('hot', levelDb > -3);
}

// ===========================================================================
// Capture loop
// ===========================================================================
function loop() {
  if (!running) return;
  const now = performance.now();

  if (!frozen) {
    // A backgrounded tab can stall this loop for seconds; rather than
    // back-filling the history with stale spectra, start fresh.
    if (now - nextColumnTime > HISTORY_SECONDS * 1000) {
      clearHistory();
      nextColumnTime = now;
    }
    while (now >= nextColumnTime) {
      captureColumn();
      nextColumnTime += COLUMN_MS;
    }
  }

  updateLevel();
  if (mode === 'spectrogram') draw();
  else if (mode === 'tuner') tunerFrame(now);
  rafHandle = requestAnimationFrame(loop);
}

// ===========================================================================
// Mic plumbing
// ===========================================================================
// With a fixed scale the exact dB window matters, so spell it out.
function updateScaleText() {
  const gainDb = parseFloat(gainSlider.value);
  const rangeDb = parseFloat(rangeSlider.value);
  if (autoLevelBox.checked) {
    scaleText.textContent = `Auto level · ${rangeDb} dB range · gain ${gainDb >= 0 ? '+' : ''}${gainDb} dB`;
  } else {
    const ceilDb = MANUAL_CEIL_DB - gainDb;
    scaleText.textContent = `Fixed scale · ${(ceilDb - rangeDb).toFixed(0)} to ${ceilDb.toFixed(0)} dBFS`;
  }
}

// Re-fit the analyser to the current range. Called at start and whenever the
// axis changes, so the window always matches what is on screen.
function applyAnalysisResolution() {
  if (!audioCtx || !analyser) return;
  const next = chooseFftSize(audioCtx.sampleRate);
  if (next !== fftSize || !freqData || freqData.length !== next / 2) {
    fftSize = next;
    analyser.fftSize = fftSize;
    freqData = new Float32Array(analyser.frequencyBinCount);
    timeData = new Float32Array(analyser.fftSize);
  }
  configureBins(audioCtx.sampleRate);
}

function updateListeningStatus() {
  if (!running || !audioCtx) return;
  const sr = audioCtx.sampleRate;
  setStatus(
    `Listening · ${currentDeviceLabel} · ${sr} Hz · FFT ${fftSize} ` +
    `(${(sr / fftSize).toFixed(2)} Hz/bin, ${((fftSize / sr) * 1000).toFixed(0)} ms window) · ` +
    `bins ${peakBinLo}–${peakBinHi} in range · ${HISTORY_SECONDS}s history`
  );
}

function setStatus(text, isError) {
  statusText.textContent = text;
  statusText.classList.toggle('error', !!isError);
}

async function refreshDeviceList() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return;
  const devices = await navigator.mediaDevices.enumerateDevices();
  const inputs = devices.filter((d) => d.kind === 'audioinput');
  const current = deviceSelect.value;
  deviceSelect.innerHTML = '<option value="">Default input</option>';
  inputs.forEach((d, i) => {
    const opt = document.createElement('option');
    opt.value = d.deviceId;
    opt.textContent = d.label || `Microphone ${i + 1}`;
    deviceSelect.appendChild(opt);
  });
  if (current && inputs.some((d) => d.deviceId === current)) deviceSelect.value = current;
}

async function startMic() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    setStatus('This browser has no getUserMedia support.', true);
    return;
  }

  try {
    const deviceId = deviceSelect.value;
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        // A spectrogram wants the raw signal, not a cleaned-up voice call.
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
      },
    });
  } catch (err) {
    const msg = err && err.name === 'NotAllowedError'
      ? 'Microphone permission denied. Allow it via the padlock in the address bar, then press Start again.'
      : err && err.name === 'NotFoundError'
        ? 'No microphone found.'
        : `Could not open the microphone: ${err && err.message ? err.message : err}`;
    setStatus(msg, true);
    hint.textContent = 'Microphone unavailable';
    hint.hidden = false;
    tunerMessage(err && err.name === 'NotAllowedError' ? 'Microphone permission denied' : 'Microphone unavailable');
    return;
  }

  audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  if (audioCtx.state === 'suspended') await audioCtx.resume();

  analyser = audioCtx.createAnalyser();
  analyser.smoothingTimeConstant = 0; // no temporal blur; the history is the time axis
  sourceNode = audioCtx.createMediaStreamSource(stream);
  sourceNode.connect(analyser);       // analyser only, so nothing is played back

  applyAnalysisResolution();

  clearHistory();
  autoCeilDb = -30;
  nextColumnTime = performance.now();
  running = true;
  frozen = false;

  startBtn.textContent = '■ Stop mic';
  startBtn.classList.add('recording');
  freezeBtn.disabled = false;
  freezeBtn.textContent = '❚❚ Freeze';
  hint.hidden = true;

  currentDeviceLabel =
    deviceSelect.options[deviceSelect.selectedIndex]?.textContent || 'input';
  updateListeningStatus();

  refreshDeviceList(); // labels are only exposed once permission is granted
  micStarted();
  rafHandle = requestAnimationFrame(loop);
}

function stopMic() {
  running = false;
  frozen = false;
  if (rafHandle) cancelAnimationFrame(rafHandle);
  rafHandle = null;
  if (sourceNode) sourceNode.disconnect();
  if (stream) stream.getTracks().forEach((t) => t.stop());
  if (audioCtx) audioCtx.close();
  sourceNode = null;
  stream = null;
  audioCtx = null;
  analyser = null;

  startBtn.textContent = '● Start mic';
  startBtn.classList.remove('recording');
  freezeBtn.disabled = true;
  freezeBtn.textContent = '❚❚ Freeze';
  levelInner.style.width = '0%';
  levelInner.classList.remove('hot');
  setStatus(mode === 'spectrogram' ? 'Microphone stopped. The last 5 seconds stay on screen.' : 'Microphone stopped.');
  micStopped();
  draw();
}

// ===========================================================================
// UI wiring
// ===========================================================================
startBtn.addEventListener('click', () => {
  if (running) stopMic();
  else startMic();
});

freezeBtn.addEventListener('click', () => {
  if (!running) return;
  frozen = !frozen;
  freezeBtn.textContent = frozen ? '▶ Resume' : '❚❚ Freeze';
  if (!frozen) nextColumnTime = performance.now();
});

deviceSelect.addEventListener('change', async () => {
  if (!running) return;
  stopMic();
  await startMic();
});

// Fill both dropdowns with every semitone in the offered range.
function populateNoteSelects() {
  for (const sel of [lowSelect, highSelect]) {
    for (let midi = AXIS_LOW_LIMIT_MIDI; midi <= AXIS_HIGH_LIMIT_MIDI; midi++) {
      const hz = midiToFreq(midi);
      const opt = document.createElement('option');
      opt.value = String(midi);
      opt.textContent = `${noteName(midi)} (${hz < 1000 ? hz.toFixed(1) : Math.round(hz)} Hz)`;
      sel.appendChild(opt);
    }
  }
  lowSelect.value = String(DEFAULT_LOW_MIDI);
  highSelect.value = String(DEFAULT_HIGH_MIDI);
}

// Adopt the picked notes as the axis edges, nudging the other end out of the
// way if the two would cross or close in tighter than MIN_AXIS_SPAN.
function applyAxisRange(changed) {
  let lo = parseInt(lowSelect.value, 10);
  let hi = parseInt(highSelect.value, 10);

  if (hi - lo < MIN_AXIS_SPAN) {
    if (changed === 'low') {
      hi = Math.min(AXIS_HIGH_LIMIT_MIDI, lo + MIN_AXIS_SPAN);
      lo = Math.min(lo, hi - MIN_AXIS_SPAN);
    } else {
      lo = Math.max(AXIS_LOW_LIMIT_MIDI, hi - MIN_AXIS_SPAN);
      hi = Math.max(hi, lo + MIN_AXIS_SPAN);
    }
    lowSelect.value = String(lo);
    highSelect.value = String(hi);
  }

  minMidi = lo;
  maxMidi = hi;
  recomputeMapping();      // also re-fits the FFT to the new span
  updateListeningStatus();
  clearHistory(); // rows mean different frequencies now, so the old ring is stale
  requestDraw();
}

populateNoteSelects();
lowSelect.addEventListener('change', () => applyAxisRange('low'));
highSelect.addEventListener('change', () => applyAxisRange('high'));

[autoLevelBox, gainSlider, rangeSlider].forEach((el) => {
  el.addEventListener('input', () => {
    updateScaleText();
    requestDraw();
  });
});

canvas.addEventListener('pointermove', (e) => {
  const rect = canvas.getBoundingClientRect();
  hoverX = e.clientX - rect.left;
  hoverY = e.clientY - rect.top;
  requestDraw();
});

canvas.addEventListener('pointerleave', () => {
  hoverX = hoverY = null;
  requestDraw();
});

document.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const tag = e.target && e.target.tagName;
  const typing = tag === 'INPUT' && e.target.type !== 'range' && e.target.type !== 'checkbox';
  if (typing) return;
  if (e.code === 'Space') {
    e.preventDefault();
    if (mode === 'metronome') toggleMetronome();
    else if (mode === 'tuner') startBtn.click();
    else if (running) freezeBtn.click();
    else startBtn.click();
  } else if (e.code === 'KeyT' && mode === 'metronome') {
    e.preventDefault();
    tapTempo();
  }
});

window.addEventListener('resize', requestDraw);
window.addEventListener('beforeunload', () => {
  if (running) stopMic();
  if (metro.running) stopMetronome();
});

if (location.protocol === 'file:') {
  setStatus(
    'Opened from file:// — Chrome blocks microphone access there. Serve the folder ' +
    '(e.g. "python3 -m http.server 8000") and open http://localhost:8000/mic.html.',
    true
  );
}

// ===========================================================================
// Modes: Spectrogram (default) / Tuner / Metronome
//
// The tuner reads the same microphone stream and AnalyserNode as the
// spectrogram (the capture loop above keeps running in either mode); it runs a
// YIN pitch detector on the analyser's waveform, which finds the fundamental
// rather than the loudest harmonic. The metronome needs no microphone: it has
// its own AudioContext and a lookahead scheduler on the audio clock.
// ===========================================================================
const PREFS_KEY = 'mic.prefs.v1';
const MODES = ['spectrogram', 'tuner', 'metronome'];
const TUNER_SESSION_S = 20;
const METRO_SESSION_S = 30;

function readPrefs() {
  try { return JSON.parse(localStorage.getItem(PREFS_KEY)) || {}; } catch (_) { return {}; }
}
// Merge into whatever is already stored, so other keys survive.
function savePrefs(patch) {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify({ ...readPrefs(), ...patch })); } catch (_) {}
}
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

let mode = 'spectrogram';
const modeTabs = document.getElementById('modeTabs');
const pageTitle = document.getElementById('pageTitle');
const tunerView = document.getElementById('tunerView');
const metroView = document.getElementById('metroView');
const TITLES = { spectrogram: 'Live Mic Spectrogram', tuner: 'Tuner', metronome: 'Metronome' };

function setMode(next, { updateUrl = true } = {}) {
  if (!MODES.includes(next)) next = 'spectrogram';
  const prev = mode;
  if (prev === next && document.body.classList.contains('mode-' + next)) return;
  if (prev === 'metronome' && next !== 'metronome' && metro.running) stopMetronome();
  if (prev === 'tuner' && next !== 'tuner') endSession('tuner');
  // The metronome has no mic controls, so don't leave the mic running unseen.
  if (next === 'metronome' && running) stopMic();

  mode = next;
  MODES.forEach((m) => document.body.classList.toggle('mode-' + m, m === next));
  modeTabs.querySelectorAll('button').forEach((b) => {
    const on = b.dataset.mode === next;
    b.setAttribute('aria-selected', on ? 'true' : 'false');
    b.tabIndex = on ? 0 : -1;
  });
  tunerView.hidden = next !== 'tuner';
  metroView.hidden = next !== 'metronome';
  pageTitle.textContent = TITLES[next];
  document.title = next === 'spectrogram' ? 'Live Mic Spectrogram' : `${TITLES[next]} · Live pitch`;

  if (next === 'tuner') {
    if (frozen) freezeBtn.click();
    if (running) beginSession('tuner');
    else tunerMessage('Press “Start mic”, then play or sing a note');
    resetTuner();
    drawTunerHistory(performance.now());
  }
  if (next === 'spectrogram') requestDraw();
  if (running) updateListeningStatus();
  else if (next === 'tuner' && !statusText.classList.contains('error')) setStatus('Press “Start mic” to tune.');
  else if (next === 'spectrogram' && !statusText.classList.contains('error')) setStatus('Press “Start mic” to begin.');

  if (updateUrl) {
    const url = new URL(location.href);
    if (next === 'spectrogram') url.searchParams.delete('mode');
    else url.searchParams.set('mode', next);
    history.replaceState(null, '', url);
  }
}

modeTabs.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-mode]');
  if (b) setMode(b.dataset.mode);
});
// Arrow keys move between the tabs.
modeTabs.addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
  const i = MODES.indexOf(mode) + (e.key === 'ArrowRight' ? 1 : -1);
  const next = MODES[(i + MODES.length) % MODES.length];
  setMode(next);
  modeTabs.querySelector(`[data-mode="${next}"]`).focus();
  e.preventDefault();
});

// ----- Practice sessions ---------------------------------------------------------
// A tuner session over 20 s or a metronome session over 30 s counts as one
// practice item; with ?step= the first one (or ?goal= of them) finishes the step.
const sessions = { tuner: null, metronome: null };
let sessionsDone = 0;
let stepCompleted = false;

function beginSession(kind) {
  if (!sessions[kind]) sessions[kind] = { start: performance.now(), logged: false };
}
function checkSessions() {
  for (const kind of ['tuner', 'metronome']) {
    const s = sessions[kind];
    if (!s || s.logged) continue;
    const need = kind === 'tuner' ? TUNER_SESSION_S : METRO_SESSION_S;
    if ((performance.now() - s.start) / 1000 >= need) {
      s.logged = true;
      sessionsDone++;
      if (window.Practice) {
        Practice.log('mic');
        const goal = Practice.goal && Practice.goal > 0 ? Practice.goal : 1;
        if (Practice.step && !stepCompleted && sessionsDone >= goal) {
          stepCompleted = true;
          Practice.completeStep(Practice.step, kind === 'tuner' ? 'Tuning session done.' : 'Metronome session done.');
        }
      }
    }
  }
}
function endSession(kind) {
  checkSessions();
  sessions[kind] = null;
}
setInterval(checkSessions, 1000);

function updateBusy() {
  if (window.Practice) Practice.busy = running || metro.running;
}

function micStarted() {
  updateBusy();
  if (mode === 'tuner') {
    beginSession('tuner');
    resetTuner();
    tunerMessage('Listening… play or sing a note');
  }
}
function micStopped() {
  endSession('tuner');
  updateBusy();
  resetTuner();
  tunerMessage('Press “Start mic”, then play or sing a note');
  drawTunerHistory(performance.now());
}

// ===========================================================================
// Tuner
// ===========================================================================
const tnDisplay = document.getElementById('tnDisplay');
const tnNote = document.getElementById('tnNote');
const tnOctave = document.getElementById('tnOctave');
const tnHz = document.getElementById('tnHz');
const tnCents = document.getElementById('tnCents');
const tnDirection = document.getElementById('tnDirection');
const tnNeedle = document.getElementById('tnNeedle');
const tnZone = document.getElementById('tnZone');
const tnTicks = document.getElementById('tnTicks');
const tnHistory = document.getElementById('tnHistory');
const tnHistCtx = tnHistory.getContext('2d');
const refValue = document.getElementById('refValue');
const targetSelect = document.getElementById('targetSelect');

const NOTE_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const TUNER_MIN_HZ = 40;         // E1 is 41.2 Hz (bass guitar's low string)
const TUNER_MAX_HZ = 1600;
const TUNER_GATE_DB = -52;       // quieter than this is treated as silence
const TUNER_CLARITY = 0.82;      // 1 - YIN dip; below this the sound isn't pitched enough
const TUNER_EVERY_MS = 40;       // 25 detections a second
const TUNER_HOLD_MS = 700;       // keep the last reading this long after the sound stops
const IN_TUNE_CENTS = 5;
const GAUGE_DEG = 68;            // needle swing at ±50 cents
const HISTORY_S = 8;

const prefs0 = readPrefs();
let refA4 = clamp(Math.round(Number(prefs0.a4) || 440), 430, 450);
let targetMidi = Number.isInteger(prefs0.target) ? prefs0.target : null;

const tuner = {
  lastRun: 0,
  lastHeard: 0,
  recent: [],         // last few raw readings (fractional MIDI), for a median
  smooth: null,       // smoothed fractional MIDI
  history: [],        // { t, cents, midi } for the strip
  buf: null,
  diff: null,
};

function resetTuner() {
  tuner.recent.length = 0;
  tuner.smooth = null;
  tuner.lastHeard = 0;
  showTunerIdle();
}

function tunerMessage(text) {
  tnHz.textContent = text;
}

// Fractional MIDI number relative to the chosen A4.
const hzToMidi = (hz) => 69 + 12 * Math.log2(hz / refA4);
const midiToHzRef = (m) => refA4 * Math.pow(2, (m - 69) / 12);

// YIN (de Cheveigné & Kawahara 2002): difference function, cumulative mean
// normalisation, absolute threshold, parabolic refinement. Returns
// { hz, clarity } or null.
function detectPitch(data, sampleRate) {
  const tauMin = Math.max(2, Math.floor(sampleRate / TUNER_MAX_HZ));
  let tauMax = Math.floor(sampleRate / TUNER_MIN_HZ);
  let W = Math.min(1024, Math.floor(data.length / 2));
  tauMax = Math.min(tauMax, data.length - W - 2);
  if (tauMax <= tauMin + 2) return null;
  // Use the newest samples.
  const off = data.length - W - tauMax - 1;
  if (!tuner.diff || tuner.diff.length < tauMax + 2) tuner.diff = new Float32Array(tauMax + 2);
  const d = tuner.diff;
  d[0] = 1;
  let cum = 0;
  for (let tau = 1; tau <= tauMax; tau++) {
    let sum = 0;
    for (let j = 0; j < W; j++) {
      const v = data[off + j] - data[off + j + tau];
      sum += v * v;
    }
    cum += sum;
    d[tau] = cum > 0 ? (sum * tau) / cum : 1;
  }
  const threshold = 1 - TUNER_CLARITY;
  let tau = -1;
  for (let t = tauMin; t < tauMax; t++) {
    if (d[t] < threshold) {
      while (t + 1 < tauMax && d[t + 1] < d[t]) t++;
      tau = t;
      break;
    }
  }
  if (tau < 0) return null;
  const a = d[tau - 1], b = d[tau], c = d[tau + 1];
  const denom = a - 2 * b + c;
  const shift = denom > 0 ? clamp((a - c) / (2 * denom), -1, 1) : 0;
  return { hz: sampleRate / (tau + shift), clarity: 1 - b };
}

function median(arr) {
  const s = arr.slice().sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function tunerFrame(now) {
  if (now - tuner.lastRun >= TUNER_EVERY_MS && analyser) {
    tuner.lastRun = now;
    const n = analyser.fftSize;
    if (!tuner.buf || tuner.buf.length !== n) tuner.buf = new Float32Array(n);
    analyser.getFloatTimeDomainData(tuner.buf);
    // Level of the part YIN looks at.
    const span = Math.min(n, 4096);
    let sum = 0;
    for (let i = n - span; i < n; i++) sum += tuner.buf[i] * tuner.buf[i];
    const db = 20 * Math.log10(Math.sqrt(sum / span) + 1e-9);
    const res = db > TUNER_GATE_DB ? detectPitch(tuner.buf, audioCtx.sampleRate) : null;
    if (res) acceptReading(hzToMidi(res.hz), now);
    else if (tuner.smooth !== null && now - tuner.lastHeard > TUNER_HOLD_MS) {
      tuner.smooth = null;
      tuner.recent.length = 0;
      showTunerIdle(true);
    }
  }
  drawTunerHistory(now);
}

function acceptReading(m, now) {
  // A new note (or an octave jump) restarts the smoothing so the readout moves at once.
  if (tuner.smooth !== null && Math.abs(m - tuner.smooth) > 0.6) {
    tuner.recent.length = 0;
    tuner.smooth = null;
  }
  tuner.recent.push(m);
  if (tuner.recent.length > 5) tuner.recent.shift();
  const med = median(tuner.recent);
  tuner.smooth = tuner.smooth === null ? med : tuner.smooth + (med - tuner.smooth) * 0.35;
  tuner.lastHeard = now;
  showTunerReading(tuner.smooth, now);
}

function showTunerReading(m, now) {
  const nearest = Math.round(m);
  const ref = targetMidi !== null ? targetMidi : nearest;
  const cents = (m - ref) * 100;
  const hz = midiToHzRef(m);
  tnNote.textContent = NOTE_NAMES[((nearest % 12) + 12) % 12];
  tnOctave.textContent = String(Math.floor(nearest / 12) - 1);
  tnHz.textContent = targetMidi !== null
    ? `${hz.toFixed(1)} Hz · target ${NOTE_NAMES[((targetMidi % 12) + 12) % 12]}${Math.floor(targetMidi / 12) - 1} (${midiToHzRef(targetMidi).toFixed(1)} Hz)`
    : `${hz.toFixed(1)} Hz`;
  const rc = Math.round(cents);
  tnCents.textContent = `${rc > 0 ? '+' : rc < 0 ? '−' : '±'}${Math.abs(rc)} cents`;
  const abs = Math.abs(cents);
  tnDisplay.classList.remove('idle');
  tnDisplay.classList.toggle('intune', abs <= IN_TUNE_CENTS);
  tnDisplay.classList.toggle('close', abs > IN_TUNE_CENTS && abs <= 20);
  tnDisplay.classList.toggle('off', abs > 20);
  if (abs <= IN_TUNE_CENTS) tnDirection.textContent = 'In tune';
  else if (abs > 50 && targetMidi !== null) {
    const semis = Math.round(Math.abs(m - targetMidi));
    tnDirection.textContent = `${cents < 0 ? 'Go higher' : 'Go lower'}${semis >= 1 ? ` · ${semis} semitone${semis === 1 ? '' : 's'} away` : ''}`;
  } else tnDirection.textContent = cents < 0 ? 'Flat · tune up' : 'Sharp · tune down';
  tnNeedle.style.transform = `rotate(${(clamp(cents, -50, 50) / 50) * GAUGE_DEG}deg)`;

  tuner.history.push({ t: now, cents, midi: nearest });
  pruneHistory(now);
}

function showTunerIdle(keepNote) {
  tnDisplay.classList.remove('intune', 'close', 'off');
  tnDisplay.classList.add('idle');
  if (!keepNote) { tnNote.textContent = '–'; tnOctave.textContent = ''; }
  tnCents.innerHTML = '&nbsp;';
  tnDirection.innerHTML = '&nbsp;';
  tnNeedle.style.transform = 'rotate(0deg)';
  if (running && keepNote) tnHz.textContent = 'Listening…';
}

function pruneHistory(now) {
  const cutoff = now - HISTORY_S * 1000;
  let i = 0;
  while (i < tuner.history.length && tuner.history[i].t < cutoff) i++;
  if (i) tuner.history.splice(0, i);
}

function drawTunerHistory(now) {
  if (mode !== 'tuner') return;
  const dpr = fitCanvasToDisplaySize(tnHistory);
  const w = tnHistory.width, h = tnHistory.height;
  const c = tnHistCtx;
  c.clearRect(0, 0, w, h);
  const yFor = (cents) => h / 2 - (clamp(cents, -50, 50) / 50) * (h / 2 - 6 * dpr);
  // In-tune band and centre line.
  c.fillStyle = 'rgba(102, 187, 106, 0.14)';
  c.fillRect(0, yFor(IN_TUNE_CENTS), w, yFor(-IN_TUNE_CENTS) - yFor(IN_TUNE_CENTS));
  c.strokeStyle = 'rgba(255,255,255,0.18)';
  c.lineWidth = 1 * dpr;
  c.beginPath();
  c.moveTo(0, h / 2); c.lineTo(w, h / 2);
  c.stroke();
  c.fillStyle = 'rgba(138,147,163,0.7)';
  c.font = `${10 * dpr}px -apple-system, sans-serif`;
  c.textBaseline = 'top';
  c.fillText('sharp', 6 * dpr, 4 * dpr);
  c.textBaseline = 'bottom';
  c.fillText('flat', 6 * dpr, h - 3 * dpr);

  pruneHistory(now);
  const pts = tuner.history;
  if (!pts.length) return;
  const xFor = (t) => w - ((now - t) / (HISTORY_S * 1000)) * w;
  c.lineWidth = 2 * dpr;
  c.lineJoin = 'round';
  c.lineCap = 'round';
  for (let i = 1; i < pts.length; i++) {
    const p0 = pts[i - 1], p1 = pts[i];
    // Break across silences and note changes.
    if (p1.t - p0.t > 200 || p1.midi !== p0.midi && targetMidi === null) continue;
    const a = Math.abs((p0.cents + p1.cents) / 2);
    c.strokeStyle = a <= IN_TUNE_CENTS ? '#7ee08a' : a <= 20 ? '#e9d67a' : '#ff8a86';
    c.beginPath();
    c.moveTo(xFor(p0.t), yFor(p0.cents));
    c.lineTo(xFor(p1.t), yFor(p1.cents));
    c.stroke();
  }
}

// Gauge: ticks every 10 cents, labels at −50 / 0 / +50, the ±5 cent zone.
function buildGauge() {
  const cx = 160, cy = 164, r = 140;
  const ns = 'http://www.w3.org/2000/svg';
  const pt = (deg, rad) => {
    const a = (deg - 90) * Math.PI / 180;
    return [cx + rad * Math.cos(a), cy + rad * Math.sin(a)];
  };
  for (let cents = -50; cents <= 50; cents += 5) {
    const deg = (cents / 50) * GAUGE_DEG;
    const major = cents % 50 === 0;
    const mid = cents % 10 === 0;
    const [x1, y1] = pt(deg, r - (major ? 18 : mid ? 12 : 7));
    const [x2, y2] = pt(deg, r);
    const line = document.createElementNS(ns, 'line');
    line.setAttribute('x1', x1.toFixed(1)); line.setAttribute('y1', y1.toFixed(1));
    line.setAttribute('x2', x2.toFixed(1)); line.setAttribute('y2', y2.toFixed(1));
    if (major) line.setAttribute('class', 'major');
    if (!mid && !major) line.style.opacity = '0.6';
    tnTicks.appendChild(line);
    if (major) {
      const [tx, ty] = pt(deg, r + 14);
      const text = document.createElementNS(ns, 'text');
      text.setAttribute('x', tx.toFixed(1)); text.setAttribute('y', (ty + 4).toFixed(1));
      text.textContent = cents === 0 ? '0' : cents < 0 ? '−50' : '+50';
      tnTicks.appendChild(text);
    }
  }
  const z = (IN_TUNE_CENTS / 50) * GAUGE_DEG;
  const [ax, ay] = pt(-z, r + 2), [bx, by] = pt(z, r + 2);
  const [cx2, cy2] = pt(z, r - 30), [dx, dy] = pt(-z, r - 30);
  tnZone.setAttribute('d',
    `M${ax.toFixed(1)},${ay.toFixed(1)} A${r + 2},${r + 2} 0 0 1 ${bx.toFixed(1)},${by.toFixed(1)} ` +
    `L${cx2.toFixed(1)},${cy2.toFixed(1)} A${r - 30},${r - 30} 0 0 0 ${dx.toFixed(1)},${dy.toFixed(1)} Z`);
}

function setRef(v) {
  refA4 = clamp(Math.round(v), 430, 450);
  refValue.textContent = `${refA4} Hz`;
  document.getElementById('refDown').disabled = refA4 <= 430;
  document.getElementById('refUp').disabled = refA4 >= 450;
  savePrefs({ a4: refA4 });
  fillTargetOptions();
  tuner.recent.length = 0;
  tuner.smooth = null;
}

function fillTargetOptions() {
  const keep = targetMidi;
  targetSelect.innerHTML = '<option value="">Nearest note</option>';
  for (let m = 28; m <= 96; m++) {   // E1 .. C7
    const opt = document.createElement('option');
    opt.value = String(m);
    opt.textContent = `${NOTE_NAMES[m % 12]}${Math.floor(m / 12) - 1} · ${midiToHzRef(m).toFixed(1)} Hz`;
    targetSelect.appendChild(opt);
  }
  targetSelect.value = keep === null ? '' : String(keep);
}

targetSelect.addEventListener('change', () => {
  targetMidi = targetSelect.value === '' ? null : parseInt(targetSelect.value, 10);
  savePrefs({ target: targetMidi });
  tuner.history.length = 0;
});

// ===========================================================================
// Metronome
// ===========================================================================
const mtBeats = document.getElementById('mtBeats');
const mtBpm = document.getElementById('mtBpm');
const mtMarking = document.getElementById('mtMarking');
const bpmSlider = document.getElementById('bpmSlider');
const beatsValue = document.getElementById('beatsValue');
const subChips = document.getElementById('subChips');
const metroBtn = document.getElementById('metroBtn');
const tapBtn = document.getElementById('tapBtn');

const LOOKAHEAD_MS = 25;        // how often the scheduler wakes up
const SCHEDULE_AHEAD_S = 0.12;  // how far ahead it books clicks on the audio clock
const HIDDEN_AHEAD_S = 1.5;     // background tabs wake timers only ~once a second

const metro = {
  ctx: null,
  out: null,
  noise: null,
  running: false,
  bpm: clamp(Math.round(Number(prefs0.bpm) || 120), 30, 240),
  beats: clamp(Math.round(Number(prefs0.beats) || 4), 1, 12),
  sub: [1, 2, 3, 4].includes(prefs0.sub) ? prefs0.sub : 1,
  nextTime: 0,
  beat: 0,
  subIdx: 0,
  timer: null,
  raf: null,
  queue: [],       // clicks booked but not yet shown: { time, beat, sub }
  log: [],         // booked clicks, for testing: { time, beat, sub }
  shownBeat: -1,
};

function tempoMarking(bpm) {
  if (bpm < 40) return 'Grave';
  if (bpm < 60) return 'Largo';
  if (bpm < 66) return 'Larghetto';
  if (bpm < 76) return 'Adagio';
  if (bpm < 108) return 'Andante';
  if (bpm < 120) return 'Moderato';
  if (bpm < 168) return 'Allegro';
  if (bpm < 177) return 'Vivace';
  if (bpm < 200) return 'Presto';
  return 'Prestissimo';
}

function setBpm(v) {
  metro.bpm = clamp(Math.round(v), 30, 240);
  mtBpm.textContent = String(metro.bpm);
  bpmSlider.value = String(metro.bpm);
  mtMarking.textContent = tempoMarking(metro.bpm);
  document.getElementById('bpmDown').disabled = metro.bpm <= 30;
  document.getElementById('bpmUp').disabled = metro.bpm >= 240;
  savePrefs({ bpm: metro.bpm });
}

function setBeats(v) {
  metro.beats = clamp(Math.round(v), 1, 12);
  beatsValue.textContent = String(metro.beats);
  document.getElementById('beatsDown').disabled = metro.beats <= 1;
  document.getElementById('beatsUp').disabled = metro.beats >= 12;
  if (metro.beat >= metro.beats) metro.beat = 0;
  mtBeats.innerHTML = '';
  for (let i = 0; i < metro.beats; i++) {
    const d = document.createElement('span');
    d.className = 'mtDot' + (i === 0 && metro.beats > 1 ? ' accent' : '');
    mtBeats.appendChild(d);
  }
  metro.shownBeat = -1;
  savePrefs({ beats: metro.beats });
}

function setSub(v) {
  metro.sub = [1, 2, 3, 4].includes(v) ? v : 1;
  if (metro.subIdx >= metro.sub) metro.subIdx = 0;
  subChips.querySelectorAll('button').forEach((b) => {
    const on = Number(b.dataset.sub) === metro.sub;
    b.setAttribute('aria-checked', on ? 'true' : 'false');
    b.tabIndex = on ? 0 : -1;
  });
  savePrefs({ sub: metro.sub });
}

function ensureMetroAudio() {
  if (metro.ctx) return metro.ctx;
  const ac = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' });
  metro.ctx = ac;
  metro.out = ac.createGain();
  metro.out.gain.value = 0.9;
  metro.out.connect(ac.destination);
  // 60 ms of white noise, generated once, for the click's attack.
  const len = Math.floor(ac.sampleRate * 0.06);
  metro.noise = ac.createBuffer(1, len, ac.sampleRate);
  const ch = metro.noise.getChannelData(0);
  for (let i = 0; i < len; i++) ch[i] = Math.random() * 2 - 1;
  return ac;
}

// One click: a short pitched blip plus a filtered noise tick, woodblock-ish.
// Accent (first beat) is higher and louder; subdivisions are softer and lower.
function scheduleClick(time, kind) {
  const ac = metro.ctx;
  const spec = kind === 'accent' ? { f: 1760, vol: 0.9, dec: 0.06 }
    : kind === 'beat' ? { f: 1175, vol: 0.62, dec: 0.045 }
      : { f: 880, vol: 0.28, dec: 0.03 };

  const osc = ac.createOscillator();
  osc.type = 'triangle';
  osc.frequency.setValueAtTime(spec.f, time);
  osc.frequency.exponentialRampToValueAtTime(spec.f * 0.92, time + spec.dec);
  const g = ac.createGain();
  g.gain.setValueAtTime(0.0001, time);
  g.gain.exponentialRampToValueAtTime(spec.vol, time + 0.0015);
  g.gain.exponentialRampToValueAtTime(0.0001, time + spec.dec);
  osc.connect(g).connect(metro.out);
  osc.start(time);
  osc.stop(time + spec.dec + 0.02);

  const n = ac.createBufferSource();
  n.buffer = metro.noise;
  const bp = ac.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.value = spec.f * 2.2;
  bp.Q.value = 1.4;
  const ng = ac.createGain();
  ng.gain.setValueAtTime(spec.vol * 0.7, time);
  ng.gain.exponentialRampToValueAtTime(0.0001, time + 0.018);
  n.connect(bp).connect(ng).connect(metro.out);
  n.start(time);
  n.stop(time + 0.03);
}

function scheduler() {
  const ac = metro.ctx;
  const ahead = document.hidden ? HIDDEN_AHEAD_S : SCHEDULE_AHEAD_S;
  // If the clock ran past us (a stalled tab), skip ahead instead of firing a burst.
  if (metro.nextTime < ac.currentTime - 0.05) metro.nextTime = ac.currentTime + 0.05;
  while (metro.nextTime < ac.currentTime + ahead) {
    const kind = metro.subIdx > 0 ? 'sub' : metro.beat === 0 && metro.beats > 1 ? 'accent' : 'beat';
    scheduleClick(metro.nextTime, kind);
    const entry = { time: metro.nextTime, beat: metro.beat, sub: metro.subIdx };
    metro.queue.push(entry);
    metro.log.push(entry);
    if (metro.log.length > 4000) metro.log.splice(0, 1000);
    // Advance by one subdivision of the current tempo (read each step, so tempo
    // changes take effect on the next click).
    metro.nextTime += 60 / metro.bpm / metro.sub;
    metro.subIdx++;
    if (metro.subIdx >= metro.sub) {
      metro.subIdx = 0;
      metro.beat = (metro.beat + 1) % metro.beats;
    }
  }
}

function metroVisual() {
  if (!metro.running) return;
  const ac = metro.ctx;
  const now = ac.currentTime - (ac.outputLatency || ac.baseLatency || 0);
  let cur = null;
  while (metro.queue.length && metro.queue[0].time <= now) cur = metro.queue.shift();
  if (cur && cur.sub === 0 && cur.beat !== metro.shownBeat) showBeat(cur.beat);
  metro.raf = requestAnimationFrame(metroVisual);
}

function showBeat(b) {
  metro.shownBeat = b;
  const dots = mtBeats.children;
  for (let i = 0; i < dots.length; i++) dots[i].classList.toggle('on', i === b);
}

async function startMetronome() {
  const ac = ensureMetroAudio();
  if (ac.state === 'suspended') { try { await ac.resume(); } catch (_) {} }
  metro.running = true;
  metro.beat = 0;
  metro.subIdx = 0;
  metro.queue.length = 0;
  metro.nextTime = ac.currentTime + 0.08;
  scheduler();
  metro.timer = setInterval(scheduler, LOOKAHEAD_MS);
  metro.raf = requestAnimationFrame(metroVisual);
  metroBtn.textContent = 'Stop';
  metroBtn.classList.add('recording');
  beginSession('metronome');
  updateBusy();
}

function stopMetronome() {
  metro.running = false;
  clearInterval(metro.timer);
  metro.timer = null;
  if (metro.raf) cancelAnimationFrame(metro.raf);
  metro.raf = null;
  metro.queue.length = 0;
  // Silence anything already booked by swapping in a fresh output node.
  if (metro.ctx) {
    const old = metro.out;
    old.gain.setValueAtTime(0, metro.ctx.currentTime);
    setTimeout(() => old.disconnect(), 300);
    metro.out = metro.ctx.createGain();
    metro.out.gain.value = 0.9;
    metro.out.connect(metro.ctx.destination);
  }
  showBeat(-1);
  metroBtn.textContent = 'Start';
  metroBtn.classList.remove('recording');
  endSession('metronome');
  updateBusy();
}

function toggleMetronome() {
  if (metro.running) stopMetronome();
  else startMetronome();
}

// Tap tempo: average the gaps between the last few taps.
const taps = [];
let tapFlash = null;
function tapTempo() {
  const t = performance.now();
  if (taps.length && t - taps[taps.length - 1] > 2000) taps.length = 0;
  taps.push(t);
  if (taps.length > 6) taps.shift();
  if (taps.length >= 2) {
    const avg = (taps[taps.length - 1] - taps[0]) / (taps.length - 1);
    setBpm(60000 / avg);
  }
  tapBtn.classList.add('tapped');
  clearTimeout(tapFlash);
  tapFlash = setTimeout(() => tapBtn.classList.remove('tapped'), 120);
}
tapBtn.addEventListener('pointerdown', (e) => { if (e.button === 0) tapTempo(); });
tapBtn.addEventListener('click', (e) => { if (e.detail === 0) tapTempo(); }); // keyboard Enter

// −/+ buttons: a press steps once, holding repeats.
function stepperButton(id, fn) {
  const el = document.getElementById(id);
  let delay = null, rep = null;
  const stop = () => { clearTimeout(delay); clearInterval(rep); delay = rep = null; };
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    fn();
    stop();
    delay = setTimeout(() => { rep = setInterval(() => { if (el.disabled) stop(); else fn(); }, 70); }, 420);
  });
  ['pointerup', 'pointerleave', 'pointercancel', 'blur'].forEach((t) => el.addEventListener(t, stop));
  el.addEventListener('click', (e) => { if (e.detail === 0) fn(); });
  el.addEventListener('contextmenu', (e) => e.preventDefault());
}
stepperButton('bpmDown', () => setBpm(metro.bpm - 1));
stepperButton('bpmUp', () => setBpm(metro.bpm + 1));
stepperButton('beatsDown', () => setBeats(metro.beats - 1));
stepperButton('beatsUp', () => setBeats(metro.beats + 1));
stepperButton('refDown', () => setRef(refA4 - 1));
stepperButton('refUp', () => setRef(refA4 + 1));

bpmSlider.addEventListener('input', () => setBpm(Number(bpmSlider.value)));
subChips.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-sub]');
  if (b) setSub(Number(b.dataset.sub));
});
subChips.addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
  const opts = [1, 2, 3, 4];
  const i = (opts.indexOf(metro.sub) + (e.key === 'ArrowRight' ? 1 : 3)) % 4;
  setSub(opts[i]);
  subChips.querySelector(`[data-sub="${opts[i]}"]`).focus();
  e.preventDefault();
});
metroBtn.addEventListener('click', (e) => {
  // Space is handled globally; ignore the synthetic click it would also cause.
  toggleMetronome();
});

document.addEventListener('visibilitychange', () => {
  if (metro.running && !document.hidden) scheduler();
});

// For tests and debugging in the console.
window.micDebug = { metro, tuner, detectPitch, get mode() { return mode; } };

function initModes() {
  buildGauge();
  setRef(refA4);
  setBpm(metro.bpm);
  setBeats(metro.beats);
  setSub(metro.sub);
  const requested = new URLSearchParams(location.search).get('mode');
  setMode(MODES.includes(requested) ? requested : 'spectrogram', { updateUrl: false });
  window.addEventListener('resize', () => { if (mode === 'tuner') drawTunerHistory(performance.now()); });
}

// initial idle paint
updateScaleText();
initModes();
draw();
