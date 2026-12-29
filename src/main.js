import { Vector3 } from 'three';
import { AudioEngine, LOCAL, LINUX } from './audio.js';
import { Stage, ROAD, TUBE, SECTORS } from './scene.js';
import { worlds, WorldPicker } from './worlds.js';
import { Orbit } from './orbit.js';
import { SongPalette, NOTES } from './palette.js';

const $ = (id) => document.getElementById(id);
const LANE = 2.6, LANES = [-2, -1, 0, 1, 2], LEAD = 2.3, FRAME = 1000 / 60;
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const lerp = (a, b, k) => a + (b - a) * Math.min(1, k);
const slot = () => (run.collect ? 'ringroadBestCollect' : 'ringroadBest');
const store = { get: () => { try { return Number(localStorage[slot()]) || 0; } catch { return 0; } }, set: (v) => { try { localStorage[slot()] = v; } catch {} } };

const audio = new AudioEngine();
const picker = new WorldPicker();
const song = new SongPalette();
const orbit = new Orbit($('orbit'));
let stage;
try { stage = new Stage($('view')); } catch (e) {
  $('error').textContent = 'This browser could not start WebGL, which the game needs. Turn on graphics acceleration in its settings.';
  $('sources').hidden = true;
  throw e;
}

try { stage.setLight(Boolean(localStorage.ringroadLight)); } catch {}

function setLook(video) {
  stage.setVideo(video);
  try { localStorage.ringroadLook = video ? 'video' : ''; } catch {}
  document.querySelectorAll('.look').forEach((b) => { b.textContent = `Look: ${video ? 'video' : 'characters'}`; });
  if (mode === 'play') call(video ? 'Video look' : 'Character look');
  if (mode === 'pause') stage.render();
}

const keys = new Set();
let collect = false;
try { collect = localStorage.ringroadMode === 'collect'; } catch {}
let cutK = 0, usedTouch = false, mode = 'menu', touch = 0, touchDrift = false, launch = 0, shake = 0, objects = [], callTimer = 0, now = 0, run, busy = false;
const car = { x: 0, vx: 0, yaw: 0, speed: 34, show: 1, orbit: 0, turn: 0, dir: 1, k: 0, air: 0, pitch: 0, roll: 0, tube: null, jump: null, nitro: 0, punch: 0 };
const LOOP = 2 * Math.PI * TUBE, ARC = LOOP / SECTORS;
const height = (r, t) => r.lift * t - r.lift / r.flight * t * t;
const RAMPS = [
  { name: 'Hop', flight: 1.15, lift: 7, half: 1.35, rise: .65, points: 150 },
  { name: 'Ramp', flight: 1.9, lift: 9.5, half: 1.75, rise: 1.1, points: 250, cut: true },
  { name: 'Mega ramp', flight: 2.8, lift: 13, half: 2.6, rise: 2.2, points: 600, cut: true },
];
// Louder music favours the bigger ramps, and no size comes up twice in a row.
function pickRamp() {
  const e = audio.energy, odds = [1.1 - e * .8, .8, .25 + e];
  if (run.lastRamp !== undefined) odds[run.lastRamp] = 0;
  let roll = Math.random() * (odds[0] + odds[1] + odds[2]), i = 0;
  while (i < 2 && (roll -= odds[i]) > 0) i++;
  run.lastRamp = i;
  const vary = .92 + Math.random() * .16, r = RAMPS[i];
  return { ...r, flight: r.flight * vary, lift: r.lift * vary, half: r.half * vary, rise: r.rise * vary };
}
const DRIFTS = [null, { name: 'Nice drift', at: .5, fill: 15, bonus: 150 }, { name: 'Great drift', at: 1.3, fill: 30, bonus: 500 }, { name: 'Huge drift', at: 2.4, fill: 50, bonus: 1200 }, { name: 'Legendary drift', at: 4, fill: 80, bonus: 3000 }];
const NITRO_MIN = 25, NITRO_SECS = 4;
const wrap = (s) => s - LOOP * Math.round(s / LOOP);

function newRun() {
  objects.forEach((o) => stage.release(o.kind, o.mesh));
  objects = [];
  run = { collect, missed: 0, gems: 0, score: 0, streak: 0, best: 0, hull: 100, shards: 0, time: 0, lastGate: -9, lastShard: -9, safe: 0, seen: new Set([picker.current]), nextOrbit: 22, orbits: 0, waiting: false, lastKick: now, nextRamp: 9, quiet: [0, 0], nextTunnel: 46, tubeLane: 0, tubeDir: 1, tubeStep: 0, wound: 0, jumps: 0, nitro: 30, burning: false, slide: null, bestDrift: 0, dodges: 0, chain: 0, chainEnd: 0, smashed: 0 };
  stage.clearTrails();
  $('cut').classList.remove('on');
  orbit.stop();
  Object.assign(car, { x: 0, vx: 0, yaw: 0, orbit: 0, turn: 0, k: 0, air: 0, pitch: 0, roll: 0, tube: null, jump: null, nitro: 0, punch: 0 });
  cutK = 0;
  launch = 0;
}
newRun();

const mult = () => 1 + Math.min(7, Math.floor(run.streak / 8));
function call(text, secs = 1.6) { $('call').textContent = text; callTimer = secs; }

async function begin(kind, file) {
  if (busy) return;
  busy = true;
  $('error').textContent = kind === 'device' ? LOCAL ? 'Listening for this device\'s sound…' : LINUX ? 'Choose the browser tab that is playing music, and turn on its sound.' : 'Choose Entire screen, then turn on "Also share system audio".' : '';
  try {
    await audio.start(kind, file);
    song.reset();
    $('error').textContent = '';
    newRun();
    play();
  } catch (e) { $('error').textContent = e.message; } finally { busy = false; }
}
function play() {
  audio.resume();
  mode = 'play';
  $('menu').hidden = $('panel').hidden = true;
  $('hud').hidden = false;
  document.activeElement?.blur();
}
function showPanel(title, stats, action) {
  $('panelTitle').textContent = title; $('panelStats').textContent = stats; $('go').textContent = action;
  $('end').hidden = mode !== 'pause';
  $('panel').querySelector('.mode').hidden = mode === 'pause';
  $('panel').hidden = false;
  $('go').focus();
}
function pause() {
  if (mode !== 'play') return;
  mode = 'pause'; keys.clear(); audio.pause();
  showPanel('Paused', `Score ${Math.round(run.score).toLocaleString()}`, 'Keep driving');
}
function finish(title) {
  const score = Math.round(run.score), best = store.get();
  if (score > best) store.set(score);
  mode = 'over'; keys.clear(); orbit.stop(); $('cut').classList.remove('on');
  showPanel(title, [`Score      ${score.toLocaleString()}`, `Best       ${Math.max(score, best).toLocaleString()}${score > best && best ? '  new' : ''}`, `Shards     ${run.shards}`, `Top streak ${run.best}`, `Orbits     ${run.orbits}`, `Jumps      ${run.jumps}`, `Best drift ${Math.round(run.bestDrift).toLocaleString()}`, ...(run.collect ? [`Big gems   ${run.gems}`, `Missed     ${run.missed}`] : [`Dodges     ${run.dodges}`, `Smashed    ${run.smashed}`]), `Worlds     ${run.seen.size} of ${worlds.length}`].join('\n'), 'Drive again');
}
function toMenu() {
  audio.stop();
  mode = 'menu';
  newRun();
  $('panel').hidden = $('hud').hidden = true;
  $('menu').hidden = false;
}
let sourceDone = false;
audio.onEnded = (why) => { sourceDone = true; if (mode === 'play') finish(why); };

$('go').onclick = () => {
  if (mode === 'pause') return play();
  if (sourceDone) {
    const el = audio.source?.element;
    if (!el) { toMenu(); return; }
    el.currentTime = 0; el.play();
    sourceDone = false;
  }
  newRun(); play();
};
$('change').onclick = toMenu;
$('end').onclick = () => finish('Run finished');
function setMode(on) {
  collect = on;
  try { localStorage.ringroadMode = on ? 'collect' : ''; } catch {}
  document.querySelectorAll('.mode').forEach((b) => { b.textContent = `Mode: ${on ? 'collect only, no obstacles' : 'obstacles'}`; });
}
document.querySelectorAll('.mode').forEach((b) => { b.onclick = () => setMode(!collect); });
setMode(collect);
if (!LOCAL) document.querySelector('[data-src=device] span').textContent = LINUX ? 'Music playing in another browser tab. Share that tab with its sound. Needs Chrome. The local version hears every app.' : 'Spotify, YouTube, anything. Choose Entire screen, then turn on system audio. Needs Chrome or Edge on a computer.';
document.querySelectorAll('[data-src]').forEach((b) => { b.onclick = () => { sourceDone = false; b.dataset.src === 'file' ? $('file').click() : begin(b.dataset.src); }; });
$('file').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) begin('file', f); };
addEventListener('dragover', (e) => e.preventDefault());
addEventListener('drop', (e) => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) { sourceDone = false; begin('file', f); } });

addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.code === 'Escape' || e.code === 'KeyP') { if (!e.repeat) mode === 'pause' ? play() : pause(); return; }
  if (e.key === '-' || e.key === '_') stage.setCell(stage.cell - .125);
  if (e.key === '+' || e.key === '=') stage.setCell(stage.cell + .125);
  if (mode === 'play' && !e.repeat) {
    const kind = { ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right', Space: 'space' }[e.code];
    if (orbit.active && kind) orbit.press(kind);
    if (car.jump && !car.jump.trick && (kind === 'left' || kind === 'right')) car.jump.trick = kind === 'left' ? 1 : -1;
    if (e.code === 'ArrowUp' || e.code === 'KeyW') toggleNitro();
    if (e.code === 'KeyJ') run.nextRamp = 0;
    if (e.code === 'KeyT' && !car.tube && !run.waiting && !orbit.active) startTunnel();
    if (e.code === 'KeyO' && !orbit.active && !run.waiting && !car.tube) queueOrbit();
  }
  if (e.code === 'KeyV' && !e.repeat) setLook(!stage.video);
  if (e.code === 'KeyQ' && !e.repeat) { stage.setLight(!stage.light); try { localStorage.ringroadLight = stage.light ? 1 : ''; } catch {} if (mode === 'play') call(stage.light ? 'Light mode' : 'Full detail'); }
  if (e.code === 'KeyG' && !e.repeat) { picker.cycle(); stage.setWorld(picker.current); if (mode === 'play') call(picker.locked ? `${worlds[picker.current].name}, locked` : 'Style and colours follow the song'); }
  if (mode === 'play') { if (['Space', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.code)) e.preventDefault(); keys.add(e.code); }
});
addEventListener('keyup', (e) => keys.delete(e.code));
addEventListener('blur', () => keys.clear());
const point = (e) => { const t = [...e.touches]; touch = t.length ? Math.sign(t[0].clientX - innerWidth / 2) : 0; touchDrift = t.length > 1; usedTouch = true; if (e.type === 'touchstart' && orbit.active) orbit.press(e.changedTouches[0].clientX < innerWidth / 2 ? 'left' : 'right'); };
for (const n of ['touchstart', 'touchend', 'touchcancel']) $('view').addEventListener(n, point, { passive: true });
$('view').addEventListener('webglcontextlost', (e) => { e.preventDefault(); pause(); $('panelTitle').textContent = 'The graphics driver reset'; $('panelStats').textContent = 'Reload the page to carry on.'; });

$('nitro').addEventListener('pointerdown', (e) => { e.preventDefault(); if (mode === 'play') toggleNitro(); });

function spawn(kind, lane, at, extra) {
  objects.push({ kind, lane, x: lane * LANE, y: kind === 'shard' ? .95 : 0, k: 0, at, mesh: stage.obtain(kind), spin: Math.random() * 6, ...extra });
  if (kind === 'shard') objects.at(-1).mesh.scale.setScalar(1);
}
const spawnTube = (kind, sector, at, extra) => { const i = ((sector % SECTORS) + SECTORS) % SECTORS; spawn(kind, 100 + i, at, { x: wrap(i * ARC), k: 1 / TUBE, ...extra }); };
const clear = (kind, lane, at) => !objects.some((o) => o.kind !== kind && o.lane === lane && Math.abs(o.at - at) < .32);

// Things appear on a beat and reach the car a whole number of beats later, so they land in time.
function compose() {
  const beat = 60 / audio.bpm, at = now + Math.max(2, Math.round(LEAD / beat)) * beat;
  const gap = Math.max(.5, 1.15 - audio.pace * .25 - run.time * .002 - audio.energy * .2);
  // Fast breakbeats have few kicks, so their snares and hats bring gates as well.
  const hit = audio.kick || audio.pace > .5 && audio.note;
  if (at > run.quiet[0] && at < run.quiet[1]) return;
  if (car.tube) {
    const w = stage.dist + (at - now) * car.speed, { a, b } = car.tube;
    if (w > a + 60 && w < b - car.speed * 1.9) { composeTube(at, gap, hit); return; }
    if (w > a - 30 && w < b + 40) return;
  }
  if (audio.kick && run.time > run.nextRamp && !car.tube && at - run.lastGate > .45) {
    const lane = Math.max(-1, Math.min(1, Math.round(car.x / LANE) + Math.floor(Math.random() * 3) - 1));
    const size = pickRamp();
    spawn('ramp', lane, at, { size });
    // Long enough that the car's flight path leaves along the slope at this speed.
    objects.at(-1).mesh.scale.set(size.half / 1.75, size.rise / 1.1, car.speed * size.rise / size.lift * 1.1 / 10);
    for (let t = .35; t < size.flight - .2; t += .18) spawn('shard', lane, at + t, { y: height(size, t) + .7, sky: true });
    run.quiet = [at - .1, at + size.flight + .7]; run.nextRamp = run.time + 15 + Math.random() * 6;
    return;
  }
  if (run.collect) { composeShards(at); return; }
  if (hit && run.time > 1.5 && at - run.lastGate > gap) {
    const mine = Math.round(car.x / LANE);
    const picks = LANES.filter((l) => clear('gate', l, at));
    const first = picks.includes(mine) && Math.random() < .5 ? mine : picks[Math.floor(Math.random() * picks.length)];
    if (first !== undefined) {
      spawn('gate', first, at);
      const second = picks[Math.floor(Math.random() * picks.length)];
      if (audio.energy > .55 && second !== first && Math.random() < .55) spawn('gate', second, at);
      run.lastGate = at;
    }
  }
  if (audio.note && at - run.lastShard > .16) {
    const want = Math.max(-2, Math.min(2, Math.round((audio.pitch - .38) * 9)));
    const reach = at - run.lastShard < .5 ? Math.sign(want - (run.shardLane ?? 0)) + (run.shardLane ?? 0) : want;
    if (clear('shard', reach, at)) { spawn('shard', reach, at); run.shardLane = reach; run.lastShard = at; }
  }
}

// With no gates, kicks drop big gems into the same trail. There is only ever one trail, and it moves one lane at a time.
function composeShards(at) {
  if (!audio.kick && !audio.note || run.time < 1 || at - run.lastShard < .16) return;
  const from = run.shardLane ?? 0;
  let want = Math.max(-2, Math.min(2, Math.round((audio.pitch - .38) * 9)));
  if (audio.kick && want === from) want = from + (from > 1 ? -1 : from < -1 ? 1 : Math.random() < .5 ? -1 : 1);
  const lane = from + Math.sign(want - from);
  spawnShard((big) => spawn('shard', lane, at, big));
  run.shardLane = lane; run.lastShard = at;
}
function spawnShard(put) {
  const big = Boolean(audio.kick);
  put({ big });
  if (big) objects.at(-1).mesh.scale.setScalar(1.7);
}

// In the tunnel, shards wind round the walls and gates fill the bays between them.
function composeTube(at, gap, hit) {
  if ((audio.note || run.collect && audio.kick) && at - run.lastShard > .16) {
    if (at - run.tubeStep > .34) { if (Math.random() < .08) run.tubeDir *= -1; run.tubeLane += run.tubeDir; run.tubeStep = at; }
    const lane = 100 + ((run.tubeLane % SECTORS) + SECTORS) % SECTORS;
    if (clear('shard', lane, at)) { run.collect ? spawnShard((big) => spawnTube('shard', run.tubeLane, at, big)) : spawnTube('shard', run.tubeLane, at); run.lastShard = at; }
  }
  if (!run.collect && hit && at - run.lastGate > gap) {
    const mine = Math.round(car.x / ARC), count = audio.energy > .5 ? 4 : 3, first = Math.random() < .5 ? mine : Math.floor(Math.random() * SECTORS);
    for (let i = 0; i < count; i++) {
      const s = first + Math.round(i * SECTORS / count), lane = 100 + ((s % SECTORS) + SECTORS) % SECTORS;
      if (clear('gate', lane, at)) spawnTube('gate', s, at);
    }
    run.lastGate = at;
  }
}
function startTunnel() {
  if (objects.some((o) => o.kind === 'ramp') || car.jump) return;
  const a = stage.dist + 260;
  car.tube = { a, b: a + Math.max(900, car.speed * 15) };
  run.nextTunnel = run.time + 75; run.tubeLane = 0; run.wound = 0;
  call('Tunnel ahead. Drive up the walls.', 2.6);
}
function tunnelStep() {
  if (!car.tube && !run.waiting && !orbit.active && run.time > run.nextTunnel) startTunnel();
  if (!car.tube) { car.k = 0; return; }
  const { a, b } = car.tube, soft = (v) => { const t = Math.max(0, Math.min(1, v)); return t * t * (3 - 2 * t); };
  car.k = soft((stage.dist - a + 27) / 25) * soft((b + 30 - stage.dist) / 30) / TUBE;
  if (stage.dist > b + 40) { car.tube = null; car.k = 0; }
}

function jumpStep(dt) {
  const j = car.jump;
  if (!j) { car.air = 0; car.pitch = lerp(car.pitch, 0, dt * 9); car.roll = 0; return; }
  j.t += dt;
  const p = j.t / j.size.flight;
  car.air = Math.max(0, height(j.size, j.t));
  car.pitch = .2 - p * .34;
  if (j.trick) { j.spun = Math.min(1, (j.spun ?? 0) + dt / Math.min(.95, j.size.flight * .6)); car.roll = j.trick * Math.PI * 2 * j.spun * j.spun * (3 - 2 * j.spun); }
  if (!calm && j.size.cut) { cutK = p > .08 && p < .8 ? 1 : cutK; $('cut').classList.toggle('on', p > .08 && p < .84); }
  if (p < 1) return;
  const clean = j.trick && j.spun > .92;
  car.jump = null; car.air = 0; car.roll = 0; run.jumps++;
  run.score += (j.size.points + (clean ? 400 : 0)) * mult();
  shake = calm ? 0 : .06 * j.size.lift;
  stage.burst(car.x, 1, Math.round(j.size.points * .28), .3);
  for (let i = 0; i < j.size.lift * 2.7; i++) stage.tyreSmoke(car, 1.6);
  call(clean ? 'Barrel roll' : 'Clean landing', 1);
}

// Good driving fills the meter. It fills at half speed while burning, so a burn always ends.
function addNitro(n) {
  const was = run.nitro;
  run.nitro = Math.min(100, was + n * (run.burning ? .5 : 1));
  return !run.burning && was < 100 && run.nitro === 100;
}
function toggleNitro() {
  if (orbit.active) return;
  if (run.burning) { stopNitro(); return; }
  if (run.nitro < NITRO_MIN) { call(`Not enough nitro. ${run.collect ? 'Collect shards or drift' : 'Drift or dodge'} to fill it.`, 1.4); return; }
  run.burning = true; car.punch = 1; shake = calm ? 0 : .5;
  stage.burst(car.x, 2, 90, .6 + car.air);
  call(run.collect ? 'Nitro magnet' : 'Nitro', .8);
}
function stopNitro() { if (run.burning) { run.burning = false; run.safe = Math.max(run.safe, now + .7); } }
function nitroStep(dt) {
  if (run.burning) {
    run.nitro = Math.max(0, run.nitro - dt * 100 / NITRO_SECS);
    run.score += car.speed * dt * mult();
    run.flames = (run.flames ?? 0) + dt * 150;
    for (; run.flames > 1; run.flames--) stage.flame(car);
    if (!run.nitro) stopNitro();
  }
  car.nitro = lerp(car.nitro, run.burning ? 1 : 0, dt * (run.burning ? 7 : 3));
  car.punch = lerp(car.punch, 0, dt * 4);
}

// A drift saves up points while it lasts and pays out when it ends. A crash loses them.
function slideStep(dt, sliding, held) {
  const s = run.slide;
  if (!sliding) { if (s && (!held || (s.grace -= dt) < 0)) bankSlide(); return; }
  const side = Math.sign(car.vx);
  if (!s) { run.slide = { time: 0, points: 0, tier: 0, side, grace: .5 }; return; }
  s.grace = .5; s.time += dt; s.points += (120 + 100 * s.tier) * mult() * dt;
  if (side !== s.side) {
    const onBeat = now - run.lastKick < .16;
    s.side = side; s.time += onBeat ? .6 : .25; s.points += (onBeat ? 400 : 120) * mult();
    if (onBeat) { stage.burst(car.x, 1.4, 34, .4); call('Flick on the beat', .7); }
  }
  if (s.tier < DRIFTS.length - 1 && s.time > DRIFTS[s.tier + 1].at) { s.tier++; call(DRIFTS[s.tier].name, .7); stage.burst(car.x, 1.6, 24 * s.tier, .4); }
}
function bankSlide() {
  const s = run.slide;
  run.slide = null;
  if (!s) return;
  const d = DRIFTS[s.tier];
  if (d) s.points += d.bonus * mult();
  run.score += s.points; run.bestDrift = Math.max(run.bestDrift, s.points);
  if (!d) return;
  const full = addNitro(d.fill), before = mult();
  run.streak += s.tier * 2; run.best = Math.max(run.best, run.streak);
  car.punch = Math.max(car.punch, s.tier * .28);
  stage.burst(car.x, 1.4, 30 * s.tier, .5);
  call(`${d.name} +${Math.round(s.points).toLocaleString()}${mult() > before ? `. x${mult()}` : ''}${full ? '. Nitro full' : ''}`, 1.4);
}

function dodge(o, gap) {
  const late = now - (o.threat ?? -9) < .3;
  const [name, points, fill] = late ? ['Last second', 200, 10] : o.threat ? ['Dodge', 60, 4] : gap < 2.75 && Math.abs(car.vx) > 2 ? ['Close one', 80, 5] : [];
  if (!name) return;
  run.chain = now < run.chainEnd ? run.chain + 1 : 1; run.chainEnd = now + 3; run.dodges++;
  run.streak++; run.best = Math.max(run.best, run.streak);
  const style = run.slide ? 2 : 1;
  run.score += points * Math.min(5, run.chain) * style * mult();
  const full = addNitro(fill * (style > 1 ? 1.5 : 1));
  if (late || style > 1) stage.burst(car.x + Math.sign(o.x - car.x), 0, 26, .8);
  call(`${style > 1 ? `Drift ${name.toLowerCase()}` : name}${run.chain > 1 ? ` x${Math.min(5, run.chain)}` : ''}${full ? '. Nitro full' : ''}`, .8);
}

function queueOrbit() { run.waiting = true; call('Planet drift coming up', 3); }

// The road empties first, then the lap starts.
function orbitStep(dt) {
  if (audio.kick) run.lastKick = now;
  if (!orbit.active && !run.waiting && !car.tube && run.time > run.nextOrbit) queueOrbit();
  if (run.waiting && !objects.length && !car.jump) {
    run.waiting = false;
    bankSlide(); stopNitro();
    car.dir = run.orbits % 2 ? -1 : 1;
    orbit.start(now, { bpm: audio.bpm, lastKick: run.lastKick, level: run.orbits, dir: car.dir, touch: usedTouch });
    call('Planet drift', 1.4);
  }
  if (!orbit.active) { car.orbit = lerp(car.orbit, 0, dt * 2.2); return; }
  const over = orbit.update(now), p = orbit.progress;
  car.orbit = lerp(car.orbit, p > .94 ? 0 : 1, dt * 2.2);
  car.turn = Math.PI * 2 * (p * p * (3 - 2 * p));
  const was = car.x;
  car.x = lerp(car.x, (car.sway ?? 0) * car.orbit, dt * 2.6); car.vx = lerp(car.vx, (car.x - was) / Math.max(dt, .001), dt * 6);
  car.flick = lerp(car.flick ?? 0, 0, dt * 3.5);
  car.yaw = lerp(car.yaw, car.dir * -(.75 + Math.min(.3, orbit.chain * .045)) * car.orbit + car.flick, dt * 6);
  run.score += car.speed * dt * .4;
  run.puffs = (run.puffs ?? 0) + dt * (170 + Math.min(130, orbit.chain * 22)) * car.orbit;
  for (; run.puffs > 1; run.puffs--) stage.tyreSmoke(car, 1.3);
  if (!over) return;
  const all = orbit.hits === orbit.prompts.length, share = orbit.hits / orbit.prompts.length;
  run.orbits++; run.nextOrbit = run.time + 38;
  if (share >= .6) { run.score += (all ? 1500 : 500) * mult(); run.hull = Math.min(100, run.hull + (all ? 100 : 30)); stage.burst(car.x, 0, 160); }
  call(all ? `Full orbit, every beat.${run.collect ? '' : ' Hull restored.'}` : share >= .6 ? `Clean orbit, ${orbit.hits} of ${orbit.prompts.length}.${run.collect ? '' : ' Hull +30.'}` : `Slid wide, ${orbit.hits} of ${orbit.prompts.length}`, 2.4);
  orbit.stop(); car.turn = 0;
}
orbit.onJudge = (result, kind) => {
  if (result === 'miss') { run.streak = 0; car.flick = car.dir * .5; shake = calm ? 0 : .35; return; }
  run.streak++; run.best = Math.max(run.best, run.streak);
  run.score += (result === 'perfect' ? 200 : 100) * mult();
  car.flick = kind === 'left' ? .28 : kind === 'right' ? -.28 : 0;
  car.sway = kind === 'left' ? -2.1 : kind === 'right' ? 2.1 : 0;
  stage.burst(car.x, 1, result === 'perfect' ? 60 : 26);
};

function drive(dt) {
  const steer = Math.max(-1, Math.min(1, (keys.has('ArrowRight') || keys.has('KeyD') ? 1 : 0) - (keys.has('ArrowLeft') || keys.has('KeyA') ? 1 : 0) + touch));
  const tube = car.k > .5 / TUBE, leaving = car.tube && stage.dist > car.tube.b - car.speed * 1.6;
  const drifting = !car.jump && (keys.has('Space') || keys.has('ShiftLeft') || touchDrift) && Math.abs(car.vx) + Math.abs(steer) > .5;
  slideStep(dt, drifting && Math.abs(car.vx) > 3, keys.has('Space') || keys.has('ShiftLeft') || touchDrift);
  car.vx = lerp(car.vx, (leaving && tube ? -wrap(car.x) * 3 : steer * (drifting ? 17 : 12.5) * (tube ? 1.35 : car.jump ? .55 : 1)), dt * (drifting ? 4 : 11));
  car.x += car.vx * dt;
  if (tube) {
    run.wound += car.vx * dt;
    if (Math.abs(run.wound) > LOOP) { run.wound = 0; run.score += 500 * mult(); stage.burst(car.x, 0, 90); call('Full loop', 1); }
    car.x = wrap(car.x);
  }
  const wall = ROAD - 1.25;
  if (!car.tube && Math.abs(car.x) > wall || car.tube && !tube && car.k === 0 && Math.abs(car.x) > wall) { car.x = Math.sign(car.x) * wall; if (Math.abs(car.vx) > 6) stage.puff(car.x + Math.sign(car.x), 1, 1); car.vx = 0; }
  car.yaw = lerp(car.yaw, -car.vx * (drifting ? .042 : .016), dt * 9);
  if (drifting && Math.abs(car.vx) > 3) {
    run.puffs = (run.puffs ?? 0) + dt * (150 + 45 * (run.slide?.tier ?? 0));
    for (; run.puffs > 1; run.puffs--) stage.tyreSmoke(car, 1 + (run.slide?.tier ?? 0) * .3);
  }
  run.score += car.speed * dt * .2;
}

function collide(dt) {
  objects = objects.filter((o) => {
    const left = o.at - now;
    const pulled = run.collect && run.burning && o.kind === 'shard' && o.k > 0 === car.k > .5 / TUBE;
    if (pulled && left < .55) { const d = o.k ? wrap(car.x - o.x) : car.x - o.x; o.x += d * Math.min(1, dt * 9); if (!o.sky) o.y = lerp(o.y, .95 + car.air, dt * 9); }
    const w = stage.dist + left * car.speed, inside = car.tube && w > car.tube.a && w < car.tube.b;
    stage.place(o.mesh, o.x, o.y, -left * car.speed, o.k, o.kind === 'shard' ? o.spin + now * 3 : 0);
    o.mesh.visible = left * car.speed < 225 && Boolean(inside) === o.k > 0;
    if (o.kind === 'gate' && left > 0 && left < .9 && o.k > 0 === car.k > .5 / TUBE && Math.abs(o.k ? wrap(o.x - car.x) : o.x - car.x) < 1.95) o.threat = now;
    if (left > 0 || o.done) { if (left > (o.kind === 'ramp' ? -.3 : -.12)) return true; stage.release(o.kind, o.mesh); return false; }
    o.done = true;
    if (!o.mesh.visible || o.k > 0 !== car.k > .5 / TUBE) return true;
    const gap = Math.abs(o.k ? wrap(o.x - car.x) : o.x - car.x);
    if (o.kind === 'ramp') {
      if (gap < o.size.half + .45 && !car.jump) { car.jump = { t: 0, shot: run.jumps % 3, size: o.size }; call(`${o.size.name}. ← or → to roll`, 1.1); }
      return true;
    }
    if (o.sky ? !car.jump : car.air > 2 && !pulled) return true;
    if (o.kind === 'shard') {
      if (gap > (o.big ? 1.9 : 1.5) && !pulled) {
        // A miss costs one step of the multiplier, not the whole streak.
        if (run.collect && !o.sky) { run.missed++; run.streak = Math.max(0, run.streak - 8); }
        return true;
      }
      run.streak++; run.best = Math.max(run.best, run.streak); run.shards++;
      run.score += (o.big ? 200 : 50) * mult(); run.gems += o.big ? 1 : 0;
      if (run.collect && addNitro(o.big ? 3 : 1)) call('Nitro full', .9);
      stage.burst(o.x, 0, o.big ? 70 : 34, o.y);
      if (run.streak % 8 === 0 && run.streak <= 56) call(`x${mult()}`, .9);
      stage.release(o.kind, o.mesh);
      return false;
    }
    if (gap < 1.95) {
      if (run.burning) {
        run.smashed++; run.streak++; run.best = Math.max(run.best, run.streak); run.score += 150 * mult(); shake = calm ? 0 : .45;
        for (let i = 0; i < 50; i++) stage.puff(o.x, -.5, i % 3 ? 1 : 0, 2.8);
        stage.burst(o.x, -1, 50);
        call('Smash', .6);
        stage.release(o.kind, o.mesh);
        return false;
      }
      if (now < run.safe) return true;
      if (run.slide?.tier) { const half = run.slide.points / 2; run.score += half; call(`Drift cut short +${Math.round(half).toLocaleString()}`, 1); }
      run.slide = null; run.chain = 0;
      run.hull -= 20; run.streak = 0; run.safe = now + 1.1; stage.hit = 1; shake = calm ? 0 : 1;
      for (let i = 0; i < 90; i++) stage.puff(o.x, -.5, i % 3 ? 1 : 0, 2.4);
      stage.release(o.kind, o.mesh);
      if (run.hull <= 0) finish('Wrecked');
      return false;
    }
    dodge(o, gap);
    return true;
  });
}

const spot = new Vector3(), ahead = new Vector3(), side = new Vector3();
let cutShot = 0;
function aim(dt) {
  const c = stage.camera, wide = innerWidth > innerHeight;
  if (mode === 'menu') {
    const a = calm ? 0 : Math.sin(stage.time * .14);
    c.position.set(wide ? -7.6 : -13, 1.15 + a * .2, -2.2 + a * 1.1);
    c.up.set(0, 1, 0);
    c.lookAt(0, .95, -.1);
    c.fov = 48;
    c.setViewOffset(innerWidth, innerHeight, wide ? -innerWidth * .24 : 0, innerHeight * (wide ? .1 : .24), innerWidth, innerHeight);
  } else {
    c.clearViewOffset();
    launch = Math.min(1, launch + dt / 2.6);
    const e = 1 - (1 - launch) ** 3, boost = calm ? 0 : audio.bass * 1.2, rush = calm ? 0 : car.nitro + car.punch * .6;
    const j = shake * .22;
    shake = Math.max(0, shake - dt * 2.4);
    const round = car.k * TUBE, follow = 1 - e * (wide ? .35 : .08) * (1 - round);
    spot.set(car.x * follow - car.yaw * 3 * e, 1 + e * 1.35 + car.air * .55, 3.4 + e * (wide ? 2.5 : 4.4) - boost * .3 + rush * .5);
    ahead.set(car.x * follow, .85 + e * .75 + car.air * .7, -12 * e);
    if (car.orbit > .002) {
      const k = car.orbit * car.orbit * (3 - 2 * car.orbit), d = car.dir;
      spot.lerp(side.set((wide ? -4.6 : -5.2) * d + car.x * .6, 3.1, wide ? 9.4 : 12), k);
      ahead.lerp(side.set(d * (wide ? 2 : 2.4) + car.x * .6, 1.9, -4), k);
    }
    if (cutK > .001) {
      const p = car.jump ? car.jump.t / car.jump.size.flight : 1, s = car.x > 0 ? -1 : 1, shot = car.jump?.shot ?? cutShot, k = cutK * cutK * (3 - 2 * cutK);
      cutShot = shot;
      if (shot === 0) side.set(car.x + s * (wide ? 6.5 : 9), .9 + car.air * .5, -4.5 + p * 6);
      else if (shot === 1) side.set(car.x + s * 2.6, .5 + car.air * .25, -8 + p * 2.5);
      else side.set(car.x - s * 2.5, car.air + 5.5, 4.5 - p * 2);
      spot.lerp(side, k);
      ahead.lerp(side.set(car.x, car.air + .7, shot === 2 ? -3 : 0), k);
      if (!car.jump || p >= .8) cutK = Math.max(0, cutK - dt * 2.4);
    }
    // Everything above is laid out on a flat road; in the tunnel the whole view turns with the car.
    const f = stage.surface(car.x, 0, car.k), cs = Math.cos(f.a), sn = Math.sin(f.a);
    const bendTo = (v) => { const dx = v.x - car.x; v.set(f.x + cs * dx - sn * v.y, f.y + sn * dx + cs * v.y, v.z); };
    bendTo(spot); bendTo(ahead);
    c.position.copy(spot).add(side.set((Math.random() - .5) * j, (Math.random() - .5) * j, 0));
    c.up.set(-sn, cs, 0);
    c.lookAt(ahead);
    c.rotateZ(car.yaw * .07);
    c.fov = (wide ? 62 : 74) + audio.energy * 8 + boost + rush * 13;
  }
  c.updateProjectionMatrix();
}

let shown = '', gauge = '';
function hud(dt) {
  callTimer -= dt;
  if (callTimer <= 0) $('call').textContent = audio.silentFor > 3 ? 'No sound coming in. Press play on your music.' : '';
  const s = run.slide, n = Math.floor(run.nitro / 10), ready = run.burning || run.nitro >= NITRO_MIN;
  const lines = [s && s.time > .25 ? `drift [${'#'.repeat(s.tier)}${'.'.repeat(DRIFTS.length - 1 - s.tier)}] +${Math.round(s.points / 10) * 10}` : '', `nitro [${'#'.repeat(n)}${'.'.repeat(10 - n)}] ${run.burning ? 'burning' : ready ? usedTouch ? 'tap' : 'press ↑' : ''}`];
  $('drive').hidden = orbit.active;
  if (lines.join() !== gauge) { gauge = lines.join(); $('slide').textContent = lines[0]; $('nitro').textContent = lines[1]; $('nitro').classList.toggle('ready', ready); $('nitro').classList.toggle('burning', run.burning); }
  const bars = Math.ceil(Math.max(0, run.hull) / 10);
  const text = [Math.round(run.score).toLocaleString(), `x${mult()}  ${run.streak} streak`, run.collect ? `${run.shards} shards` : `hull [${'#'.repeat(bars)}${'.'.repeat(10 - bars)}]`, `${worlds[picker.current].name}${picker.locked ? ' (locked)' : ''}  ${Math.round(audio.bpm)} bpm${picker.locked ? '' : `  ${song.notes.map((n) => NOTES[n]).join(' ')}`}`];
  if (text.join() === shown) return;
  shown = text.join();
  ['score', 'mult', 'hull', 'world'].forEach((id, i) => { $(id).textContent = text[i]; });
}

document.querySelectorAll('.look').forEach((b) => { b.onclick = () => setLook(!stage.video); });
try { setLook(localStorage.ringroadLook === 'video'); } catch { setLook(false); }

const hot = document.documentElement.style;
function step(dt) {
  audio.update(dt);
  const heard = song.update(dt, audio);
  // Locking a style with G also brings back that style's own fixed colours.
  car.palette = mode === 'menu' || picker.locked ? null : heard;
  if (picker.update(dt, audio.mood)) { stage.setWorld(picker.current); if (mode === 'play') call(worlds[picker.current].name); }
  if (mode === 'play') {
    now += dt; run.time += dt; run.seen.add(picker.current);
    nitroStep(dt);
    // Obstacles arrive on the beat whatever the speed, so nitro eases in rather than making them jump.
    car.speed = lerp(car.speed, (run.burning ? 24 : 0) + 40 + audio.energy * 34 + audio.pace * 24 + 26 * (1 - Math.exp(-run.time / 240)), dt * .7);
    tunnelStep(); jumpStep(dt); orbitStep(dt);
    if (!orbit.active) { drive(dt); if (!run.waiting) compose(); }
    collide(dt);
  } else {
    car.speed = lerp(car.speed, 34, dt); car.yaw = lerp(car.yaw, 0, dt * 3); car.vx = lerp(car.vx, 0, dt * 3);
  }
  car.show = lerp(car.show, mode === 'menu' ? 1 : 0, dt * 1.8);
  stage.update(dt, audio, car);
  aim(dt);
  if (mode === 'play') hud(dt);
}

let last = performance.now(), painted = '';
function frame(t) {
  requestAnimationFrame(frame);
  if (t - last < FRAME - 2) return;
  const dt = Math.min(.05, (t - last) / 1000);
  last = t;
  if (mode === 'pause') return;
  step(dt);
  stage.render();
  const css = `#${stage.pal.trail.getHexString()}`;
  if (css !== painted) { painted = css; hot.setProperty('--hot', css); }
}
document.addEventListener('visibilitychange', () => { if (document.hidden) { pause(); audio.pause(); } else if (mode === 'over') audio.resume(); });
stage.loadCar().catch((e) => { console.error(e); $('error').textContent = 'The car model did not load. Start the game with play.bat, not by opening index.html.'; });
requestAnimationFrame(frame);
if (new URLSearchParams(location.search).has('debug')) window.ringroad = { audio, stage, picker, car, keys, orbit, song, step, begin, get run() { return run; }, get objects() { return objects; }, get mode() { return mode; } };
