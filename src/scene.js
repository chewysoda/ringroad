import * as THREE from 'three';
import { GLTFLoader } from '../vendor/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from '../vendor/jsm/loaders/DRACOLoader.js';
import { UnrealBloomPass } from '../vendor/jsm/postprocessing/UnrealBloomPass.js';
import { FullScreenQuad } from '../vendor/jsm/postprocessing/Pass.js';
import { mergeGeometries } from '../vendor/jsm/utils/BufferGeometryUtils.js';
import { BANDS } from './audio.js';
import { worlds, COLORS } from './worlds.js';

export const ROAD = 6.7;
export const TUBE = 7, SECTORS = 10;
const ROWS = 128, ROW_GAP = 2, FAR = 230, HIST = 90;
const ADD = { transparent: true, depthWrite: false, blending: THREE.AdditiveBlending };

const BEND = `
uniform vec2 uBend;
vec3 bend(vec3 p){ float d = max(0., -p.z); return p + vec3(uBend * d * d, 0.); }`;
const NOISE = `
float hash(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.-2.*f);
  return mix(mix(hash(i), hash(i+vec2(1,0)), f.x), mix(hash(i+vec2(0,1)), hash(i+vec2(1,1)), f.x), f.y); }
float fbm(vec2 p){ return noise(p)*.55 + noise(p*2.1+7.)*.28 + noise(p*4.3+3.)*.17; }`;

// Points round the lower half of each tyre, on its inner and outer edge, in the car's own space.
// Ten points a tyre, in the order front left, front right, rear left, rear right.
const TYRES = [-1.15, 1.5].flatMap((z) => [-.97, -.69, .69, .97].flatMap((side) => [-1, -.5, 0, .5, 1].map((a) => new THREE.Vector3(side, .35 - .35 * Math.cos(a), z + .35 * Math.sin(a)))));

function glyphAtlas() {
  const cols = 16, rows = worlds.length + 1, w = 40, h = 60;
  const canvas = document.createElement('canvas');
  canvas.width = cols * w; canvas.height = rows * h;
  const g = canvas.getContext('2d', { willReadFrequently: true });
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.font = `bold ${h * .8}px "Cascadia Mono", Consolas, "MS Gothic", monospace`;
  const draw = (ch, col, row) => {
    g.save();
    g.beginPath(); g.rect(col * w, row * h, w, h); g.clip();
    g.fillStyle = '#fff';
    g.fillText(ch, (col + .5) * w, (row + .54) * h, w);
    g.restore();
  };
  const ink = (ch) => {
    g.clearRect(0, 0, w, h); draw(ch, 0, 0);
    let s = 0;
    const d = g.getImageData(0, 0, w, h).data;
    for (let i = 3; i < d.length; i += 4) s += d[i];
    return s;
  };
  // Fonts differ in weight, so order each ramp by the ink it really puts down.
  const ramps = worlds.map((wd) => (wd.ramp === 'dots' ? null : [...wd.ramp].map((c) => [c, ink(c)]).sort((a, b) => a[1] - b[1]).map((x) => x[0])));
  g.clearRect(0, 0, w, h);
  ramps.forEach((ramp, row) => {
    for (let c = 0; c < cols; c++) {
      if (ramp) { draw(ramp[Math.round(c / (cols - 1) * (ramp.length - 1))], c, row); continue; }
      const r = c / (cols - 1) * .5;
      g.beginPath(); g.fillStyle = '#fff'; g.ellipse((c + .5) * w, (row + .5) * h, r * w, r * h * .8, 0, 0, 7); g.fill();
    }
  });
  ['|', '/', '-', '\\'].forEach((c, i) => draw(c, i, rows - 1));
  const tex = new THREE.CanvasTexture(canvas);
  tex.flipY = false;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  return { tex, cols, rows };
}

// The model is an open-top car. This closes the cabin into a coupe.
function hardtop() {
  const spine = [[-.24, 1.235, .56], [.1, 1.262, .59], [.45, 1.235, .58], [.75, 1.165, .54], [1.05, 1.085, .5], [1.3, 1.015, .46]];
  const curve = new THREE.CatmullRomCurve3(spine.map(([z, y, w]) => new THREE.Vector3(w, y, z)));
  const rows = 20, cols = 18, pos = [], idx = [];
  for (let i = 0; i <= rows; i++) {
    const p = curve.getPoint(i / rows);
    for (let j = 0; j <= cols; j++) {
      const u = j / cols * 2 - 1, a = Math.abs(u), top = Math.min(1, a / .78), down = Math.max(0, (a - .78) / .22);
      pos.push(Math.sign(u) * (top * p.x + down * (.7 - p.x)), p.y - top ** 4 * .06 - down * Math.max(0, p.y - .06 - .97), p.z);
      if (i < rows && j < cols) { const k = i * (cols + 1) + j, n = k + cols + 1; idx.push(k, n, k + 1, k + 1, n, n + 1); }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

const UP = new THREE.Vector3(0, 1, 0);

export class Stage {
  constructor(canvas) {
    const r = this.renderer = new THREE.WebGLRenderer({ canvas, powerPreference: 'low-power', antialias: false });
    r.setPixelRatio(1);
    r.autoClear = false;
    r.outputColorSpace = THREE.LinearSRGBColorSpace;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(62, 1, .1, 3000);
    this.pal = Object.fromEntries(COLORS.map((k) => [k, worlds[0][k].clone()]));
    this.k = 0; this.dist = 0; this.time = 0; this.cell = 1; this.bandsNow = worlds[0].bands;
    this.rampA = 0; this.rampB = 0; this.rampMix = 1; this.hit = 0; this.pulse = 9;
    this.bendV = new THREE.Vector2();
    this.shared = {
      uBend: { value: this.bendV }, uDist: { value: 0 }, uTime: { value: 0 }, uBass: { value: 0 }, uTreble: { value: 0 }, uBeat: { value: 0 }, uShow: { value: 1 }, uGain: { value: 1 }, uPulse: { value: 9 }, uSpeed: { value: 0 }, uPx: { value: 1 }, uSolid: { value: 1 }, uGlint: { value: 0 }, uNear: { value: 0 }, uTube: { value: new THREE.Vector2(1e6, 1e6) },
      ...Object.fromEntries(COLORS.map((k) => [k, { value: this.pal[k] }])),
    };
    this.buildSound(); this.buildSky(); this.buildPlanet(); this.buildRoad(); this.buildDust();
    this.buildStreaks(); this.buildFlecks(); this.buildGlints(); this.buildTrails(); this.buildSmoke(); this.buildTube(); this.buildProps(); this.buildPost();
    this.car = new THREE.Group();
    this.tyre = new THREE.Vector3();
    this.scene.add(this.car);
    this.resize();
    addEventListener('resize', () => this.resize());
  }

  mat(vertexShader, fragmentShader, uniforms = {}, extra = {}) {
    return new THREE.ShaderMaterial({ uniforms: { ...this.shared, ...uniforms }, vertexShader, fragmentShader, ...extra });
  }

  buildSound() {
    const tex = (w, h) => {
      const t = new THREE.DataTexture(new Uint8Array(w * h), w, h, THREE.RedFormat);
      t.magFilter = t.minFilter = THREE.LinearFilter; t.unpackAlignment = 1; t.needsUpdate = true;
      return t;
    };
    this.specTex = tex(BANDS, 1);
    this.histTex = tex(BANDS, ROWS);
    this.histTex.wrapT = THREE.RepeatWrapping;
    this.lastRow = -1;
  }

  buildSky() {
    const m = this.mat(`varying vec3 d; void main(){ d = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }`,
      `varying vec3 d; uniform vec3 nebA, nebB, nebC, planetA; uniform float uTime, uTreble, uBass, uGain; ${NOISE}
      float blob(vec2 p, vec2 c, float k){ p -= c; return exp(-dot(p, p) * k); }
      void main(){ vec3 n = normalize(d);
        vec2 p = n.xy;
        vec2 w = p + (vec2(fbm(p * 7.), fbm(p * 7. + 31.)) - .5) * .22;
        float line = w.y - .34 + w.x * .5;
        float band = exp(-pow(line * 9., 2.)) + blob(w, vec2(-.1, .5), 70.) + blob(w, vec2(.55, .2), 60.) * .45;
        float tex = smoothstep(.3, .85, fbm(p * 15. + uTime * .008)) * (.35 + 1.1 * noise(p * 60.));
        float hue = fbm(p * 5. + 9.);
        vec3 c = mix(nebB, planetA, smoothstep(.45, .62, hue));
        c = mix(c, nebA, smoothstep(.5, .7, fbm(p * 6. + 40.)));
        c = mix(c, nebC, smoothstep(.48, .64, fbm(p * 7. + 77.)) * .8);
        c *= tex * band * (.55 + uBass * .7);
        float core = blob(w, vec2(-.11, .47), 500.) + blob(w, vec2(-.5, .57), 300.) + blob(w, vec2(-.26, .44), 700.) + blob(w, vec2(.42, .2), 900.) * .5;
        c += (nebA + .25) * core * (.4 + tex) * (1.2 + uBass * 2.);
        gl_FragColor = vec4(c * uGain, 1.); }`, {}, { side: THREE.BackSide, depthWrite: false });
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(2500, 24, 16), m);
    this.sky.renderOrder = -10;
    const pos = [], rnd = [];
    for (let i = 0; i < 1300; i++) {
      const v = new THREE.Vector3().randomDirection().multiplyScalar(2200);
      v.y = Math.abs(v.y) * (Math.random() < .8 ? 1 : -1);
      pos.push(v.x, v.y, v.z); rnd.push(Math.random());
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('r', new THREE.Float32BufferAttribute(rnd, 1));
    this.stars = new THREE.Points(g, this.mat(`attribute float r; varying float a; uniform float uTime, uTreble, uPx;
      void main(){ a = (.25 + r * .6) * (1. + uTreble * 2.5 * step(.6, fract(r * 91. + uTime * (.4 + r)))); gl_PointSize = uPx * (1. + 1.6 * step(.85, r)); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }`,
      `varying float a; uniform vec3 rim; void main(){ gl_FragColor = vec4(mix(vec3(1.), rim, .5) * a, 1.); }`, {}, ADD));
    this.scene.add(this.sky, this.stars);
  }

  buildPlanet() {
    this.sun = new THREE.Vector3(-.9, .3, -.3).normalize();
    this.sunTo = new THREE.Vector3();
    this.near = new THREE.Vector3();
    const vert = `varying vec3 n, v, o; void main(){ vec4 w = modelMatrix * vec4(position,1.); o = normalize(position); n = normalize(mat3(modelMatrix) * normal); v = normalize(cameraPosition - w.xyz); gl_Position = projectionMatrix * viewMatrix * w; }`;
    const frag = `varying vec3 n, v, o; uniform vec3 planetA, planetB, nebA, nebC; uniform sampler2D uSpec; uniform float uTime, uBands, uLive, uBeat, uGain, uShow, uNear; uniform vec3 uSun; ${NOISE}
      void main(){
        float lon = o.x * 1.1 + o.z * .8;
        float swirl = fbm(vec2(lon * 2.5 + uTime * .03, o.y * 9.)) - .5;
        float lat = clamp(o.y * .5 + .5 + o.x * .06 + swirl * .07, 0., 1.);
        float s = texture2D(uSpec, vec2(abs(lat - .5) * 1.9, .5)).r * uLive;
        float band = smoothstep(.25, .8, .5 + .5 * sin(lat * uBands * 6.283 + swirl * 4.));
        float wisp = smoothstep(.42, .72, fbm(vec2(lon * 3. + swirl, lat * 22.)));
        float zone = fbm(vec2(lat * 5. + 3., swirl * .8));
        vec3 deep = mix(mix(planetA, nebC * .8, smoothstep(.45, .6, zone)), nebA * .8, smoothstep(.42, .3, zone));
        vec3 c = deep * (.5 + swirl * .7) + mix(planetB, planetA, .25) * (band * .45 + wisp * .3) * (.35 + s * 1.1);
        float lit = smoothstep(.05, 1., dot(n, uSun)) * mix(1., .85, uShow);
        float air = pow(1. - max(dot(n, v), 0.), 2.5) * smoothstep(-.05, .5, dot(n, uSun));
        gl_FragColor = vec4((c * (lit * mix(1.5, 1.05, uNear) + uNear * (.13 + s * .5)) + (planetA + .12) * (air * (.9 + uBeat * .5) + uNear * pow(1. - max(dot(n, v), 0.), 4.) * (.7 + uBeat))) * uGain, 1.); }`;
    const mk = (live) => this.mat(vert, frag, { uSpec: { value: this.specTex }, uBands: { value: 9 }, uLive: { value: live }, uSun: { value: live ? this.sun : new THREE.Vector3(-.8, .3, .35).normalize() } });
    this.planetMat = mk(1);
    this.planet = new THREE.Group();
    this.planet.add(new THREE.Mesh(new THREE.SphereGeometry(310, 64, 48), this.planetMat));
    const ring = new THREE.Mesh(new THREE.RingGeometry(400, 520, 96, 1), this.mat(
      `varying vec2 p; void main(){ p = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }`,
      `varying vec2 p; uniform vec3 trail; uniform sampler2D uSpec; void main(){ float r = (length(p) - 400.) / 120.; float s = texture2D(uSpec, vec2(r, .5)).r; gl_FragColor = vec4(trail * (.015 + s * .16) * step(.6, fract(r * 9.)), 1.); }`,
      { uSpec: { value: this.specTex } }, { ...ADD, side: THREE.DoubleSide }));
    ring.rotation.set(-1.38, .28, 0);
    this.planet.add(ring);
    const moonMat = mk(0);
    this.moons = [[-250, 520, 36], [-480, 330, 11], [-560, 210, 12], [620, 560, 24], [-400, 250, 8]].map(([x, y, r]) => {
      const m = new THREE.Mesh(new THREE.SphereGeometry(r, 20, 14), moonMat);
      m.position.set(x, y, -1100); m.userData.x = x;
      this.scene.add(m);
      return m;
    });
    this.scene.add(this.planet);
  }

  buildRoad() {
    const g = new THREE.PlaneGeometry(ROAD * 2, FAR + 14, 1, 90);
    g.rotateX(-Math.PI / 2); g.translate(0, 0, -FAR / 2 + 7);
    this.road = new THREE.Mesh(g, this.mat(`varying vec3 p; ${BEND} void main(){ p = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(bend(position),1.); }`,
      `varying vec3 p; uniform vec2 uTube; uniform vec3 trail, trail2, nebB, nebC, planetA; uniform float uDist, uPulse, uBass; ${NOISE}
      void main(){
        if (-p.z > uTube.x && -p.z < uTube.y) discard;
        float x = abs(p.x), z = uDist - p.z, far = clamp(-p.z / ${FAR}., 0., 1.);
        float w = .02 + far * .4;
        float edge = smoothstep(w + .06, .0, abs(x - ${(ROAD - .25).toFixed(2)}));
        float lx = abs(abs(mod(p.x + 1.3, 2.6) - 1.3) - 1.3);
        float lane = smoothstep(.03 + far * .3, 0., lx) * step(.7, fract(z / 14.)) * step(x, 5.);
        float g = floor(p.x * 26.);
        float groove = step(.8, hash(vec2(g, 3.))) * smoothstep(.5, .75, noise(vec2(g * 7., z * .22))) * (1. - smoothstep(.1, .5, far));
        float wave = exp(-pow((-p.z - uPulse * 190.) / 7., 2.)) * exp(-uPulse * 1.8);
        vec3 c = edge * mix(planetA, trail, .55) * (.7 + uBass * 1.4) + (mix(trail, trail2, step(.5, fract(floor(p.x / 2.6 + .5) * .5))) + .3) * lane * .9 + mix(nebB, nebC, step(.6, hash(vec2(g, 11.)))) * groove * (.1 + uBass * .16) + trail * wave * .3 * smoothstep(4., 30., -p.z);
        gl_FragColor = vec4(c * (1. - far * far * .85), 1.); }`));
    this.road.frustumCulled = false;
    this.scene.add(this.road);
  }

  // The ring's dust is a scrolling spectrogram: sound lands at the horizon and drives toward you.
  buildDust() {
    const pos = [], rnd = [], cols = 56, rows = Math.floor(FAR / ROW_GAP);
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) for (const s of [-1, 1]) {
      pos.push(s, c / cols, r); rnd.push(Math.random(), Math.random());
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('r', new THREE.Float32BufferAttribute(rnd, 2));
    this.dust = new THREE.Points(g, this.mat(`attribute vec2 r; uniform sampler2D uHist; uniform float uRow, uFrac, uPx, uTime, uTreble; uniform vec3 nebA, nebB, nebC, planetA, planetB; varying vec3 c; ${BEND}
      void main(){
        float s = texture2D(uHist, vec2(position.y, (uRow + position.z + .5) / ${ROWS}.)).r;
        float side = ${(ROAD + 1.2).toFixed(1)} + pow(position.y, 1.35) * 62. + r.x * .35;
        vec3 p = vec3(position.x * side, -.3 + s * s * (3. + position.y * 15.) + r.y * .15, -(position.z - uFrac) * ${ROW_GAP}. + 6. + r.y);
        float groove = .25 + 1.6 * pow(fract(sin(position.y * 917.) * 437.), 2.);
        vec3 tone = position.y < .33 ? mix(nebA, nebB, position.y * 3.) : position.y < .66 ? mix(nebB, nebC, position.y * 3. - 1.) : mix(nebC, planetA, position.y * 3. - 2.);
        c = mix(tone, mix(tone, planetB, .5), s) * (.3 * groove + s * s * 3.2) * (.4 + r.y * 1.2) * (1. - position.z / ${rows}. * .6);
        c += (planetA + .5) * step(.982 - uTreble * .03, fract(r.x * 57. + r.y * 13. + floor(uTime * 9.) * .377)) * (.8 + uTreble * 1.6);
        vec4 mv = viewMatrix * vec4(bend(p), 1.);
        gl_PointSize = uPx * clamp(30. / -mv.z, 1., 3.);
        gl_Position = projectionMatrix * mv; }`,
      `varying vec3 c; void main(){ gl_FragColor = vec4(c, 1.); }`, { uHist: { value: this.histTex }, uRow: { value: 0 }, uFrac: { value: 0 } }, ADD));
    this.dust.frustumCulled = false;
    this.scene.add(this.dust);
  }

  buildStreaks() {
    const pos = [], end = [];
    for (let i = 0; i < 260; i++) {
      const a = Math.random() * Math.PI, r = 16 + Math.random() * 90, z = Math.random() * 400;
      for (const e of [0, 1]) { pos.push(Math.cos(a) * r * 1.3, Math.sin(a) * r + 2, z); end.push(e); }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('e', new THREE.Float32BufferAttribute(end, 1));
    this.streaks = new THREE.LineSegments(g, this.mat(`attribute float e; uniform float uDist, uSpeed; varying float a;
      void main(){ vec3 p = position; p.z = -mod(position.z - uDist * 1.6, 400.) + 12. - e * uSpeed * .16; a = (1. - e) * uSpeed / 110.; gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.); }`,
      `varying float a; uniform vec3 rim; void main(){ gl_FragColor = vec4(vec3(1.6, 1.25, .8) * rim * a, 1.); }`, {}, ADD));
    this.streaks.frustumCulled = false;
    this.scene.add(this.streaks);
  }

  // Sparkles hanging in the air all around the car, near ones included.
  buildFlecks() {
    const pos = [], rnd = [];
    for (let i = 0; i < 1100; i++) {
      pos.push((Math.random() - .5) * 60, Math.random() ** 1.5 * 26 + .05, Math.random() * 90);
      rnd.push(Math.random(), Math.random());
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('r', new THREE.Float32BufferAttribute(rnd, 2));
    const m = new THREE.Points(g, this.mat(`attribute vec2 r; uniform float uDist, uTime, uTreble, uPx; uniform vec3 rim, nebA, nebB, nebC; varying vec3 c;
      void main(){ vec3 p = position; p.z = -mod(position.z - uDist * .22, 90.) + 6.; p.x += sin(uTime * .4 + r.x * 6.3) * .5;
        float tw = .35 + .65 * step(.35, fract(r.x * 37. + uTime * (.5 + r.y * 1.5)));
        c = (r.y < .25 ? nebA + .08 : r.y < .5 ? nebB + .12 : r.y < .75 ? nebC + .08 : rim) * tw * (.5 + r.x * 1.4 + uTreble * 2.);
        vec4 mv = viewMatrix * vec4(p, 1.); gl_PointSize = uPx * (1. + step(.8, r.x) * 1.2); gl_Position = projectionMatrix * mv; }`,
      `varying vec3 c; void main(){ gl_FragColor = vec4(c, 1.); }`, {}, ADD));
    m.frustumCulled = false;
    this.scene.add(m);
  }

  // Four-pointed stars that flare on the higher notes, in the air and far off in the sky.
  buildGlints() {
    const pos = [], rnd = [];
    for (let i = 0; i < 230; i++) {
      const far = i > 120;
      pos.push((Math.random() - .5) * (far ? 1500 : 54), Math.random() * (far ? 700 : 17) + (far ? 20 : .3), far ? -1050 : Math.random() * 80);
      rnd.push(Math.random(), Math.random(), far ? 1 : 0);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('r', new THREE.Float32BufferAttribute(rnd, 3));
    const m = new THREE.Points(g, this.mat(`attribute vec3 r; uniform float uDist, uTime, uTreble, uGlint, uPx; uniform vec3 rim, planetA, pickup, nebA, nebC; varying vec3 c;
      void main(){ vec3 p = position; if (r.z < .5) p.z = -mod(p.z - uDist * .3, 80.) + 4.;
        float slot = floor(uTime * 1.4 + r.x * 9.), on = fract(sin(slot * 12.9 + r.y * 78.2) * 43758.5), t = fract(uTime * 1.4 + r.x * 9.);
        float a = pow(sin(t * 3.1416), 3.) * step(.45 - uTreble * .35, on) * (.5 + uTreble * 1.2 + uGlint * 1.1);
        vec3 tint = r.y < .4 ? rim : r.y < .6 ? pickup : r.y < .74 ? planetA + .35 : r.y < .87 ? nebA + .2 : nebC + .15;
        c = tint * a * 1.7;
        vec4 mv = viewMatrix * vec4(p, 1.);
        gl_PointSize = a < .03 ? 0. : uPx * (9. + r.x * r.x * 40.) * (.55 + a * .6) * (r.z > .5 ? .8 : clamp(16. / max(-mv.z, 1.), .5, 1.5));
        gl_Position = projectionMatrix * mv; }`,
      `varying vec3 c; void main(){ vec2 p = abs(gl_PointCoord - .5) * 2.; float star = max(exp(-p.x * 26.) * (1. - p.y), exp(-p.y * 26.) * (1. - p.x)) + exp(-dot(p, p) * 60.); gl_FragColor = vec4(c * star, 1.); }`, {}, ADD));
    m.frustumCulled = false;
    this.scene.add(m);
  }

  // The road surface at sideways distance s: flat when k is 0, wrapped round the tunnel when k is 1 / TUBE.
  surface(s, h = 0, k = 0) {
    if (k < 1e-4) return { x: s, y: h, a: 0 };
    const a = k * s;
    return { x: Math.sin(a) / k - Math.sin(a) * h, y: (1 - Math.cos(a)) / k + Math.cos(a) * h, a };
  }
  wheelAt(st, side, lz = 1.42) {
    const lx = side * .82, c = Math.cos(st.yaw), n = Math.sin(st.yaw);
    return { s: st.x + lx * c + lz * n, z: lz * c - lx * n, h: st.air - Math.sin(st.pitch) * lz };
  }

  // Each line is the path its own rear wheel really took, so drifts, jumps and wall rides all draw themselves.
  buildTrails() {
    this.trails = [-1, 1].map((side) => {
      const g = new THREE.BufferGeometry(), idx = [];
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(HIST * 6), 3));
      for (let i = 0; i < HIST - 1; i++) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
      g.setIndex(idx);
      const hue = side < 0 ? 'trail' : 'trail2';
      const m = new THREE.Mesh(g, this.mat(`varying float z; void main(){ z = position.z; gl_Position = projectionMatrix * viewMatrix * vec4(position,1.); }`,
        `varying float z; uniform vec3 ${hue}; uniform float uBass, uBeat, uGain, uTime; void main(){ gl_FragColor = vec4((1. + 1.4 * step(.86, fract(sin(floor(z * 5. - uTime * 30.) * 91.7) * 437.5))) * mix(1., uGain, .5) * (${hue} + .1) * (1.5 + uBass * 2.4 + uBeat) * smoothstep(30., 6., z), 1.); }`, {}, { ...ADD, side: THREE.DoubleSide }));
      m.frustumCulled = false;
      this.scene.add(m);
      return { mesh: m, side, path: [] };
    });
  }
  clearTrails() { for (const t of this.trails) t.path.length = 0; }
  drawTrails(st, wd) {
    for (const t of this.trails) {
      const w = this.wheelAt(st, t.side), p = this.surface(w.s, w.h + .06, st.k);
      const head = { w: this.dist - w.z, x: p.x, y: p.y, ux: -Math.sin(p.a), uy: Math.cos(p.a) };
      while (t.path.length && t.path[0].w >= head.w - .25) t.path.shift();
      t.path.unshift(head);
      if (t.path.length > HIST) t.path.length = HIST;
      const a = t.mesh.geometry.attributes.position, n = t.path.length;
      for (let i = 0; i < HIST; i++) {
        const q = t.path[Math.min(i, n - 1)], f = t.path[Math.max(0, Math.min(i, n - 1) - 1)], b = t.path[Math.min(i + 1, n - 1)];
        const tx = f.x - b.x, ty = f.y - b.y, tz = b.w - f.w || -1;
        let sx = q.uy * tz, sy = -q.ux * tz, sz = q.ux * ty - q.uy * tx;
        const l = wd / (Math.hypot(sx, sy, sz) || 1), z = this.dist - q.w;
        sx *= l; sy *= l; sz *= l;
        a.setXYZ(i * 2, q.x - sx, q.y - sy, z - sz); a.setXYZ(i * 2 + 1, q.x + sx, q.y + sy, z + sz);
      }
      a.needsUpdate = true;
    }
  }

  buildSmoke() {
    const N = this.smokeN = 1700, g = new THREE.BufferGeometry();
    this.smokeP = Array.from({ length: N }, () => ({ life: 0, max: 1, x: 0, y: -99, z: 0, vx: 0, vy: 0, vz: 0, dx: 0, dy: -1, spark: 0 }));
    this.smokeI = 0;
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(N * 3), 3));
    g.setAttribute('d', new THREE.BufferAttribute(new Float32Array(N * 2), 2));
    this.smoke = new THREE.Points(g, this.mat(`attribute vec2 d; varying vec2 k; varying float near; uniform float uRes;
      void main(){ k = d; vec4 mv = viewMatrix * vec4(position,1.); near = smoothstep(.8, 3.2, -mv.z); gl_PointSize = d.x <= 0. ? 0. : clamp(uRes * (d.y > 1.5 ? .26 * d.x : mix(.55 + (1. - d.x) * 3.4, .028, d.y)) / max(-mv.z, .8), 1.2, uRes * .35); gl_Position = projectionMatrix * mv; }`,
      `varying vec2 k; varying float near; uniform vec3 planetA, rim, hazard, pickup, nebA, nebC, trail2; uniform float uTime; void main(){ float r = length(gl_PointCoord - .5) * 2.; float a = max(0., 1. - r); vec3 smoke = mix(mix(planetA, trail2, .4) * .8, rim, k.x * k.x) * a * a * k.x * smoothstep(1., .9, k.x) * .042; vec3 spark = mix(hazard, vec3(1.,.9,.6), k.x) * 3. * step(r, 1.) * k.x; vec2 q = abs(gl_PointCoord - .5) * 2.; float star = max(exp(-q.x * 14.) * (1. - q.y), exp(-q.y * 14.) * (1. - q.x)) + exp(-dot(q, q) * 26.); float tint = fract(k.y); vec3 glit = (tint < .25 ? pickup : tint < .5 ? rim : tint < .75 ? nebC + .15 : nebA + .3) * star * 2.4 * k.x * (.35 + .65 * step(.4, fract(uTime * 9. + tint * 23.))); gl_FragColor = vec4((k.y > 1.5 ? glit : mix(smoke, spark, k.y)) * near, 1.); }`,
      { uRes: { value: 500 } }, ADD));
    this.smoke.frustumCulled = false;
    this.scene.add(this.smoke);
  }

  emit(s, h, z, vs, vh, vz, spark, max) {
    const p = this.smokeP[this.smokeI++ % this.smokeN], f = this.surface(s, h, this.k), c = Math.cos(f.a), n = Math.sin(f.a);
    Object.assign(p, { x: f.x, y: f.y, z, vx: vs * c - vh * n, vy: vs * n + vh * c, vz, spark, max, life: max, dx: n, dy: -c });
  }
  puff(x, z, spark, spread = 1) {
    if (spark === 2) spark += Math.random() * .98;
    this.emit(x + (Math.random() - .5) * .4, .25, z, (Math.random() - .5) * (spark ? 7 : 3) * spread, spark ? 2 + Math.random() * 5 : 1 + Math.random() * 1.4, 0, spark, spark ? .2 + Math.random() * .3 : .7 + Math.random() * .4);
  }
  // Lifts the car until no tyre is below the surface, since a turned or leaning car reaches further up a curved wall.
  seat(f, k) {
    const sunk = (t) => {
      const p = this.tyre.copy(t).applyEuler(this.car.rotation).add(this.car.position);
      return k < 1e-4 ? -p.y : Math.hypot(p.x, p.y - 1 / k) - 1 / k + .012;
    };
    for (let pass = 0; pass < 2; pass++) {
      const deep = Math.max(0, ...TYRES.map(sunk));
      this.car.position.x -= Math.sin(f.a) * deep; this.car.position.y += Math.cos(f.a) * deep;
    }
    // Suspension: a wheel left hanging reaches down to the surface.
    this.wheels?.forEach((o, i) => {
      o.userData.y ??= o.position.y;
      o.position.y = o.userData.y - Math.min(.17, Math.max(0, -Math.max(...TYRES.slice(i * 10, i * 10 + 10).map(sunk))));
    });
  }
  // Tyre smoke is thrown out behind the car, along the way its tail is pointing.
  tyreSmoke(st, power) {
    for (const side of [-1, 1]) {
      const w = this.wheelAt(st, side), v = 3 + Math.random() * 5;
      this.emit(w.s + (Math.random() - .5) * .3, .2, w.z + Math.random() * .4, Math.sin(st.yaw) * v + (Math.random() - .5) * 2.4, .6 + Math.random() * 2.2 * power, Math.cos(st.yaw) * v, 0, .8 + Math.random() * .8);
      if (Math.random() < .4) this.emit(w.s, .15, w.z, Math.sin(st.yaw) * v * 1.6 + (Math.random() - .5) * 5, 1 + Math.random() * 4, v, Math.random() < .6 ? 1 : 2 + Math.random() * .98, .2 + Math.random() * .35);
    }
  }
  flame(st) {
    for (const side of [-1, 1]) {
      const w = this.wheelAt(st, side * .45, 2.25);
      this.emit(w.s, w.h + .42, w.z, Math.sin(st.yaw) * 6 + (Math.random() - .5) * 1.6, (Math.random() - .5) * 1.2, 5 + Math.random() * 7, Math.random() < .55 ? 2 + Math.random() * .98 : 1, .12 + Math.random() * .22);
    }
  }
  burst(x, z, n, h = .9) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * 6.283, v = 2 + Math.random() * 7;
      this.emit(x, h, z + (Math.random() - .5), Math.cos(a) * v, Math.sin(a) * v + 2, 0, 2 + Math.random() * .98, .5 + Math.random() * .9);
    }
  }

  // A tunnel wrapped round the road. Its panels light up with the spectrum and some are open to space.
  buildTube() {
    const g = new THREE.CylinderGeometry(TUBE, TUBE, FAR + 14, 60, 80, true);
    g.rotateX(Math.PI / 2); g.translate(0, TUBE, -FAR / 2 + 7);
    this.tube = new THREE.Mesh(g, this.mat(`varying vec3 p; ${BEND} void main(){ p = position; gl_Position = projectionMatrix * viewMatrix * vec4(bend(position), 1.); }`,
      `varying vec3 p; uniform sampler2D uSpec; uniform vec2 uTube; uniform vec3 trail, trail2, nebA, nebB, nebC, bg; uniform float uDist, uBeat, uPulse, uBass, uGain; ${NOISE}
      void main(){
        float ahead = -p.z; if (ahead < uTube.x || ahead > uTube.y) discard;
        float th = atan(p.x, ${TUBE.toFixed(1)} - p.y) / 6.28318, w = (uDist - p.z) / 9.;
        float sec = th * ${SECTORS}. + .5, id = floor(sec), bay = floor(w);
        vec2 q = vec2(fract(sec), fract(w)), e = min(q, 1. - q);
        float far = clamp(ahead / ${FAR}., 0., 1.), pane = step(.05, e.x) * step(.06 + far * .1, e.y);
        float r = hash(vec2(mod(id, ${SECTORS}.) + 3., bay));
        if (r > .74 && pane > .5) discard;
        float band = texture2D(uSpec, vec2(fract(r * 7.3) * .9, .5)).r;
        vec3 hue = r < .25 ? nebA : r < .5 ? nebB : nebC;
        float ring = smoothstep(.06 + far * .2, 0., e.y), rail = smoothstep(.022 + far * .09, 0., e.x);
        float wave = exp(-pow((ahead - uPulse * 190.) / 8., 2.)) * exp(-uPulse * 1.5);
        vec3 c = bg * .3 + hue * band * band * .55 * pane * (.4 + .6 * step(.4, fract(q.y * 7.)));
        c += mix(trail, trail2, step(.5, fract(bay * .5))) * ring * (.55 + uBass * 1.3 + wave * 3.) + mix(nebB, nebC, .5) * rail * .5 + trail * wave * .35;
        gl_FragColor = vec4(c * uGain * (1. - far * .55), 1.); }`, { uSpec: { value: this.specTex } }, { side: THREE.DoubleSide }));
    this.tube.frustumCulled = false; this.tube.visible = false;
    this.scene.add(this.tube);
    const lip = this.mat(`void main(){ gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }`, `uniform vec3 trail2; uniform float uBeat; void main(){ gl_FragColor = vec4((trail2 + .2) * (1.6 + uBeat), 1.); }`);
    this.lips = [0, 1].map(() => { const m = new THREE.Mesh(new THREE.TorusGeometry(TUBE + .1, .22, 8, 64), lip); m.visible = false; this.scene.add(m); return m; });
  }

  buildProps() {
    const box = (w, h, d, x, y, r = 0) => new THREE.BoxGeometry(w, h, d).rotateZ(r).translate(x, y, 0);
    const W = 2.45, H = 2.9, T = .34, STRIP = 36;
    const part = (g, id) => g.setAttribute('part', new THREE.Float32BufferAttribute(Array(g.attributes.position.count).fill(id), 1));
    this.gateGeo = mergeGeometries([
      part(box(W, T, T, 0, T / 2), 0), part(box(W + T, T, T, 0, H), 0), part(box(T, H, T, -W / 2, H / 2), 0), part(box(T, H, T, W / 2, H / 2), 0),
      part(new THREE.PlaneGeometry(W, H).translate(0, H / 2, 0), 1), part(new THREE.PlaneGeometry(W + 1.3, H + .85).translate(0, H / 2 + .4, -.25), 3),
      part(new THREE.PlaneGeometry(W, STRIP, 1, 24).rotateX(-Math.PI / 2).translate(0, .06, STRIP / 2), 2),
    ]);
    this.shardGeo = new THREE.OctahedronGeometry(.62);
    const glow = (key) => this.mat(`varying vec3 n; void main(){ n = normalize(mat3(modelMatrix) * normal); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }`,
      `varying vec3 n; uniform vec3 ${key}; uniform float uBeat, uSolid; void main(){ gl_FragColor = vec4(${key} * ${key === 'hazard' ? 'uSolid' : '1.'} * (.75 + .7 * abs(n.z) + uBeat * .5), 1.); }`);
    // A pale frame round dark-backed stripes reads against any sky, and the strip on the road marks the blocked lane.
    this.gateMat = this.mat(`attribute float part; varying float id; varying vec3 p; uniform vec2 uBend;
      void main(){ p = position; id = part; vec4 w = modelMatrix * vec4(position, 1.);
        float here = max(0., -w.z), home = max(0., -modelMatrix[3].z);
        if (part > 1.5 && part < 2.5) w.xy += uBend * (here * here - home * home);
        gl_Position = projectionMatrix * viewMatrix * w; }`,
      `varying float id; varying vec3 p; uniform vec3 hazard; uniform float uBeat, uSolid, uTime;
      void main(){
        vec3 c;
        if (id < .5) c = mix(hazard, vec3(1.), .45) * (2. + uBeat * .7);
        else if (id < 1.5) c = hazard * mix(.04, 2. + uBeat * .6, step(.5, fract((p.x + p.y) * .8)));
        else if (id > 2.5) c = vec3(0.);
        else {
          float x = abs(p.x) / ${(W / 2).toFixed(3)}, fade = 1. - p.z / ${STRIP}.;
          if (step(.86, x) + step(.5, fract(p.z * .4 + x * .8 - uTime * 1.5)) < .5) discard;
          c = hazard * (.3 + fade * 1.3);
        }
        gl_FragColor = vec4(c * uSolid, 1.); }`, {}, { side: THREE.DoubleSide });
    this.shardMat = glow('pickup');
    const w = 1.75, h = 1.1, l = 10, ramp = new THREE.BufferGeometry();
    ramp.setAttribute('position', new THREE.Float32BufferAttribute([-w, 0, 0, w, 0, 0, w, h, -l, -w, h, -l, -w, 0, -l, w, 0, -l], 3));
    ramp.setIndex([0, 1, 2, 0, 2, 3, 0, 3, 4, 1, 5, 2, 3, 2, 5, 3, 5, 4]);
    this.kinds = {
      gate: [this.gateGeo, this.gateMat], shard: [this.shardGeo, this.shardMat],
      ramp: [ramp, this.mat(`varying vec3 p; void main(){ p = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }`,
        `varying vec3 p; uniform vec3 pickup, trail2; uniform float uTime, uBeat; void main(){ float x = abs(p.x) / ${w.toFixed(2)}; float edge = smoothstep(.86, .93, x) + smoothstep(9.3, 9.7, -p.z); float chev = step(.5, fract(-p.z * .32 + x * .9 - uTime * 2.6)); gl_FragColor = vec4(pickup * (edge * 1.3 + chev * (.35 + uBeat * .5)) + trail2 * .06, 1.); }`, {}, { side: THREE.DoubleSide })],
    };
    this.free = { gate: [], shard: [], ramp: [] };
  }

  obtain(kind) {
    const m = this.free[kind].pop() ?? new THREE.Mesh(...this.kinds[kind]);
    m.visible = true;
    this.scene.add(m);
    return m;
  }
  release(kind, m) { this.scene.remove(m); this.free[kind].push(m); }
  place(m, x, y, z, k = 0, spin = 0) {
    const d = Math.max(0, -z) ** 2, f = this.surface(x, y, k);
    m.position.set(f.x + this.bendV.x * d, f.y + this.bendV.y * d, z);
    m.rotation.set(0, spin, f.a, 'ZYX');
  }

  async loadCar() {
    const draco = new DRACOLoader().setDecoderPath('vendor/jsm/libs/draco/gltf/');
    const gltf = await new GLTFLoader().setDRACOLoader(draco).loadAsync('assets/car.glb');
    draco.dispose();
    const vert = `varying vec3 n, v; void main(){ vec4 w = modelMatrix * vec4(position,1.); n = normalize(mat3(modelMatrix) * normal); v = normalize(cameraPosition - w.xyz); gl_Position = projectionMatrix * viewMatrix * w; }`;
    const shell = (body, extra) => this.mat(vert, `varying vec3 n, v; uniform vec3 rim, planetA, trail; uniform float uBass, uBeat, uGain, uShow;
      void main(){ vec3 N = normalize(n); if (!gl_FrontFacing) N = -N;
        float side = smoothstep(-.5, .9, dot(N, normalize(vec3(-.75, .6, .1))));
        float f = pow(1. - max(dot(N, v), 0.), 7.) * side;
        vec3 L = normalize(vec3(-.7, .4, -.6));
        float s = pow(max(dot(reflect(-v, N), L), 0.), 26.);
        float glint = pow(max(dot(reflect(-v, N), normalize(vec3(-.55, .12, .5))), 0.), 40.);
        vec3 c = (rim * (f * (.55 + uBeat * .4) + s * .8 + glint * uShow * 2.2)) * ${body.toFixed(2)} + trail * pow(max(-N.y, 0.), 2.) * (.04 + uBass * .3);
        gl_FragColor = vec4(c * uGain, 1.); }`, {}, { side: THREE.DoubleSide, ...extra });
    const paint = shell(1), dark = shell(.35);
    const drop = [];
    gltf.scene.traverse((o) => {
      if (['yellow_trim', 'blue', 'leather', 'carpet', 'interior_dark', 'interior_light', 'plastic_gray', 'steering_wheel'].includes(o.name)) drop.push(o);
      if (o.isMesh) o.material = o.name === 'body' || o.name.startsWith('rim') || o.name === 'chrome' || o.name === 'trim' ? paint : dark;
    });
    drop.forEach((o) => o.removeFromParent());
    this.wheels = ['wheel_fl', 'wheel_fr', 'wheel_rl', 'wheel_rr'].map((n) => gltf.scene.getObjectByName(n));
    this.car.add(gltf.scene);
    const box = new THREE.Box3().setFromObject(gltf.scene.getObjectByName('body'));
    const body = gltf.scene.getObjectByName('body');
    const line = new THREE.Mesh(body.geometry, this.mat(`varying vec3 n; varying vec3 q; void main(){ vec4 w = modelMatrix * vec4(position, 1.); n = normalize(mat3(modelMatrix) * normal); q = position; w.xyz += n * .0016 * distance(cameraPosition, w.xyz); gl_Position = projectionMatrix * viewMatrix * w; }`,
      `varying vec3 n, q; uniform vec3 rim, planetA; uniform float uBeat, uGain; ${NOISE}
      void main(){ float key = smoothstep(-.3, .9, dot(normalize(n), normalize(vec3(-.8, .55, .1)))); float grain = .45 + .8 * noise(q.xz * 14. + q.y * 9.); gl_FragColor = vec4(mix(planetA * .5 + .12, rim * 1.9, key) * grain * (1. + uBeat * .5) * mix(1., uGain, .6), 1.); }`, {}, { side: THREE.BackSide }));
    body.add(line);
    const top = new THREE.Mesh(hardtop(), dark);
    top.add(new THREE.Mesh(top.geometry, line.material));
    this.car.add(top);
    const red = this.lampMat = new THREE.MeshBasicMaterial({ color: 0xff1408 });
    const zz = box.max.z - .02;
    for (const x of [-.8, -.53, .53, .8]) {
      const t = new THREE.Mesh(new THREE.TorusGeometry(.115, .011, 8, 32), red);
      t.position.set(x, .8, zz - Math.abs(x) * .12 + .03);
      this.car.add(t);
    }
    const bar = new THREE.Mesh(new THREE.BoxGeometry(.6, .022, .03), red);
    bar.position.set(0, .95, zz + .02);
    this.car.add(bar);
  }

  buildPost() {
    const opt = { type: THREE.HalfFloatType, depthBuffer: true };
    this.rt = new THREE.WebGLRenderTarget(4, 4, opt);
    this.bloom = new UnrealBloomPass(new THREE.Vector2(4, 4), 1, .75, .3);
    // The glow is added smoothly between the characters, so keep it out of the scene picture.
    this.bloom.blendMaterial.colorWrite = false;
    const { tex, cols, rows } = glyphAtlas();
    this.post = new THREE.ShaderMaterial({
      depthTest: false, depthWrite: false,
      uniforms: { t: { value: this.rt.texture }, glow: { value: this.bloom.renderTargetsHorizontal[0].texture }, grain: { value: 0 }, video: { value: 0 }, mesh: { value: 3 }, dot_: { value: 3 }, atlas: { value: tex }, size: { value: new THREE.Vector2() }, cell: { value: new THREE.Vector2(8, 12) }, rampA: { value: 0 }, rampB: { value: 0 }, mixR: { value: 1 }, edges: { value: 0 }, hit: { value: 0 }, bg: this.shared.bg },
      vertexShader: `void main(){ gl_Position = vec4(position.xy, 0., 1.); }`,
      fragmentShader: `uniform sampler2D t, atlas, glow; uniform float grain, dot_, video, mesh; uniform vec2 size, cell; vec2 pitch; uniform float rampA, rampB, mixR, edges, hit; uniform vec3 bg;
        ${NOISE}
        vec3 tap(vec2 id){ vec2 q = pitch * .22, c = (id + .5) * pitch; return (texture2D(t, (c + q) / size).rgb + texture2D(t, (c - q) / size).rgb + texture2D(t, (c + vec2(q.x, -q.y)) / size).rgb + texture2D(t, (c + vec2(-q.x, q.y)) / size).rgb) * .25; }
        float lum(vec3 c){ return 1. - exp(-(max(c.r, max(c.g, c.b)) * .7 + dot(c, vec3(.3)) * .5) * 1.7); }
        // A smooth picture with a fine glowing mesh woven over it, as in the reference clip.
        vec3 woven(vec2 px){
          px.x += floor(hit * step(.7, noise(vec2(floor(px.y / 9.) * .35, hit * 9.))) * 14.);
          float k = mesh * .34;
          vec3 c = vec3(texture2D(t, (px + vec2(k, 0.)) / size).r, texture2D(t, px / size).g, texture2D(t, (px - vec2(k, 0.)) / size).b);
          vec3 round_ = (texture2D(t, (px + vec2(mesh, 0.)) / size).rgb + texture2D(t, (px - vec2(mesh, 0.)) / size).rgb + texture2D(t, (px + vec2(0., mesh)) / size).rgb + texture2D(t, (px - vec2(0., mesh)) / size).rgb) * .25;
          c = max(c + (c - round_) * .55, 0.);
          vec3 glowing = texture2D(glow, px / size).rgb, haze = 1. - exp(-glowing * .95);
          float l = lum(c);
          vec3 img = 1. - exp(-c * 1.9);
          img = max(mix(vec3(dot(img, vec3(.3, .5, .2))), img, 1.35), 0.);
          vec2 q = (px - .5) / mesh, id = floor(q + .5), w = .5 + .5 * cos(q * 6.2832);
          float thread = mix(w.x * w.y, w.y, .3 * hash(vec2(id.y, 5.))) * (.55 + .6 * hash(vec2(id.y, 1.))) * (.7 + .4 * hash(vec2(id.x, 2.)));
          float flick = .55 + .9 * hash(id + floor(grain * 10.) * .17);
          float body = l + .35 * lum(glowing * .6) * smoothstep(.02, .2, l);
          vec3 fringe = 1. + (vec3(hash(id + 3.), hash(id + 17.), hash(id + 29.)) - .5) * .7;
          vec3 o = img * .5 + mix(img, vec3(1.), .4) * fringe * thread * flick * sqrt(body) * smoothstep(.03, .2, l) * 1.25;
          o += step(.988, hash(id + 61.)) * w.x * w.y * smoothstep(.1, .3, l) * fringe * 1.1;
          float hot = smoothstep(.66, .92, l);
          o = mix(o, vec3(1., .985, .94), hot);
          return o + haze * (1. - hot * .6);
        }
        vec4 grade(vec3 o, vec2 px){ o += bg * .3; vec2 e = px / size - .5; o *= 1. - dot(e, e) * .75; return vec4(pow(max(o, 0.), vec3(.68)), 1.); }
        void main(){
          vec2 px = gl_FragCoord.xy;
          if (video > .5) { gl_FragColor = grade(woven(px), px); return; }
          float tear = hit * step(.72, noise(vec2(floor(px.y / cell.y) * .35, hit * 9.))) * 5.;
          float row = hash(floor(px / cell)) < mixR ? rampB : rampA;
          bool film = row < .5;
          pitch = film ? vec2(dot_) : cell;
          vec2 id = floor(px / pitch), uv = fract(px / pitch);
          id.x += floor(tear);
          vec3 c = tap(id);
          float l = lum(c);
          float g = floor(pow(max(l - .04, 0.) / .96, .62) * 15.99);
          if (edges > .5 && row > .5) {
            float gx = lum(tap(id + vec2(1,0))) - lum(tap(id - vec2(1,0)));
            float gy = (lum(tap(id + vec2(0,1))) - lum(tap(id - vec2(0,1)))) * cell.x / cell.y;
            if (length(vec2(gx, gy)) > .34 && l > .14) { row = ${rows - 1}.; g = mod(floor(atan(gy, gx) / 3.14159 * 4. + 4.5), 4.); g = g == 1. ? 3. : g == 3. ? 1. : g; }
          }
          float ink = textureLod(atlas, vec2((g + clamp(uv.x, .02, .98)) / ${cols}., (row + 1. - clamp(uv.y, .02, .98)) / ${rows}.), max(0., log2(40. / cell.x) - .7)).a;
          vec3 tone = c / max(max(c.r, max(c.g, c.b)), .001);
          vec3 haze = (1. - exp(-texture2D(glow, px / size).rgb * .85));
          vec3 o;
          if (film) {
            float h = hash(id + 7.), lit = l * (.6 + .8 * hash(id + floor(grain * 8.) * .13));
            float rad = .22 + .5 * sqrt(min(lit, 1.));
            float dotInk = smoothstep(rad + .18, rad - .12, length(uv - .5)) * smoothstep(.02, .16, lit);
            float solid = smoothstep(.72, .93, l);
            tone += (vec3(h, hash(id + 19.), hash(id + 43.)) - .5) * .4;
            tone = mix(tone, vec3(1., .97, .92), smoothstep(.62, .92, l) * .92);
            o = tone * mix(dotInk * (.25 + 1.1 * lit), 1., solid) + haze * (1. - solid * .5);
          } else {
            tone = mix(tone, vec3(1.), smoothstep(.8, 1., l) * .5) * (.5 + l * .95);
            o = tone * ink * 1.15 + (1. - exp(-texture2D(t, px / size).rgb * .9)) * .42 + haze * .55;
          }
          gl_FragColor = grade(o, px); }`,
    });
    this.quad = new FullScreenQuad(this.post);
  }

  resize() {
    const w = innerWidth, h = innerHeight, s = Math.min(1, (this.light ? 540 : 1080) / Math.min(w, h), (this.light ? 960 : 1920) / Math.max(w, h));
    this.renderer.setSize(w, h, false);
    const rw = Math.max(2, Math.round(w * s)), rh = Math.max(2, Math.round(h * s));
    this.rt.setSize(rw, rh);
    const soft = Math.min(1, 540 / Math.min(rw, rh));
    this.bloom.setSize(Math.round(rw * soft), Math.round(rh * soft));
    this.shared.uPx.value = Math.max(1, Math.min(rw, rh) / 620);
    this.smoke.material.uniforms.uRes.value = rh;
    this.post.uniforms.size.value.set(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.setCell(this.cell);
  }
  setCell(k) {
    this.cell = Math.min(2.5, Math.max(.6, k));
    // Whole-pixel sizes would jump between column counts, so characters may be a fraction of a pixel wide.
    const wide = Math.max(2.5, (this.light ? 14 : 10) / 3 * this.cell);
    this.post.uniforms.cell.value.set(wide, wide * 1.6);
    this.post.uniforms.mesh.value = Math.max(2, Math.round(this.cell * Math.min(innerWidth, innerHeight) / 380));
    this.post.uniforms.dot_.value = Math.max(this.light ? 2 : 1, Math.round(this.cell * Math.min(innerWidth, innerHeight) / (this.light ? 555 : 840)));
  }
  setLight(on) { this.light = on; this.resize(); }
  setVideo(on) { this.video = on; this.setSolid(); this.post.uniforms.video.value = on ? 1 : 0; }
  setWorld(i) { this.rampA = this.rampB; this.rampB = i; this.rampMix = 0; this.setSolid(); }
  // Smooth pictures burn bright red out to white, so only the character styles get full strength.
  setSolid() { this.shared.uSolid.value = this.video ? .42 : worlds[this.rampB].ramp === 'dots' ? .5 : 1; }

  update(dt, audio, st) {
    const w = worlds[this.rampB], k = Math.min(1, dt * 1.6), S = this.shared;
    this.time += dt; this.dist += st.speed * dt;
    const from = st.palette ?? w;
    for (const c of COLORS) this.pal[c].lerp(from[c], k);
    this.bandsNow += (w.bands - this.bandsNow) * k;
    S.uGain.value += ((st.palette ? .5 + w.gain * .5 : w.gain) - S.uGain.value) * k;
    this.bloom.strength += (w.bloom - this.bloom.strength) * k;
    const T = this.bloom.bloomTintColors, h = this.pal.halo;
    [0, 0, .45, .85, 1].forEach((a, i) => T[i].set(1 + (h.r * .85 - 1) * a, 1 + (h.g * .85 - 1) * a, 1 + (h.b * .85 - 1) * a));
    this.rampMix = Math.min(1, this.rampMix + dt * .9);
    this.hit = Math.max(0, this.hit - dt * 2.2);
    this.pulse = audio.kick ? 0 : this.pulse + dt;
    this.bendV.set(Math.sin(this.dist * .0021) * .0011 + Math.sin(this.dist * .0008) * .0007, Math.sin(this.dist * .0013) * .00022 - .0001);
    const bendIn = st.orbit * st.orbit;
    this.bendV.x += (st.dir * .0035 - this.bendV.x) * bendIn; this.bendV.y *= 1 - bendIn;
    S.uGlint.value = Math.max(audio.note ? 1 : 0, S.uGlint.value * Math.exp(-dt * 7));
    S.uDist.value = this.dist % 72000; S.uTime.value = this.time; S.uBass.value = audio.bass; S.uTreble.value = audio.treble;
    S.uBeat.value = audio.beat; S.uPulse.value = this.pulse; S.uSpeed.value = st.speed + st.nitro * 80;

    for (let i = 0; i < BANDS; i++) this.specTex.image.data[i] = audio.spectrum[i] * 255;
    this.specTex.needsUpdate = true;
    const row = Math.floor(this.dist / ROW_GAP), newest = row + Math.floor(FAR / ROW_GAP);
    if (newest !== this.lastRow) {
      for (let r = Math.max(this.lastRow + 1, newest - ROWS + 1); r <= newest; r++) this.histTex.image.data.set(this.specTex.image.data, (r % ROWS) * BANDS);
      this.lastRow = newest;
      this.histTex.needsUpdate = true;
    }
    this.dust.material.uniforms.uRow.value = row % ROWS;
    this.dust.material.uniforms.uFrac.value = this.dist / ROW_GAP - row;
    this.planetMat.uniforms.uBands.value = this.bandsNow;
    const swing = this.bendV.x * 150000;
    const side = st.show, loud = Math.min(1, Math.max(0, (audio.energy - .35) * 1.6));
    const o = st.orbit * st.orbit * (3 - 2 * st.orbit), turn = st.turn * st.dir;
    this.planet.position.set(40 + swing + 960 * side, 150 - 20 * side, -1000 + 870 * side).lerp(this.near.set(160 * st.dir, 24, -110), o);
    S.uNear.value = o;
    this.planet.scale.setScalar(1 - o * .75);
    this.sky.rotation.y = this.stars.rotation.y = turn;
    // Quiet music leaves a thin crescent. Loud music turns the lit face toward you.
    this.sunTo.set(-.88, .3, -.32 + loud * .75).lerp(new THREE.Vector3(-.75, .25, -.6), side).applyAxisAngle(UP, turn).normalize();
    this.sun.lerp(this.sunTo, Math.min(1, dt * (1.2 + o * 8))).normalize();
    S.uShow.value = side;
    this.planet.children[0].rotation.y = this.time * .02 + turn;
    for (const m of this.moons) m.position.set(m.userData.x + swing * .8, m.position.y, -1100).applyAxisAngle(UP, turn);

    const f = this.surface(st.x, st.air, st.k);
    this.car.position.set(f.x, f.y, 0);
    this.car.rotation.set(st.pitch, st.yaw, f.a - st.vx * .009 * (1 - .85 * st.k * TUBE) + st.roll, 'ZYX');
    this.seat(f, st.k);
    this.k = st.k;
    const tube = st.tube ? [st.tube.a - this.dist, st.tube.b - this.dist] : [1e6, 1e6];
    S.uTube.value.set(...tube);
    this.tube.visible = tube[0] < FAR && tube[1] > -8;
    this.lips.forEach((m, i) => { m.visible = tube[i] < FAR && tube[i] > -8; if (m.visible) this.place(m, 0, TUBE, -tube[i]); });
    this.wheels?.forEach((o) => { o.rotation.x -= st.speed * dt / .36; });
    this.lampMat?.color.setRGB(1.5 + audio.bass * 3, .05 + audio.beat * .2, .04);

    this.drawTrails(st, .07 + audio.bass * .06 + st.nitro * .09);

    const P = this.smoke.geometry.attributes.position, D = this.smoke.geometry.attributes.d;
    this.smokeP.forEach((p, i) => {
      if (p.life > 0) { p.life -= dt; p.x += p.vx * dt; p.y += p.vy * dt; p.z += (p.vz + st.speed * (p.spark >= 2 ? .06 : p.spark ? .2 : .07)) * dt; if (p.spark) { const g = (p.spark >= 2 ? 5 : 14) * dt; p.vx += p.dx * g; p.vy += p.dy * g; } }
      P.setXYZ(i, p.x, p.y, p.z); D.setXY(i, Math.max(0, p.life / p.max), p.spark);
    });
    P.needsUpdate = D.needsUpdate = true;
  }

  render() {
    this.sky.position.copy(this.camera.position); this.stars.position.copy(this.camera.position);
    const r = this.renderer, u = this.post.uniforms;
    r.setRenderTarget(this.rt); r.clear(); r.render(this.scene, this.camera);
    this.bloom.render(r, null, this.rt, 0, false);
    u.rampA.value = this.rampA; u.rampB.value = this.rampB; u.mixR.value = this.rampMix; u.edges.value = worlds[this.rampB].edges; u.hit.value = this.hit; u.grain.value = this.time;
    r.setRenderTarget(null);
    this.quad.render(r);
  }
}
