export const BANDS = 64;
// The sound helper is part of the local server, so the hosted game has to ask the browser instead.
export const LOCAL = ['localhost', '127.0.0.1'].includes(location.hostname);
export const LINUX = /Linux/.test(navigator.userAgent) && !/Android/.test(navigator.userAgent);
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const ENV_RATE = 60, ENV_LEN = 420;

class Onset {
  constructor(gap, k) { this.gap = gap; this.k = k; this.hist = new Float32Array(50); this.i = 0; this.wait = 0; }
  update(dt, flux) {
    this.wait -= dt;
    let mean = 0, dev = 0;
    for (const v of this.hist) mean += v;
    mean /= this.hist.length;
    for (const v of this.hist) dev += (v - mean) ** 2;
    dev = Math.sqrt(dev / this.hist.length);
    this.hist[this.i++ % this.hist.length] = flux;
    if (this.wait > 0 || flux < .025 || flux < mean + this.k * dev) return 0;
    this.wait = this.gap;
    return clamp(.4 + (flux - mean) * 4);
  }
}

export class AudioEngine {
  spectrum = new Float32Array(BANDS);
  bass = 0; mid = 0; treble = 0; level = 0; energy = 0; pace = 0; pitch = .5;
  kick = 0; note = 0; beat = 0; bpm = 120; silentFor = 0; mood = [.4, .4, .5];
  chroma = Array(12).fill(0); tilt = .4;
  onEnded = null;

  async start(kind, file) {
    this.ctx ??= new AudioContext();
    await this.ctx.resume();
    const made = await this[kind](file);
    this.stop();
    this.source = made;
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    this.analyser.smoothingTimeConstant = 0;
    this.fine = this.ctx.createAnalyser();
    this.fine.fftSize = 8192;
    this.fine.smoothingTimeConstant = 0;
    this.fineBins = new Float32Array(this.fine.frequencyBinCount);
    this.bins = new Float32Array(this.analyser.frequencyBinCount);
    this.wave = new Float32Array(this.analyser.fftSize);
    made.node.connect(this.analyser);
    made.node.connect(this.fine);
    if (made.audible) made.node.connect(this.ctx.destination);
    this.reset();
  }

  reset() {
    this.prev = new Float32Array(BANDS);
    this.kicks = new Onset(.2, 1.6);
    this.notes = new Onset(.12, 1.3);
    this.peak = .15;
    this.env = new Float32Array(ENV_LEN);
    this.envPos = 0; this.envClock = 0; this.envMax = 0; this.bpmClock = 0;
    this.chroma.fill(0); this.chromaClock = 0; this.heard = 0; this.tiltSet = false; this.range = null;
    this.long = null; this.silentFor = 0; this.density = 0; this.pace = 0;
    const hz = this.ctx.sampleRate / this.analyser.fftSize;
    this.edges = Array.from({ length: BANDS + 1 }, (_, i) => 35 * (14000 / 35) ** (i / BANDS) / hz);
  }

  stop() {
    this.source?.node.disconnect();
    this.source?.stop?.();
    this.source = null;
    this.analyser = null;
  }
  pause() { this.source?.halt?.(); return this.ctx?.suspend(); }
  resume() {
    this.source?.open?.().catch(() => this.onEnded?.('The device sound stopped.'));
    return this.ctx?.resume();
  }

  async device() { return LOCAL && await this.direct().catch((e) => { console.warn(e); if (LINUX) throw e; return null; }) || this.shared(); }

  // The local server reads the Windows output itself, so there is nothing to share or choose.
  async direct() {
    try { await (this.tapReady ??= this.ctx.audioWorklet.addModule(new URL('./tap.js', import.meta.url))); } catch (e) { this.tapReady = null; throw e; }
    const node = new AudioWorkletNode(this.ctx, 'tap', { numberOfInputs: 0, outputChannelCount: [1], processorOptions: { rate: 48000 } });
    let gate = null;
    const pump = async (res) => {
      const reader = res.body.getReader();
      let rest = new Uint8Array(0);
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        const all = new Uint8Array(rest.length + value.length);
        all.set(rest); all.set(value, rest.length);
        const whole = all.length & ~3;
        rest = all.slice(whole);
        if (whole && this.ctx.state === 'running') { const pcm = new Float32Array(all.buffer, 0, whole / 4).slice(); node.port.postMessage(pcm, [pcm.buffer]); }
      }
    };
    const halt = () => { gate?.abort(); gate = null; };
    const open = async () => {
      if (gate) return;
      const mine = gate = new AbortController(), late = setTimeout(() => mine.abort(), 6000);
      try {
        // Firefox holds back a second request for the same address until the first ends, so each one is unique.
        const res = await fetch(`/audio?${Date.now()}-${Math.random()}`, { signal: mine.signal, cache: 'no-store' });
        if (!res.ok) throw new Error(await res.text());
        pump(res).catch(() => {}).then(() => { if (gate === mine) { gate = null; this.onEnded?.('The device sound stopped.'); } });
      } catch (e) {
        if (gate !== mine) return;
        gate = null;
        throw e;
      } finally { clearTimeout(late); }
    };
    await open();
    return { node, open, halt, stop: halt };
  }

  async shared() {
    if (!navigator.mediaDevices?.getDisplayMedia) throw new Error('This browser cannot capture device sound. Use Chrome or Edge on a computer.');
    if (!navigator.mediaDevices.getSupportedConstraints().suppressLocalAudioPlayback) throw new Error('This browser can share the screen but not its sound. Use Chrome or Edge, or pick a music file, the microphone or the built-in track.');
    let stream;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: { displaySurface: LINUX ? 'browser' : 'monitor', frameRate: 1, width: 320, height: 180 },
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, suppressLocalAudioPlayback: false },
        systemAudio: 'include', monitorTypeSurfaces: 'include',
      });
    } catch (e) {
      throw new Error(e.name === 'NotAllowedError' ? 'Sharing was cancelled, so there is no sound to play to.' : `Could not capture device sound: ${e.message}`);
    }
    if (!stream.getAudioTracks().length) {
      stream.getTracks().forEach((t) => t.stop());
      throw new Error(LINUX ? 'That share had no sound in it. Play your music in a browser tab, share that tab and turn on its sound, or run the local version to hear any app.' : 'That share had no sound in it. Try again, choose Entire screen, and turn on "Also share system audio" at the bottom of the window.');
    }
    return this.fromStream(stream);
  }

  async mic() {
    try {
      return this.fromStream(await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } }));
    } catch (e) {
      throw new Error(e.name === 'NotAllowedError' ? 'The microphone is blocked. Allow it from the address bar and try again.' : 'No microphone was found.');
    }
  }

  fromStream(stream) {
    const track = stream.getAudioTracks()[0];
    const ended = () => this.onEnded?.('The shared sound stopped.');
    track.addEventListener('ended', ended);
    return {
      node: this.ctx.createMediaStreamSource(new MediaStream([track])),
      stop: () => { track.removeEventListener('ended', ended); stream.getTracks().forEach((t) => t.stop()); },
    };
  }

  async file(file) {
    const url = URL.createObjectURL(file);
    const el = new Audio(url);
    try { await el.play(); } catch { URL.revokeObjectURL(url); throw new Error(`This browser can't play ${file.name}. Try an MP3, WAV, OGG or M4A.`); }
    el.onended = () => this.onEnded?.('That was the whole track.');
    return { node: this.ctx.createMediaElementSource(el), audible: true, element: el, stop: () => { el.onended = null; el.pause(); URL.revokeObjectURL(url); } };
  }

  async demo() {
    const ctx = this.ctx, out = ctx.createGain();
    out.gain.value = .55;
    const noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    noise.getChannelData(0).forEach((_, i, a) => { a[i] = Math.random() * 2 - 1; });
    const tone = (t, type, f, dur, vol, cut, slide) => {
      const o = ctx.createOscillator(), g = ctx.createGain(), l = ctx.createBiquadFilter();
      o.type = type; o.frequency.setValueAtTime(f, t);
      if (slide) o.frequency.exponentialRampToValueAtTime(slide, t + .1);
      l.type = 'lowpass'; l.frequency.setValueAtTime(cut, t); l.frequency.exponentialRampToValueAtTime(Math.max(80, cut * .3), t + dur);
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol, t + .004); g.gain.exponentialRampToValueAtTime(.001, t + dur);
      o.connect(l).connect(g).connect(out); o.start(t); o.stop(t + dur + .02);
    };
    const hiss = (t, dur, vol, freq) => {
      const s = ctx.createBufferSource(), g = ctx.createGain(), f = ctx.createBiquadFilter();
      s.buffer = noise; f.type = 'highpass'; f.frequency.value = freq;
      g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(.001, t + dur);
      s.connect(f).connect(g).connect(out); s.start(t, Math.random() * .5); s.stop(t + dur);
    };
    const step = 60 / 122 / 4, roots = [45, 41, 48, 43], scale = [0, 3, 7, 10, 12, 15, 19, 22];
    const hz = (m) => 440 * 2 ** ((m - 69) / 12);
    let n = 0, at = ctx.currentTime + .1;
    const tick = () => {
      while (at < ctx.currentTime + .2) {
        const s = n % 16, bar = Math.floor(n / 16), root = roots[bar % 4], part = Math.floor(bar / 8) % 4;
        if (part !== 0 || bar % 2 === 0) { if (s % 4 === 0 && (part || s === 0)) tone(at, 'sine', 150, .28, .95, 900, 42); }
        if (part >= 1 && s % 4 === 2) tone(at, 'sawtooth', hz(root - 12), .2, .4, part === 3 ? 1500 : 500);
        if (part >= 1 && (s === 4 || s === 12)) hiss(at, .16, .4, 1500);
        if (part >= 2 && s % 2 === 0) hiss(at, .05, part === 3 ? .35 : .16, 7000);
        if (s === 0) [0, 7, 15].forEach((k) => tone(at, 'triangle', hz(root + 12 + k), step * 15, .1, 1400));
        if ((n * 7 + bar) % (part === 3 ? 2 : 5) < (part === 3 ? 1 : 2)) tone(at, part === 3 ? 'sawtooth' : 'square', hz(root + 24 + scale[(n * 5 + bar * 3) % 8]), .22, .13, part >= 2 ? 6000 : 1600);
        n++; at += step;
      }
    };
    const id = setInterval(tick, 40);
    tick();
    return { node: out, audible: true, stop: () => clearInterval(id) };
  }

  update(dt) {
    this.kick = this.note = 0;
    if (!this.analyser || this.ctx.state !== 'running') return;
    this.analyser.getFloatFrequencyData(this.bins);
    this.analyser.getFloatTimeDomainData(this.wave);
    let sum = 0;
    for (const v of this.wave) sum += v * v;
    const rms = Math.sqrt(sum / this.wave.length);
    this.silentFor = rms < .0008 ? this.silentFor + dt : 0;

    // Follow the player's volume setting so quiet playback still drives the game.
    this.peak = Math.max(rms, this.peak * Math.exp(-dt / 12), .004);
    const gainDb = clamp(-20 * Math.log10(this.peak / .3), -6, 38);

    let bassFlux = 0, highFlux = 0, weight = 0, centre = 0;
    const third = [0, 0, 0];
    for (let b = 0; b < BANDS; b++) {
      const lo = Math.floor(this.edges[b]), hi = Math.max(lo + 1, Math.ceil(this.edges[b + 1]));
      let db = -140;
      for (let i = lo; i < hi; i++) db = Math.max(db, this.bins[i]);
      const v = rms < .0008 ? 0 : clamp((db + gainDb + 72 + b * .28) / 62);
      const rise = Math.max(0, v - this.prev[b]);
      if (b < 15) bassFlux += rise / 15; else highFlux += rise / (BANDS - 15);
      this.prev[b] = v;
      third[b < 17 ? 0 : b < 42 ? 1 : 2] += v;
      weight += v ** 3; centre += v ** 3 * b;
      this.spectrum[b] = v > this.spectrum[b] ? v : this.spectrum[b] + (v - this.spectrum[b]) * Math.min(1, dt * 9);
    }
    const ease = (cur, to, up, down) => cur + (to - cur) * Math.min(1, dt * (to > cur ? up : down));
    this.bass = ease(this.bass, third[0] / 17, 30, 7);
    this.mid = ease(this.mid, third[1] / 25, 30, 7);
    this.treble = ease(this.treble, third[2] / 22, 30, 7);
    this.level = clamp(rms / this.peak);
    if (weight > .01) this.pitch = ease(this.pitch, centre / weight / BANDS, 14, 14);

    this.kick = this.kicks.update(dt, bassFlux);
    this.note = this.notes.update(dt, highFlux);
    this.beat = this.kick ? 1 : this.beat * Math.exp(-dt * 5);
    this.density += ((this.kick || this.note ? 1 / dt : 0) - this.density) * Math.min(1, dt / 3);

    // How fast the music feels. Counted from hits, because bpm often reads fast songs at half their tempo.
    this.pace += (clamp((this.density - 1.8) / 3.8) - this.pace) * Math.min(1, dt / 2);

    const loud = clamp((this.bass + this.mid + this.treble) / 1.7);
    const busy = clamp(this.density / 7);
    this.energy += (clamp(loud * .55 + busy * .45) - this.energy) * Math.min(1, dt / 1.6);
    this.trackMood(dt, loud, busy);
    this.trackNotes(dt);
    this.trackTempo(dt, bassFlux * 1.5 + highFlux);
  }

  // Mostly absolute, partly relative to the last half minute, so sections of one song also differ.
  trackMood(dt, loud, busy) {
    if (this.silentFor > .5) return;
    const total = this.bass + this.mid + this.treble + .001;
    const now = [clamp(loud * .5 + busy * .5), clamp((this.treble / total) * 2.4), clamp((this.bass / total - .2) * 1.9)];
    this.long ??= [...now];
    for (let i = 0; i < 3; i++) {
      this.long[i] += (now[i] - this.long[i]) * Math.min(1, dt / 30);
      // Judge each moment against this song's own range as well as in absolute terms.
      const r = (this.range ??= now.map((v) => [v, v]))[i];
      r[0] = Math.min(now[i], r[0] + dt * .004); r[1] = Math.max(now[i], r[1] - dt * .004);
      const width = r[1] - r[0], inside = width > .05 ? (now[i] - r[0]) / width : .5;
      const target = clamp(now[i] + (now[i] - this.long[i]) * .8 + (inside - .5) * Math.min(.35, width));
      this.mood[i] += (target - this.mood[i]) * Math.min(1, dt / 3);
    }
  }

  // Folds every octave from A2 to A6 onto the twelve notes.
  trackNotes(dt) {
    if (this.silentFor > .5) return;
    const share = Math.min(1, dt / (this.tiltSet ? 14 : .8));
    this.tilt += (this.pitch - this.tilt) * share;
    this.chromaClock += dt;
    if (this.chromaClock < .1) return;
    const step = this.chromaClock;
    this.chromaClock = 0;
    this.heard = (this.heard ?? 0) + step;
    if (this.heard > 3) this.tiltSet = true;
    this.fine.getFloatFrequencyData(this.fineBins);
    const f = this.fineBins, hz = this.ctx.sampleRate / this.fine.fftSize, now = Array(12).fill(0);
    for (let i = Math.ceil(108 / hz); i < 1800 / hz; i++) {
      if (f[i] < -85 || f[i] <= f[i - 1] || f[i] < f[i + 1]) continue;
      const peak = i + (f[i + 1] - f[i - 1]) / (2 * (2 * f[i] - f[i - 1] - f[i + 1]) || 1);
      const note = Math.round(12 * Math.log2(peak * hz / 440)) + 69;
      now[((note % 12) + 12) % 12] += 10 ** (f[i] / 40);
    }
    const max = Math.max(...now);
    if (max > 0) for (let i = 0; i < 12; i++) this.chroma[i] += (now[i] / max - this.chroma[i]) * Math.min(1, step / 1.1);
  }

  trackTempo(dt, flux) {
    this.envMax = Math.max(this.envMax, flux);
    this.envClock += dt;
    while (this.envClock >= 1 / ENV_RATE) {
      this.envClock -= 1 / ENV_RATE;
      this.env[this.envPos++ % ENV_LEN] = this.envMax;
      this.envMax = 0;
    }
    this.bpmClock += dt;
    if (this.bpmClock < 1 || this.envPos < ENV_LEN) return;
    this.bpmClock = 0;
    const e = Array.from({ length: ENV_LEN }, (_, i) => this.env[(this.envPos + i) % ENV_LEN]);
    const mean = e.reduce((a, b) => a + b) / ENV_LEN;
    let best = 0, bestLag = 0;
    const scores = [];
    for (let lag = 20; lag <= 60; lag++) {
      let s = 0;
      for (let i = 0; i < ENV_LEN - lag * 2; i++) s += (e[i] - mean) * (e[i + lag] - mean + .5 * (e[i + lag * 2] - mean));
      s *= Math.exp(-.5 * (Math.log2(ENV_RATE * 60 / lag / 118) / .42) ** 2);
      scores[lag] = s;
      if (s > best) { best = s; bestLag = lag; }
    }
    if (!bestLag) return;
    const l = scores[bestLag - 1] ?? 0, r = scores[bestLag + 1] ?? 0, curve = l - 2 * best + r;
    const lag = bestLag + (curve < 0 ? clamp((l - r) / (2 * curve), -.5, .5) : 0);
    this.bpm = ENV_RATE * 60 / lag;
  }
}
