import { Color } from 'three';
import { COLORS } from './worlds.js';

export const NOTES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const RED = 29, CYAN = 200;

function oklch(out, L, C, h) {
  const a = C * Math.cos(h * Math.PI / 180), b = C * Math.sin(h * Math.PI / 180);
  const l = (L + .3963377774 * a + .2158037573 * b) ** 3, m = (L - .1055613458 * a - .0638541728 * b) ** 3, s = (L - .0894841775 * a - 1.291485548 * b) ** 3;
  out.r = Math.max(0, 4.0767416621 * l - 3.3077115913 * m + .2309699292 * s);
  out.g = Math.max(0, -1.2684380046 * l + 2.6097574011 * m - .3413193965 * s);
  out.b = Math.max(0, -.0041960863 * l - .7034186147 * m + 1.707614701 * s);
}
// The strongest version of a hue the screen can show, with an optional touch of white.
function vivid(out, h, peak, white = 0) {
  oklch(out, .68, .3, h);
  const m = Math.max(out.r, out.g, out.b);
  for (const k of ['r', 'g', 'b']) out[k] = (out[k] / m * (1 - white) + white) * peak;
}
const apart = (a, b) => ((b - a + 540) % 360) - 180;
const spread = (h, from, min) => { const d = apart(from, h); return Math.abs(d) < min ? from + (d < 0 ? -min : min) : h; };

// Every colour comes from the music: the three strongest notes choose the hues, the song's
// overall brightness turns the whole wheel, and energy sets how vivid it gets.
export class SongPalette {
  colors = Object.fromEntries(COLORS.map((k) => [k, new Color()]));
  notes = [9, 0, 4];
  turn = null;
  walked = 0;
  slow = null;
  hold = 0;

  reset() { this.turn = null; this.walked = 0; this.slow = null; this.hold = 0; }

  // Kicks walk the wheel round, notes nudge it, and a change of section throws it to a new place.
  walk(dt, audio) {
    this.walked += audio.kick * 3.5 + audio.note * .8;
    const now = [audio.bass, audio.mid, audio.treble, audio.energy];
    this.slow ??= [...now];
    this.fast = (this.fast ?? now).map((v, i) => v + (now[i] - v) * Math.min(1, dt / 1.2));
    this.slow = this.slow.map((v, i) => v + (now[i] - v) * Math.min(1, dt / 8));
    this.hold -= dt;
    const change = this.fast.reduce((s, v, i) => s + Math.abs(v - this.slow[i]), 0);
    if (change > .34 && this.hold < 0) { this.walked += 95; this.hold = 9; this.slow = [...this.fast]; }
  }

  update(dt, audio) {
    if (audio.silentFor > .5) return this.colors;
    const c = audio.chroma;
    const ranked = c.map((v, i) => [v * (this.notes.includes(i) ? 1.08 : 1), i]).sort((a, b) => b[0] - a[0]).map((x) => x[1]);
    const top = ranked.slice(0, 3);
    const lead = this.notes[0];
    if (top.includes(lead) && c[lead] * 1.08 >= c[top[0]]) top.sort((a, b) => (b === lead) - (a === lead));
    this.notes = top;
    this.walk(dt, audio);
    const turn = audio.tilt * 260;
    this.turn = this.turn === null ? turn : this.turn + (turn - this.turn) * Math.min(1, dt / 6);

    // Neighbours on the circle of fifths sound related, so they get neighbouring hues.
    const hue = (n) => (n * 7 % 12) * 30 + this.turn + this.walked;
    const h1 = hue(top[0]), h2 = spread(hue(top[1]), h1, 95);
    // The third colour sits in the wider gap between the first two, leaning toward its own note.
    const middle = h1 + apart(h1, h2) / 2 + 180, h3 = middle + Math.max(-35, Math.min(35, apart(middle, hue(top[2]))));
    let pick = h1 + 180;
    if (Math.abs(apart(RED, pick)) < 60) pick = CYAN;
    const o = this.colors, pale = Math.max(0, .16 - audio.energy * .25);
    vivid(o.bg, h1, .012); vivid(o.halo, h1, 1);
    vivid(o.nebA, h1, 1, pale); vivid(o.nebB, h2, .9, pale); vivid(o.nebC, h3, .9, pale);
    vivid(o.trail, h1, 1); vivid(o.trail2, h2, 1);
    vivid(o.planetA, h2, .75, .06); vivid(o.planetB, h3, .95, .5);
    vivid(o.rim, h3, 1, .62); oklch(o.pickup, .87, .16, pick); oklch(o.hazard, .63, .25, RED);
    return o;
  }
}
