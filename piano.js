// A piano generated in the browser: no audio files are downloaded.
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
  const SYNTH = 'v3';                     // bump when renderNote changes, to rebuild caches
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

  function renderNote(ac, midi) {
    const f0 = hz(midi);
    const rand = rng(midi * 7919 + 17);
    // Time constants (seconds to fall to 1/e) for the slow and fast stages.
    const tauSlow = Math.min(8, Math.max(0.35, 3.4 * Math.pow(262 / f0, 0.62)));
    const tauFast = tauSlow / 5.5;
    const length = Math.min(3.2, Math.max(1.3, tauSlow * 2.2)); // notes are damped long before this
    const n = Math.floor(length * RATE);
    const buf = ac.createBuffer(1, n, RATE);
    const y = buf.getChannelData(0);

    const B = 0.00012 * Math.pow(10, (midi - 33) / 62);   // string stiffness
    const strike = 1 / 7;                                  // hammer position
    const nyq = Math.min(10000, RATE * 0.45);
    const brightness = 2600 + f0 * 5;
    const detuneCents = 0.5 + rand() * 0.7;                // second string
    const strings = midi < 34 ? [[0, 1]] : [[-detuneCents / 2, 0.55], [detuneCents / 2, 0.45]];

    for (let p = 1; p <= 48; p++) {
      const fp = p * f0 * Math.sqrt(1 + B * p * p);
      if (fp >= nyq) break;
      let amp = (Math.abs(Math.sin(Math.PI * p * strike)) + 0.04) / Math.pow(p, 0.85);
      amp *= Math.exp(-fp / brightness);
      if (amp < 1e-4) continue;
      // Higher partials decay faster.
      const k = 1 + (p - 1) * 0.11 + fp / 2600;
      const rs = Math.exp(-1 / (RATE * tauSlow / k));
      const rf = Math.exp(-1 / (RATE * tauFast / k));
      for (const [cents, share] of strings) {
        const w = 2 * Math.PI * fp * Math.pow(2, cents / 1200) / RATE;
        const phase = rand() * Math.PI * 2;
        // Damped oscillators by recurrence: y[k+1] = 2r·cos(w)·y[k] − r²·y[k−1].
        for (const [r, mix] of [[rf, 0.72], [rs, 0.28]]) {
          const a = amp * share * mix;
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

    // Soft 4 ms attack, fade out at the very end, then normalise the peak.
    const att = Math.floor(0.004 * RATE), tail = Math.floor(0.12 * RATE);
    let peak = 0;
    for (let i = 0; i < n; i++) {
      if (i < att) y[i] *= 0.5 - 0.5 * Math.cos(Math.PI * i / att);   // smooth onset, no click
      if (i > n - tail) y[i] *= (n - i) / tail;
      peak = Math.max(peak, Math.abs(y[i]));
    }
    // Bass notes read quieter to the ear; give them a little more level.
    const level = 0.8 * (1 + Math.max(0, (52 - midi) / 60));
    if (peak > 0) for (let i = 0; i < n; i++) y[i] *= level / peak;
    return buf;
  }

  function makeReverb(ac) {
    const len = Math.floor(1.9 * ac.sampleRate);
    const ir = ac.createBuffer(2, len, ac.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = ir.getChannelData(ch);
      const rand = rng(99 + ch);
      let lp = 0;
      for (let i = 0; i < len; i++) {
        const t = i / ac.sampleRate;
        // Darker as it decays, like a real room.
        const cut = 0.55 * Math.exp(-t * 1.6) + 0.05;
        lp += cut * ((rand() * 2 - 1) - lp);
        d[i] = lp * Math.exp(-t / 0.42) * (t < 0.012 ? t / 0.012 : 1);
      }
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
      wet.gain.value = 0.22;
      const comp = ac.createDynamicsCompressor();
      comp.threshold.value = -14;
      comp.ratio.value = 3;
      dry.connect(comp);
      const rev = makeReverb(ac);
      wet.connect(rev).connect(comp);
      comp.connect(ac.destination);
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
      g.connect(state.out.dry);
      g.connect(state.out.wet);
      src.start(when);
      // Dampers: the note fades quickly when the key is let go. The top of a real
      // piano has no dampers, so those notes just ring out.
      if (midi < 89) {
        g.gain.setValueAtTime(vol, when + dur);
        g.gain.setTargetAtTime(0, when + dur, 0.07);
        src.stop(when + dur + 0.6);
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
