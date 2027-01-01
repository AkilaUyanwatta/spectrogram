# Spectrogram

A practice app for singers and anyone learning music. It teaches music theory, drills the circle of fifths, scores your singing against a target pitch, and shows sound as a spectrogram, from your microphone or from an audio file.

It runs entirely in the browser. There is no account, no server and no tracking. Install it once and it works offline.

**Open the app: [akilauyanwatta.github.io/spectrogram](https://akilauyanwatta.github.io/spectrogram/)**

![The Theory page: lessons on the left, a playable keyboard along the bottom](docs/theory.png)

## What's inside

### Theory
A short course you can hear, in seven sections: notes and half steps, the scale and its degrees, intervals (what "major third" and "perfect fifth" actually mean), chord types, the chords in a key, common progressions, and a practice quiz. Pick any key at the top and every example, table and chord moves into it. Anything marked ▶ plays, and the notes light up on the keyboard at the bottom. Tap two keys to see the interval between them.

The practice quiz covers intervals by ear and from notes, scale degrees, chords in a key, chord types by ear (triads, then 7th chords once you're ready) and progressions by ear. Your progress is saved, and the questions you find hard come back more often.

### Train
Sing an exercise and get a score. You hear the pattern first, then sing it while your pitch is traced over the target notes. Each run is scored on accuracy, stability and coverage, and your progress is charted per exercise.

Exercises: sustained note, five-note scale, octave scale, major arpeggio, chromatic steps, octave leaps, and C3 to G2 jumps with note lengths that change every run. Pick any root note, or turn on "Any octave" to be scored in whatever octave you sing.

- **Range**: sing your lowest and highest comfortable notes once, and every exercise picks a root that fits your voice.
- **Sing back**: the piano plays a short phrase and you sing it back, scored note by note.
- **Intervals**: hear a note, then sing a given interval above or below it.
- **Drone**: sing scales and intervals against a sustained note, with your pitch shown against it.
- **Play my take**: after a run, hear your own recording while a playhead follows your pitch trace.
- **From Spectro**: practise a melody found in one of your songs.

<p>
  <img src="docs/train.png" alt="The Train page on a laptop: the five-note scale as a lane of target notes, with the mode pills, the saved vocal range and an automatic root of D3" width="64%">
  <img src="docs/train-phone.png" alt="The Train page on a phone, set to the five-note scale" width="30%">
</p>

### Circle
Learn the circle of fifths well enough to use it, not just recite it.

- **Explore**: tap any key to see its signature, scale and its seven chords, and hear them.
- **Memory tricks**: nine ideas, each animated on the wheel, from "it's a clock" to "a key's chords are neighbours".
- **Practice**: answer by tapping the wheel with the key names hidden. Drills cover 5ths and 4ths, key signatures, relative minors, chords in a key, transposing, and building the whole circle from memory against the clock. Questions you get wrong come back more often until they stick.
- **Transpose**: type a song's chords, and the wheel finds its key and moves it to any other key, spelled correctly, with Roman numerals and playback. With your vocal range saved, it suggests keys that fit your voice.
- **Progress**: the wheel becomes a map of how well you know each key.

<p>
  <img src="docs/transpose.png" alt="Transpose mode: the chords G D Em C G D C detected in G major and moved two steps clockwise to A major" width="64%">
  <img src="docs/transpose-phone.png" alt="Transpose mode on a phone" width="30%">
</p>

<p>
  <img src="docs/circle.png" alt="The circle of fifths in Explore mode, with C major's chords highlighted" width="64%">
  <img src="docs/circle-phone.png" alt="The circle of fifths on a phone" width="30%">
</p>

### Live pitch
A real-time spectrogram of your microphone on a musical note axis, so you can see the pitches and overtones you're producing. Freeze the view, pick the note range, and adjust gain and contrast. Your pitch is traced over the spectrogram as a line coloured by how in tune it is, with the exact note, frequency and cents at the live end.

<p>
  <img src="docs/live-pitch.png" alt="Live pitch on a laptop: a sung line traced over the spectrogram, currently on D#4 at 306.1 Hz" width="64%">
  <img src="docs/live-pitch-phone.png" alt="Live pitch on a phone: a sung melody traced over the spectrogram, currently on B3 at 246.9 Hz" width="30%">
</p>

Two more modes share the page: a **Tuner** for voice or instruments (note, frequency and cents, adjustable A4, optional target note) and a **Metronome** (30–240 BPM, tap tempo, beats per bar with an accent, subdivisions).

<p>
  <img src="docs/tuner.png" alt="The tuner on a laptop reading a sung A3 at 220.8 Hz, 6 cents sharp" width="64%">
  <img src="docs/tuner-phone.png" alt="The tuner on a phone" width="30%">
</p>

### Spectro
Open an MP3 or WAV file and see its spectrogram as it plays, with an overview of the whole track to jump around in. Space plays and pauses; the arrow keys skip 5 seconds. Files are read on your device and never uploaded.

**Find melody** traces the main (usually vocal) melody over the spectrogram and splits it into notes. Pick a passage, check it with **Play melody**, then **Practise in Train** to sing it with scoring.

<p>
  <img src="docs/spectro.png" alt="Spectro on a laptop: the song Obe Sina Langa at 1:05, with the found vocal melody traced and labelled with note names, and the passage from 0:59 to 1:10 ready to practise" width="64%">
  <img src="docs/spectro-phone.png" alt="Spectro on a phone, showing the same song and melody" width="30%">
</p>

### Today
A 10-minute daily plan that links the rest together: a warm-up in your range, sing-back melodies, a few circle of fifths questions and one ear-training quiz. Each step opens the right page and ticks itself off when you finish. It also shows your streak, practice time over the last two weeks and your vocal range, and holds the settings: reading size, light or dark theme, and backup and restore of your progress.

<p>
  <img src="docs/today.png" alt="Today on a laptop: four practice steps, a 6-day streak with a chart of practice time, and a vocal range of G2 to E4" width="64%">
  <img src="docs/today-phone.png" alt="Today on a phone" width="30%">
</p>

## Install it as an app

It's a Progressive Web App, so it installs like a native app and opens on the Theory page.

- **iPhone or iPad**: open the link in Safari, tap Share, then **Add to Home Screen**.
- **Android**: open the link in Chrome, tap the ⋮ menu, then **Install app**.
- **Mac, Windows, Linux**: open the link in Chrome or Edge and click the install icon in the address bar.

After the first visit everything works offline. Your progress and settings are saved in that browser only, so they don't sync between devices. Clearing the site's data resets them.

Headphones help on Train and Live pitch: they keep the reference tone out of the microphone.

## Run it locally

There is no build step and nothing to install. Serve the folder with any static file server:

```sh
python3 -m http.server 8000
```

Then open <http://localhost:8000>. The microphone works on `localhost`; anywhere else the page must be served over HTTPS.

## How it's built

Plain HTML, CSS and JavaScript with no frameworks or dependencies. Sound comes from the Web Audio API and pitch detection runs in the page.

The piano is a generated grand, not a recording: `piano.js` builds every note in the browser by additive synthesis, modelled on what a real piano's spectrogram shows. That means slightly sharp (inharmonic) overtones from stiff strings, higher overtones fading first, a fast-then-slow decay, two detuned strings per note, a soft hammer knock and a generated room reverb. The notes are built once, with a progress bar, then kept in the browser's storage, so later visits start almost instantly. Nothing plays until every note is ready and the audio is running.

| Page | Files |
| --- | --- |
| Theory (home) | `index.html`, `theory.css`, `theory.js` |
| Train | `train.html`, `train.css`, `train.js` |
| Circle | `circle.html`, `circle.css`, `circle.js` |
| Live pitch | `mic.html`, `mic.css`, `mic.js` |
| Spectro | `spectro.html`, `spectro.css`, `app.js` |
| Today | `today.html`, `today.css`, `today.js` |
| Shared | `style.css` (base), `ui.css` (design, themes and phone layouts), `pwa.js` (offline and tab intro), `piano.js` (generated piano), `practice.js` (practice time, daily plan, vocal range, backups) |
| App shell | `manifest.webmanifest`, `sw.js`, `icons/` |

`theory.html` only redirects to the home page, so older bookmarks and installs still work.

### Publishing a change

The site is hosted on GitHub Pages from the `main` branch.

1. Edit the files.
2. If you added or renamed a file, add it to `FILES` in `sw.js`.
3. Bump `VERSION` in `sw.js` (for example `'v6'` to `'v7'`), so installed copies drop their old cache.
4. Commit and push. Pages rebuilds in about a minute.

Installed copies fetch the update in the background and show it the next time they're opened.

## License

[MIT](LICENSE)
