import { Color } from 'three';

// at: where each world sits in [intensity, brightness, bass], every axis 0..1
const defs = [
  { name: 'Ember', at: [.6, .35, .75], gain: 1, bloom: .8, ramp: 'dots', edges: 0, bg: '#1c0009', halo: '#ff1238', nebA: '#ff3aa8', nebB: '#2a40ff', rim: '#ffe9dc', trail: '#ff1f8f', pickup: '#39f0ff', hazard: '#ff2a1c', planetA: '#3a8fd8', planetB: '#ffd9e2', nebC: '#19c7b0', trail2: '#ff1f8f', bands: 5 },
  { name: 'Tide', at: [.2, .2, .6], gain: 1, bloom: .5, halo: '#1460ff', ramp: ' .·:~-=≈≋', edges: 0, bg: '#000a14', nebA: '#1fd6c4', nebB: '#1b3cff', rim: '#9fe8ff', trail: '#2bb7ff', pickup: '#fff3a0', hazard: '#ff6a5c', planetA: '#2f7dff', planetB: '#a5fff0', nebC: '#7a5cff', trail2: '#5a7dff', bands: 5 },
  { name: 'Paper', at: [.4, .5, .25], gain: .7, bloom: .45, halo: '#ff5a1e', ramp: ' .,:;i!lct?7JCLUOQ0%&#@', edges: 1, bg: '#0d0703', nebA: '#ff9b45', nebB: '#7a2b4d', rim: '#ffe6bd', trail: '#ffae42', pickup: '#8dffcf', hazard: '#ff4632', planetA: '#ffcf8a', planetB: '#c4577a', nebC: '#e8d36a', trail2: '#ff7a42', bands: 13 },
  { name: 'Static', at: [.6, .85, .3], gain: .6, bloom: .4, halo: '#0fb04a', ramp: ' .-ｰﾉｼﾂﾊﾐﾇｱ01ﾎﾓﾛ8', edges: 1, bg: '#000d06', nebA: '#4dff8a', nebB: '#00808f', rim: '#d5ffe2', trail: '#53ff7a', pickup: '#ffffff', hazard: '#ff5a2e', planetA: '#1fe089', planetB: '#c8ffe0', nebC: '#b6ff3b', trail2: '#1fe0c0', bands: 22 },
  { name: 'Nova', at: [.9, .6, .6], gain: .6, bloom: .4, halo: '#ff2a1e', ramp: ' ·▪░▒▓█', edges: 0, bg: '#14000c', nebA: '#ffd23b', nebB: '#ff1f6b', rim: '#ffffff', trail: '#ffd23b', pickup: '#4ff6ff', hazard: '#ff2a4f', planetA: '#ffe27a', planetB: '#ff4b8d', nebC: '#ff7a1f', trail2: '#ff4b3b', bands: 7 },
];
export const COLORS = ['bg', 'nebA', 'nebB', 'rim', 'trail', 'pickup', 'hazard', 'planetA', 'planetB', 'halo', 'nebC', 'trail2'];
export const worlds = defs.map((w, index) => {
  const out = { ...w, index };
  for (const k of COLORS) out[k] = new Color(w[k]);
  return out;
});

const HOLD = 7;
const WEIGHT = [1.2, 1, .6];
export class WorldPicker {
  current = 0;
  since = 0;
  locked = false;
  visited = worlds.map(() => 0);
  update(dt, mood) {
    this.since += dt;
    // Worlds seen lately count as further away, so one song tours more of them.
    this.visited = this.visited.map((v, i) => (i === this.current ? Math.min(.3, v + dt * .012) : Math.max(0, v - dt * .005)));
    if (this.locked || this.since < HOLD) return false;
    const dist = worlds.map((w) => Math.hypot(...w.at.map((v, i) => (v - mood[i]) * WEIGHT[i])) - (w.index === 0 ? .05 : 0) + this.visited[w.index]);
    const best = dist.indexOf(Math.min(...dist));
    if (best === this.current || dist[this.current] - dist[best] < .06) return false;
    this.set(best);
    return true;
  }
  set(i) { this.current = i; this.since = 0; }
  // Steps through every world, then back to following the sound.
  cycle() {
    if (!this.locked) { this.locked = true; this.set((this.current + 1) % worlds.length); this.start = this.current; return; }
    const next = (this.current + 1) % worlds.length;
    if (next === this.start) this.locked = false;
    this.set(next);
  }
}
