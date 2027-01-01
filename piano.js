// A grand piano generated in the browser: no audio files are downloaded.
//
// Each note is rendered once into an AudioBuffer by additive synthesis, using the
// features that make a real piano's spectrogram look the way it does:
//   - inharmonic partials: stiff strings put overtone n at n·f0·√(1 + B·n²), so
//     the overtones run slightly sharp, more so in the treble;
//   - a hammer that strikes about 1/7 along the string, which shapes how strong
//     each overtone is;
//   - higher overtones dying away faster than lower ones;
//   - two-stage decay: a quick drop after the strike, then a long quiet sustain;
//   - two slightly detuned strings per note, which gives the slow shimmer (beats);
//   - a short felt-hammer thump at the start;
//   - a generated room reverb.
//
// Notes are rendered every 2 semitones and the ones between are pitch-shifted by
// a semitone on playback. Rendering happens in small slices so the page stays
// responsive, and Piano.ready only becomes true once every note exists and the
// audio output is actually running.
(function () {
  const LOW = 28, HIGH = 100, STEP = 2;   // E1 … E7
  const SYNTH = 'v6';                     // bump when renderNote changes, to rebuild caches
  const RATE = 24000;                     // up to 10 kHz of overtones; keeps memory down

  const state = {
    ac: null, out: null, buffers: new Map(),
    progress: 0, built: false, running: false, listeners: new Set(),
    indicator: null, building: null,
  };

  const hz = (m) => 440 * Math.pow(2, (m - 69) / 12);

  // Small deterministic random generator, so every note sounds the same each visit.
  function rng(seed) {
    let s = seed >>> 0;
    return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  }

  // Bandpass-style resonance added to a signal in place (RBJ biquad, 0 dB peak).
  function addResonance(y, freq, q, gain) {
    const w = 2 * Math.PI * freq / RATE, alpha = Math.sin(w) / (2 * q);
    const a0 = 1 + alpha;
    const b0 = alpha / a0, b2 = -alpha / a0, a1 = -2 * Math.cos(w) / a0, a2 = (1 - alpha) / a0;
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < y.length; i++) {
      const x = y[i];
      const v = b0 * x + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1; x1 = x; y2 = y1; y1 = v;
      y[i] = x + gain * v;
    }
  }

  function renderNote(ac, midi) {
    const f0 = hz(midi);
    const rand = rng(midi * 7919 + 17);
    const low = Math.max(0, Math.min(1, (60 - midi) / 32));   // 1 in the deep bass, 0 from middle C up
    // Time constants (seconds to fall to 1/e) for the slow and fast stages.
    // A grand's long strings and large soundboard sustain longer than an upright's.
    const tauSlow = Math.min(12, Math.max(0.5, 5.2 * Math.pow(262 / f0, 0.6)));
    const tauFast = tauSlow / 4.5;
    const length = Math.min(4.5, Math.max(1.5, tauSlow * 1.5)); // notes are damped long before this
    const n = Math.floor(length * RATE);
    const buf = ac.createBuffer(1, n, RATE);
    const y = buf.getChannelData(0);

    // String stiffness. Grand strings are long, so less stiff than an upright's:
    // overtones sit closer to true multiples, which is why a grand sounds so in tune.
    const B = 0.00007 * Math.pow(10, (midi - 33) / 58);
    const strike = 1 / 8.3;                                // hammer position
    const nyq = Math.min(10000, RATE * 0.45);
    // Bass strings are rich in overtones; treble strings are close to pure.
    const slope = 0.45 + 0.85 * Math.max(0, Math.min(1, (midi - 28) / 68));
    // Bright 'bite' in the attack that mellows as the note rings on.
    const brightAttack = 6500 + f0 * 6;
    const brightSustain = 2600 + f0 * 3;
    // Three strings per note from the tenor up, two in the low bass, one at the bottom.
    const spread = 0.4 + rand() * 0.8;                     // cents between strings
    const strings = midi < 34 ? [[0, 1]]
      : midi < 48 ? [[-spread / 2, 0.52], [spread / 2, 0.48]]
      : [[-spread, 0.34], [spread * 0.15, 0.36], [spread * 0.9, 0.30]];

    for (let p = 1; p <= 56; p++) {
      const fp = p * f0 * Math.sqrt(1 + B * p * p);
      if (fp >= nyq) break;
      let amp = (Math.abs(Math.sin(Math.PI * p * strike)) + 0.06) / Math.pow(p, slope);
      // A bass note's fundamental is weaker than its next few overtones.
      if (p === 1) amp *= 1 - 0.5 * low;
      if (p === 2) amp *= 1 - 0.15 * low;
      const ampFast = amp * Math.exp(-fp / brightAttack);
      const ampSlow = amp * Math.exp(-fp / brightSustain);
      if (ampFast < 1e-4) continue;
      // Higher partials decay faster.
      const k = 1 + (p - 1) * 0.07 + fp / 3400;
      const rs = Math.exp(-1 / (RATE * tauSlow / k));
      const rf = Math.exp(-1 / (RATE * tauFast / k));
      // One hammer strikes all of a note's strings at once, so they start in step;
      // the shimmer comes later, as their slightly different tunings drift apart.
      const phase = rand() * Math.PI * 2;
      for (const [cents, share] of strings) {
        const w = 2 * Math.PI * fp * Math.pow(2, cents / 1200) / RATE;
        // Damped oscillators by recurrence: y[k+1] = 2r·cos(w)·y[k] − r²·y[k−1].
        for (const [r, a0] of [[rf, ampFast * 0.62], [rs, ampSlow * 0.38]]) {
          const a = a0 * share;
          if (a < 1e-6) continue;
          const c = 2 * r * Math.cos(w), r2 = r * r;
          let y1 = a * Math.sin(phase), y0 = a * r * Math.sin(phase + w);
          y[0] += y1;
          if (n > 1) y[1] += y0;
          // Stop once this partial has faded below hearing (saves most of the work).
          const end = Math.min(n, Math.ceil(Math.log(1e-5 / a) / Math.log(r)));
          for (let i = 2; i < end; i++) {
            const v = c * y0 - r2 * y1;
            y[i] += v;
            y1 = y0; y0 = v;
          }
        }
      }
    }

    // Felt hammer thump: a faint, short burst of low-passed noise (two filter
    // stages so it stays a low knock rather than a click across every frequency).
    const thumpLen = Math.floor(0.025 * RATE);
    const cut = Math.min(0.3, (f0 * 3) / RATE);
    let lp1 = 0, lp2 = 0;
    for (let i = 0; i < thumpLen; i++) {
      lp1 += cut * ((rand() * 2 - 1) - lp1);
      lp2 += cut * (lp1 - lp2);
      y[i] += lp2 * 0.5 * Math.exp(-i / (0.005 * RATE));
    }

    // Soundboard: a few broad wooden body resonances colour every note.
    // A grand's soundboard is large, so its body resonances sit low and broad.
    [[82, 2, 0.4], [175, 2.5, 0.45], [380, 3, 0.3], [880, 3, 0.2], [2000, 2.5, 0.14]]
      .forEach(([f, q, g]) => addResonance(y, f, q, g));

    // Soft 4 ms attack and a fade out at the very end.
    const att = Math.floor(0.004 * RATE), tail = Math.floor(0.15 * RATE);
    for (let i = 0; i < n; i++) {
      if (i < att) y[i] *= 0.5 - 0.5 * Math.cos(Math.PI * i / att);   // smooth onset, no click
      if (i > n - tail) y[i] *= (n - i) / tail;
    }

    // Match loudness as a small speaker hears it: measure the level above ~250 Hz
    // over the first 0.4 s, so bass notes aren't quiet on phones and laptops.
    const m = Math.min(n, Math.floor(0.4 * RATE));
    const hpA = Math.exp(-2 * Math.PI * 250 / RATE);
    let prevX = 0, hp = 0, sum = 0, peak = 0;
    for (let i = 0; i < m; i++) {
      hp = hpA * (hp + y[i] - prevX);
      prevX = y[i];
      sum += hp * hp;
    }
    for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(y[i]));
    const rms = Math.sqrt(sum / m) || 1e-9;
    const gain = Math.min(0.2 / rms, 0.95 / peak);   // loudness target, never clipping
    for (let i = 0; i < n; i++) y[i] *= gain;
    return buf;
  }

  function makeReverb(ac) {
    // A small concert hall, with the open lid's reflections arriving first.
    const len = Math.floor(3.0 * ac.sampleRate);
    const ir = ac.createBuffer(2, len, ac.sampleRate);
    const pre = Math.floor(0.022 * ac.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = ir.getChannelData(ch);
      const rand = rng(99 + ch * 31);
      let lp = 0;
      for (let i = pre; i < len; i++) {
        const t = (i - pre) / ac.sampleRate;
        // Darker as it decays, like a real room.
        const cut = 0.5 * Math.exp(-t * 1.4) + 0.04;
        lp += cut * ((rand() * 2 - 1) - lp);
        d[i] = lp * Math.exp(-t / 0.7) * (t < 0.015 ? t / 0.015 : 1);
      }
      // A few early reflections off nearby walls.
      [0.011, 0.019, 0.027, 0.041, 0.053].forEach((dt, j) => {
        const k = pre + Math.floor((dt + (ch ? 0.003 : 0)) * ac.sampleRate);
        if (k < len) d[k] += (j % 2 ? -1 : 1) * 0.5 / (j + 1);
      });
    }
    const conv = ac.createConvolver();
    conv.buffer = ir;
    return conv;
  }

  function emit() {
    const s = { progress: state.progress, built: state.built, ready: api.ready };
    state.listeners.forEach((fn) => fn(s));
    paintIndicator();
  }

  // Optional floating status pill, for pages without their own loading UI.
  function paintIndicator() {
    const el = state.indicator;
    if (!el) return;
    // Once the notes exist, the first tap starts the sound, so there's nothing to show.
    if (state.built) { el.hidden = true; return; }
    el.hidden = false;
    el.querySelector('span').textContent = `Generating piano sounds… ${Math.round(state.progress * 100)}%`;
    el.querySelector('i').style.width = `${Math.round(state.progress * 100)}%`;
  }
  function pulseIndicator() {
    const el = state.indicator;
    if (!el) return;
    el.classList.remove('pulse');
    void el.offsetWidth;
    el.classList.add('pulse');
  }

  // Generated notes are kept in IndexedDB, so later visits skip the work.
  const DB_NAME = 'piano-cache', STORE = 'notes';
  const cacheKey = () => `${SYNTH}-${RATE}-${LOW}-${HIGH}-${STEP}`;
  function openDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  async function loadCached() {
    try {
      const db = await openDb();
      const data = await new Promise((resolve, reject) => {
        const req = db.transaction(STORE).objectStore(STORE).get(cacheKey());
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      db.close();
      return data || null;
    } catch (_) { return null; }
  }
  async function saveCache(notes) {
    try {
      const db = await openDb();
      const tx = db.transaction(STORE, 'readwrite');
      const store = tx.objectStore(STORE);
      store.clear();   // drop notes from older versions of the synth
      store.put(notes, cacheKey());
      tx.oncomplete = () => db.close();
    } catch (_) { /* private browsing etc.: just regenerate next time */ }
  }

  async function build() {
    const ac = state.ac;
    const notes = [];
    for (let m = LOW; m <= HIGH; m += STEP) notes.push(m);

    const cached = await loadCached();
    if (cached && notes.every((m) => cached[m])) {
      notes.forEach((m) => {
        const buf = ac.createBuffer(1, cached[m].length, RATE);
        buf.copyToChannel(cached[m], 0);
        state.buffers.set(m, buf);
      });
      state.progress = 1;
      state.built = true;
      emit();
      return;
    }

    // Build the middle of the keyboard first: that's what gets played most.
    notes.sort((a, b) => Math.abs(a - 60) - Math.abs(b - 60));
    for (let i = 0; i < notes.length; i++) {
      state.buffers.set(notes[i], renderNote(ac, notes[i]));
      state.progress = (i + 1) / notes.length;
      emit();
      await new Promise((r) => setTimeout(r, 0)); // let the page breathe
    }
    state.built = true;
    emit();
    const store = {};
    state.buffers.forEach((buf, m) => { store[m] = buf.getChannelData(0); });
    saveCache(store);
  }

  function watchRunning() {
    const ac = state.ac;
    const update = () => {
      const was = state.running;
      state.running = ac.state === 'running';
      if (was !== state.running) emit();
    };
    ac.addEventListener('statechange', update);
    update();
    // Browsers only let audio start from a tap or key press.
    const unlock = () => { if (ac.state !== 'running') ac.resume().then(update, () => {}); };
    ['pointerdown', 'keydown', 'touchend'].forEach((t) => window.addEventListener(t, unlock, { capture: true, passive: true }));
  }

  const api = {
    // Call once per page. Returns a promise that settles when every note is built.
    init({ indicator = true } = {}) {
      if (state.building) return state.building;
      // Let iPhones play even with the silent switch on (Safari 16.4+).
      try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (_) {}
      const ac = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' });
      state.ac = ac;
      const dry = ac.createGain();
      const wet = ac.createGain();
      dry.gain.value = 0.9;
      wet.gain.value = 0.3;
      // A little low-end warmth, then gentle compression to keep chords even.
      const warm = ac.createBiquadFilter();
      warm.type = 'lowshelf';
      warm.frequency.value = 220;
      warm.gain.value = 3;
      const comp = ac.createDynamicsCompressor();
      comp.threshold.value = -16;
      comp.ratio.value = 3;
      comp.attack.value = 0.005;
      comp.release.value = 0.2;
      dry.connect(warm);
      const rev = makeReverb(ac);
      wet.connect(rev).connect(warm);
      warm.connect(comp).connect(ac.destination);
      state.out = { dry, wet };
      if (indicator) {
        const el = document.createElement('div');
        el.id = 'pianoStatus';
        el.setAttribute('role', 'status');
        el.innerHTML = '<span></span><b><i></i></b>';
        document.body.appendChild(el);
        state.indicator = el;
      }
      watchRunning();
      emit();
      state.building = build();
      return state.building;
    },

    get ready() { return state.built && state.running; },
    get progress() { return state.progress; },
    get context() { return state.ac; },
    get now() { return state.ac ? state.ac.currentTime : 0; },

    onChange(fn) { state.listeners.add(fn); fn({ progress: state.progress, built: state.built, ready: api.ready }); return () => state.listeners.delete(fn); },

    get built() { return state.built; },

    // Start the audio output (must follow a tap or key press). Resolves once it's running.
    resume() {
      const ac = state.ac;
      if (!ac) return Promise.reject(new Error('Piano.init() was not called'));
      if (ac.state === 'running') return Promise.resolve();
      return ac.resume().then(() => { state.running = ac.state === 'running'; emit(); });
    },

    // Run fn when the piano can sound: now if ready, after the audio starts if the
    // notes are built, otherwise not at all (the loading indicator pulses instead).
    when(fn) {
      if (api.ready) { fn(); return true; }
      if (state.built) { api.resume().then(() => { if (api.ready) fn(); }, () => {}); return true; }
      pulseIndicator();
      return false;
    },

    pulse: () => pulseIndicator(),

    // Play one note. Returns a handle with stop(), for "Stop" buttons.
    play(midi, when, dur, vol = 0.25) {
      if (!api.ready) return null;
      const ac = state.ac;
      const m = Math.max(LOW, Math.min(HIGH, Math.round(midi)));
      const base = m - ((m - LOW) % STEP);
      const buf = state.buffers.get(base) || state.buffers.get(base + STEP);
      const src = ac.createBufferSource();
      src.buffer = buf;
      src.playbackRate.value = Math.pow(2, (midi - base) / 12);
      const g = ac.createGain();
      g.gain.value = vol;
      src.connect(g);
      // Low notes a little to the left, high notes to the right, as at the keyboard.
      let out = g;
      if (ac.createStereoPanner) {
        const pan = ac.createStereoPanner();
        pan.pan.value = Math.max(-0.6, Math.min(0.6, (midi - 62) / 55));
        g.connect(pan);
        out = pan;
      }
      out.connect(state.out.dry);
      out.connect(state.out.wet);
      src.start(when);
      // Dampers: the note fades quickly when the key is let go. The top of a real
      // piano has no dampers, so those notes just ring out.
      if (midi < 89) {
        g.gain.setValueAtTime(vol, when + dur);
        g.gain.setTargetAtTime(0, when + dur, 0.11);
        src.stop(when + dur + 0.9);
      }
      return {
        stop() {
          try {
            const t = ac.currentTime;
            g.gain.cancelScheduledValues(t);
            g.gain.setValueAtTime(g.gain.value, t);
            g.gain.setTargetAtTime(0, t, 0.03);
            src.stop(t + 0.2);
          } catch (_) {}
        },
        source: src,
      };
    },
  };

  window.Piano = api;
})();
