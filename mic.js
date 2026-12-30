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
  draw();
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
  setStatus('Microphone stopped. The last 5 seconds stay on screen.');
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
  if (e.code === 'Space') {
    e.preventDefault();
    if (running) freezeBtn.click();
    else startBtn.click();
  }
});

window.addEventListener('resize', requestDraw);
window.addEventListener('beforeunload', () => {
  if (running) stopMic();
});

if (location.protocol === 'file:') {
  setStatus(
    'Opened from file:// — Chrome blocks microphone access there. Serve the folder ' +
    '(e.g. "python3 -m http.server 8000") and open http://localhost:8000/mic.html.',
    true
  );
}

// initial idle paint
updateScaleText();
draw();
