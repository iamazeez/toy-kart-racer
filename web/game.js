// Toy Kart Racer — three.js game. Props come from kit.glb (built with Bob, assets/kit.pipe);
// cars, plants, terrain and textures are generated in car-model.js, nature.js and gfx.js.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { createSky, createPost, asphaltTex, curbTex, groundTex, pbrCopy, loadPhotoTex, roadPhoto, roadLinesTex } from './gfx.js';
import { buildTerrain, makeNature, grassField, makeClouds, windUniform } from './nature.js';
import { buildCar } from './car-model.js';
import { loadRealCars, buildRealCar } from './car-real.js';
import { plantTrees, updateTrees } from './trees-real.js';
import KIT_B64 from './kit-glb.js';
import { createAudio } from './audio.js';
import { FLAGS, DRAGON } from './svg-assets.js';
import { COLORS as STREET_COLORS, STREET } from './street-assets.js';

const LAPS = 3;
const ROAD_HALF = 7;          // road half-width
const MAX_SPEED = 36;
const BOOST_SPEED = 54;
const $ = (id) => document.getElementById(id);

// ---------- racers ----------
const RACERS = [
  // real-car paints; model = which car (car-real.js MODELS), accent = livery stripes and brake calipers
  { name: 'Papaya',   color: 0xff6a00, css: '#ff6a00', model: 'mclaren', accent: 0x161616 },
  { name: 'Midnight', color: 0x1b3a86, css: '#1b3a86', model: 'gtr',     accent: 0xc9a03a },
  { name: 'Silver',   color: 0xbfc4cb, css: '#bfc4cb', model: 'mclaren', accent: 0xc4161c },
  { name: 'Crimson',  color: 0x8f0d14, css: '#8f0d14', model: 'gtr',     accent: 0x141414 },
];
let chosen = 0;
try { chosen = Math.min(3, Math.max(0, +localStorage.getItem('kart.car') || 0)); } catch {}

// ---------- deterministic random ----------
let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;

// ---------- renderer / scene ----------
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.9;
$('game').appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.fog = new THREE.Fog(0xc4ecff, 150, 1100);
const camera = new THREE.PerspectiveCamera(62, innerWidth / innerHeight, 0.3, 3000);
const sky = createSky(renderer, scene);
const post = createPost(renderer, scene, camera);
const GFX = ['Low', 'Medium', 'High'];
let gfxLocked = false;
try { const q = localStorage.getItem('kart.gfx'); if (q !== null) { post.setQuality(+q); gfxLocked = true; } else post.setQuality(1); } catch { post.setQuality(1); }
const hemi = new THREE.HemisphereLight(0xdff3ff, 0x6fbf5a, 0.4);
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xfff3dc, 1.9);
const sunDir = new THREE.Vector3(-0.45, 0.8, 0.4);
sun.castShadow = true;
sun.shadow.mapSize.setScalar(post.quality === 2 ? 4096 : 2048);
Object.assign(sun.shadow.camera, { left: -60, right: 60, top: 60, bottom: -60, near: 1, far: 260 });
sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.04;
scene.add(sun, sun.target);

addEventListener('resize', () => {
  post.resize();
  camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
});

function canvasTex(w, h, draw, repeat) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; }
  return t;
}

// ---------- tracks ----------
// Each circuit: control points (x, z), colours, and which Bob models line the road.
const TREE = { gen: 'tree', style: { leaves: [0x2f5a1c, 0x5f8d2c] }, w: 5, s: [0.9, 1.35], r: 4, sway: true };
const PINE = { gen: 'pine', style: {}, w: 5, s: [0.85, 1.3], r: 3.5 };
const MUSH = { parts: ['mush_stem', 'mush_cap', 'mush_dots'], w: 3, s: [1.4, 3], r: 3, sway: true };
const BUSH = { gen: 'bush', style: {}, w: 4, s: [0.8, 1.5], r: 2.2 };
const ROCK = { gen: 'rock', style: { rock: 0x8a857c, top: 0x56702e }, w: 2, s: [0.9, 2.4], r: 2.5 };
const HOUSE = { parts: ['house_walls', 'house_roof', 'house_door', 'house_win'], w: 1.2, s: [1.2, 1.6], r: 7, house: true, colors: { 1: [0x4f7bff, 0xff5f7e, 0xffb92e, 0x9b5cff, 0x22c3a6] } };
// realistic trees (trees-real.js / EZ-Tree): species preset and height range in metres
const OAK = { real: 'Oak Medium', h: [10, 15], w: 5, r: 4 };
const ASH = { real: 'Ash Medium', h: [12, 17], w: 4, r: 4.5 };
const PINE_R = { real: 'Pine Medium', h: [13, 20], w: 5, r: 3 };
const ASPEN = { real: 'Aspen Medium', h: [12, 18], w: 4, r: 2.5 };
const KERB = ['#c8202a', '#f2f2f2'];   // real red-and-white rumble strips
const TRACKS = [
  {
    id: 'meadow', name: 'Meadow Loop',
    ctrl: [[0, 60], [0, -40], [20, -110], [80, -135], [135, -95], [115, -30], [62, -8], [72, 52], [135, 82], [125, 145], [45, 158], [-12, 122]],
    sky: ['#3aa8ff', '#8ed8ff', '#d9f4ff'], fog: 0xc4ecff, hemi: 0x6fbf5a, hemiSky: 0xdff3ff, sun: [0xfff3dc, 1.9, 220, 55], backdrop: 'hills',
    ground: ['#62d24a', '#58c443', 'rgba(255,255,160,'], road: '#6f6a8f', curb: KERB, puff: 0x9be07a,
    scenery: [OAK, ASH, PINE_R, ROCK], hdri: 'kloofendal_48d_partly_cloudy_puresky',
    skyP: { turbidity: 3, rayleigh: 1.3, mie: 0.004, mieG: 0.85, floor: 0x4f6a35 }, sunEl: 42, sunI: 3.0, fogNF: [160, 1300], fogC: 0xb8cde0,
    asphalt: '#46484e', land: { tex: 'grass', tint: '#5d9538', hills: 26, mountains: 210, snowLine: 150, rock: 0x77746c, seed: 3 },
    grass: [0x5c8f30, 0x6fa23a, 0x84ac40, 0x4f8a2c, 0x9aae48],
  },
  {
    id: 'autumn', name: 'Autumn Valley', theme: 'meadow',
    ctrl: [[0, 40], [0, -60], [30, -120], [95, -125], [120, -70], [80, -30], [115, 15], [135, 80], [90, 130], [30, 115]],
    sky: ['#5f9fe0', '#a9cdef', '#f3e6cf'], fog: 0xe8dcc6, hemi: 0x8a7a4a, hemiSky: 0xfff0dc, sun: [0xffe2b8, 1.8, 140, 30], backdrop: 'hills',
    ground: ['#a08a3a', '#8f7a30', 'rgba(255,230,160,'], road: '#55555e', curb: KERB, puff: 0xd8c08a,
    scenery: [ASPEN, { ...OAK, leafTint: 0xe08a3a }, { ...ASH, leafTint: 0xf0b050 }, { ...PINE_R, w: 2 }, ROCK],
    skyP: { turbidity: 4, rayleigh: 1.6, mie: 0.006, mieG: 0.86, floor: 0x6a5a35 }, sunEl: 26, sunI: 2.8, fogNF: [160, 1200], fogC: 0xd9c6a8,
    asphalt: '#45474c', land: { tex: 'grass', tint: '#8c8a3c', hills: 30, mountains: 190, snowLine: 175, rock: 0x7a7266, seed: 5 },
    grass: [0x8a8a3a, 0xa09040, 0x7a7a30, 0xb0a050], hdri: 'kloofendal_48d_partly_cloudy_puresky',
  },
  {
    id: 'snow', name: 'Snowy Peaks',
    ctrl: [[0, 30], [0, -100], [30, -150], [75, -130], [70, -60], [100, -20], [160, -50], [200, -10], [185, 60], [110, 85], [45, 75]],
    sky: ['#5fb4ff', '#b5ddff', '#f0f8ff'], fog: 0xe6f2ff, hemi: 0xdfe9ff, hemiSky: 0xeaf2ff, sun: [0xf2f6ff, 1.5, 200, 35], backdrop: 'mountains',
    ground: ['#f4f8ff', '#e9f1ff', 'rgba(150,190,255,'], road: '#5d6b8a', curb: KERB, puff: 0xffffff,
    scenery: [
      { ...PINE_R, w: 8, leafTint: 0xc9d6d2 },     // snow-dusted
      { ...PINE_R, w: 3 },
      { ...ROCK, w: 3, style: { rock: 0x76808c, top: 0xf4f8ff } },
    ], hdri: 'snow_field_puresky',
    snow: true, grip: 0.85,
    skyP: { turbidity: 2, rayleigh: 0.9, mie: 0.003, mieG: 0.8, floor: 0xdde6f0 }, sunEl: 26, sunI: 2.8, fogNF: [120, 1000], fogC: 0xd3dfec,
    asphalt: '#4a4f57', land: { tex: 'snow', hills: 34, mountains: 320, mtnScale: 220, rock: 0x5d6470, snowLine: -5, seed: 7 },
  },
  {
    id: 'beach', name: 'Sunny Beach',
    ctrl: [[0, 20], [-25, -70], [20, -150], [120, -170], [185, -110], [150, -40], [205, 25], [180, 110], [90, 135], [35, 90]],
    sky: ['#ff7f6b', '#ffb37a', '#ffe7bd'], fog: 0xffd0a8, hemi: 0xffe39a, hemiSky: 0xffe0c8, sun: [0xffb070, 2.1, 255, 16], backdrop: 'islands',
    ground: ['#ffe08a', '#ffd76f', 'rgba(255,255,255,'], road: '#77779a', curb: KERB, puff: 0xffeaa8,
    scenery: [
      { gen: 'palm', style: {}, w: 7, s: [0.9, 1.25], r: 3, sway: true },
      { ...ROCK, w: 2, style: { rock: 0x9a8a74 } },
    ], hdri: 'belfast_sunset_puresky',
    water: true,
    skyP: { turbidity: 6, rayleigh: 2.6, mie: 0.008, mieG: 0.92, floor: 0x8a6a4a }, sunEl: 9, sunI: 3.0, fogNF: [180, 1300], fogC: 0xe8b090,
    asphalt: '#57575a', land: { tex: 'sand' }, grass: [0x9aa456, 0xb8b070, 0x7f8f45], grassN: 3000,
  },
  {
    id: 'city', name: 'Toy Town',
    ctrl: [[0, 50], [0, -50], [10, -80], [40, -90], [120, -90], [150, -80], [160, -50], [150, -20], [120, -10], [95, 0], [90, 30], [100, 55], [130, 70], [140, 100], [125, 128], [95, 135], [35, 135], [8, 120]],
    sky: ['#5a46c8', '#ff8fb5', '#ffd49a'], fog: 0xf3b0c0, hemi: 0x8a86a8, hemiSky: 0xc8c0ff, sun: [0xffb27a, 1.8, 250, 20], backdrop: 'skyline',
    ground: ['#bfc6d2', '#b5bcc9', 'rgba(255,255,255,'], road: '#4b5563', curb: KERB, puff: 0xdddddd,
    scenery: [], city: true, glow: true, hdri: 'aarfontein_dusk',
    skyP: { turbidity: 8, rayleigh: 3.0, mie: 0.01, mieG: 0.95, floor: 0x3a3540 }, sunEl: 5, sunI: 2.6, fogNF: [140, 1000], fogC: 0xc39aa6,
    asphalt: '#3c3e44', land: { tex: 'pavement' },
  },
];
let trackIdx = 0;
const SURPRISE = TRACKS.length; // index of the random circuit
try { trackIdx = Math.min(SURPRISE, Math.max(0, +localStorage.getItem('kart.track') || 0)); } catch {}
let track = TRACKS[Math.min(trackIdx, TRACKS.length - 1)];

// ---------- Surprise Track: a new random circuit every time ----------
function trackOk(ctrl) {
  const curve = new THREE.CatmullRomCurve3(ctrl.map(([x, z]) => new THREE.Vector3(x, 0, z)), true, 'centripetal');
  const L = curve.getLength();
  if (L < 520 || L > 1100) return false;
  const M = 400, pts = curve.getSpacedPoints(M); pts.pop();
  const ds = L / M, skip = Math.ceil(70 / ds);
  // no two parts of the road closer than 40 (the road is ~17 wide)
  for (let i = 0; i < M; i += 2) for (let j = i + skip; j < M; j += 2) {
    if (M - (j - i) < skip) continue;
    if (pts[i].distanceToSquared(pts[j]) < 40 * 40) return false;
  }
  // no corner tighter than radius 12
  const k = Math.max(2, Math.round(8 / ds));
  for (let i = 0; i < M; i++) {
    const a = pts[(i - k + M) % M], b = pts[i], c = pts[(i + k) % M];
    const cross = Math.abs((b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x));
    if (cross > 1e-6 && (a.distanceTo(b) * b.distanceTo(c) * a.distanceTo(c)) / (2 * cross) < 12) return false;
  }
  return true;
}
function makeSurprise() {
  let sd = (Date.now() % 2147483646) + 1;
  const r = () => ((sd = (sd * 16807) % 2147483647) - 1) / 2147483646;
  const base = TRACKS[Math.floor(r() * TRACKS.length)];
  for (let attempt = 0; attempt < 300; attempt++) {
    const n = 7 + Math.floor(r() * 5), sx = 0.8 + r() * 0.7, sz = 0.8 + r() * 0.7, ctrl = [];
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + (r() - 0.5) * 0.45, rad = 50 + r() * 80;
      ctrl.push([Math.round(Math.cos(a) * rad * sx), Math.round(Math.sin(a) * rad * sz)]);
    }
    if (trackOk(ctrl)) return { ...base, id: 'surprise', theme: base.id, name: `Surprise ${base.name}`, ctrl, surprise: true, seed: sd };
  }
  return { ...TRACKS[0], id: 'surprise', theme: 'meadow', name: 'Surprise Meadow', surprise: true, seed: 1 };
}

const N = 1200;
let P = [], T = [], R = [], D = [0], CURV = [];
const yawOf = (t) => Math.atan2(-t.x, -t.z);
let trackGroup = new THREE.Group();
scene.add(trackGroup);

function sampleTrack(ctrl) {
  const curve = new THREE.CatmullRomCurve3(ctrl.map(([x, z]) => new THREE.Vector3(x, 0, z)), true, 'centripetal');
  P = []; T = []; R = []; D = [0];
  for (let i = 0; i < N; i++) {
    const u = i / N;
    P.push(curve.getPointAt(u));
    const t = curve.getTangentAt(u).setY(0).normalize();
    T.push(t);
    R.push(new THREE.Vector3(-t.z, 0, t.x)); // right-hand side when driving along t
  }
  for (let i = 1; i <= N; i++) D.push(D[i - 1] + P[i % N].distanceTo(P[i - 1]));
  // curvature per sample (for AI braking and placing cones)
  CURV = P.map((_, i) => Math.acos(Math.min(1, T[i].dot(T[(i + 40) % N]))));
}

function own(mesh) { mesh.userData.own = true; trackGroup.add(mesh); return mesh; }
function pbrMat(set, rx, ry, extra = {}) { return new THREE.MeshStandardMaterial({ ...pbrCopy(set, rx, ry), ...extra }); }
let heightAt = () => 0, grass = null;
function setGrassAmount() { if (grass) grass.count = Math.floor(grass.userData.full * [0.2, 0.5, 1][post.quality]); }
function strip(a, b, y, tex, vLen) {
  const pos = [], uv = [], idx = [];
  for (let i = 0; i <= N; i++) {
    const p = P[i % N], r = R[i % N], v = D[i] / vLen;
    pos.push(p.x + r.x * a, y, p.z + r.z * a, p.x + r.x * b, y, p.z + r.z * b);
    uv.push(0, v, 1, v);
    if (i < N) { const k = i * 2; idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx); g.computeVertexNormals();
  const m = new THREE.Mesh(g, tex.isMaterial ? tex : new THREE.MeshStandardMaterial({ map: tex, roughness: 0.85 }));
  m.receiveShadow = true;
  return own(m);
}

// falling snow (Snowy Peaks only); follows the camera
const SNOW_N = 1800;
const snowGeo = new THREE.BufferGeometry();
snowGeo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(SNOW_N * 3).map((_, i) => (i % 3 === 1 ? Math.random() * 40 : (Math.random() - 0.5) * 120)), 3));
const snowFall = new THREE.Points(snowGeo, new THREE.PointsMaterial({ color: 0xffffff, size: 0.5, transparent: true, opacity: 0.95, depthWrite: false, alphaTest: 0.1,
  map: canvasTex(32, 32, (g) => { const r = g.createRadialGradient(16, 16, 0, 16, 16, 16); r.addColorStop(0, '#fff'); r.addColorStop(0.6, 'rgba(255,255,255,.9)'); r.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = r; g.fillRect(0, 0, 32, 32); }) }));
snowFall.frustumCulled = false; snowFall.visible = false;
scene.add(snowFall);
function updateSnow(dt, t) {
  if (!snowFall.visible) return;
  const a = snowGeo.attributes.position.array;
  for (let i = 0; i < SNOW_N; i++) {
    a[i * 3 + 1] -= dt * (4 + (i % 7));
    a[i * 3] += Math.sin(t + i) * dt * 0.8;
    if (a[i * 3 + 1] < 0) a[i * 3 + 1] += 40;
  }
  snowGeo.attributes.position.needsUpdate = true;
  snowFall.position.set(camera.position.x, 0, camera.position.z);
}
let waterTex = null;

// ---------- street kit (converted from the isometric assets in my-video) ----------
const concrete = groundTex.bump('concrete', 8, 8);
const streetMats = STREET_COLORS.map((h) => h === '#9fd2fb'
  ? new THREE.MeshStandardMaterial({ color: 0x6f8fa8, roughness: 0.06, metalness: 0.7 })
  : new THREE.MeshStandardMaterial({ color: h, roughness: 0.78, normalMap: concrete.normalMap, normalScale: new THREE.Vector2(0.5, 0.5) }));
const glassMat = streetMats[STREET_COLORS.indexOf('#9fd2fb')] || new THREE.MeshStandardMaterial();
const streetGeoCache = {};
function streetGeometry(id) {
  if (streetGeoCache[id]) return streetGeoCache[id];
  const { p, c } = STREET[id];
  const order = c.map((_, i) => i).sort((a, b) => c[a] - c[b]);   // group triangles by colour
  const pos = new Float32Array(order.length * 9);
  order.forEach((ti, k) => { for (let j = 0; j < 9; j++) pos[k * 9 + j] = p[ti * 9 + j]; });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  let start = 0;
  for (let k = 1; k <= order.length; k++) {
    if (k === order.length || c[order[k]] !== c[order[k - 1]]) { g.addGroup(start * 3, (k - start) * 3, c[order[k - 1]]); start = k; }
  }
  g.computeBoundingBox();
  const b = g.boundingBox;
  g.translate(-(b.min.x + b.max.x) / 2, -b.min.y, -(b.min.z + b.max.z) / 2); // centred, standing on y = 0
  g.computeVertexNormals(); g.computeBoundingBox();
  const pp = g.attributes.position, nn = g.attributes.normal, uv = new Float32Array(pp.count * 2);
  for (let i = 0; i < pp.count; i++) {
    const ax = Math.abs(nn.getX(i)), ay = Math.abs(nn.getY(i)), az = Math.abs(nn.getZ(i));
    const [a, b] = ay > ax && ay > az ? [pp.getX(i), pp.getZ(i)] : ax > az ? [pp.getZ(i), pp.getY(i)] : [pp.getX(i), pp.getY(i)];
    uv[i * 2] = a * 0.7; uv[i * 2 + 1] = b * 0.7;
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return (streetGeoCache[id] = g);
}
function streetModel(id) {
  const m = new THREE.Mesh(streetGeometry(id), streetMats);
  m.castShadow = m.receiveShadow = true;
  const g = new THREE.Group(); g.add(m); return g;
}
const BUILDINGS = [['office-tower', 4], ['apartments', 5], ['shop', 3], ['cafe', 3], ['bank', 2], ['hospital', 1.5], ['petrol-station', 1], ['warehouse', 1.5], ['factory', 1.5], ['construction-site', 1]];
const FURNITURE = [['bench', 3], ['bus-stop', 2], ['fire-hydrant', 2], ['street-bins', 2], ['post-box', 1.5], ['planter', 2.5], ['tree', 4], ['hedge', 1.5], ['speed-limit', 1], ['signpost', 1]];
const PARKED = ['car', 'taxi', 'police-car', 'ambulance', 'delivery-van', 'bus', 'fire-truck'];
function pickW(list) { let r = rnd() * list.reduce((a, [, w]) => a + w, 0); for (const [id, w] of list) if ((r -= w) < 0) return id; return list[0][0]; }
const facingRoad = (i, side) => Math.atan2(R[i].x * side, R[i].z * side);   // local -Z (the front) turned to the road
const alongRoad = (i) => Math.atan2(-T[i].z, T[i].x);                       // local +X (a vehicle's nose) along the lap
function streetFits(x, z, w, d, i, margin) {
  const t = T[i], r = R[i];
  for (const a of [-0.5, 0.5]) for (const b of [-0.5, 0.5]) {
    if (!farFromTrack(x + t.x * a * w + r.x * b * d, z + t.z * a * w + r.z * b * d, margin)) return false;
  }
  return farFromTrack(x, z, margin);
}
function addCity(placed) {
  // pavements along both kerbs (drawn under the road, over the ground)
  const paveSet = groundTex.pavement(), paveT = paveSet.tile || 6;
  const pave = () => pbrMat(paveSet, 5.1 / paveT, 1, { color: 0xf2f2f6 });
  strip(-ROAD_HALF - 6.5, -ROAD_HALF - 1.4, 0.06, pave(), paveT);
  strip(ROAD_HALF + 1.4, ROAD_HALF + 6.5, 0.06, pave(), paveT);

  for (const side of [-1, 1]) {
    // street lights every ~26 m
    for (let i = 0, next = 6; i < N; i++) {
      if (D[i] < next) continue;
      next = D[i] + 26;
      const off = ROAD_HALF + 2.8, x = P[i].x + R[i].x * side * off, z = P[i].z + R[i].z * side * off;
      if (!farFromTrack(x, z, ROAD_HALF + 2.4)) continue;
      const lamp = streetModel('street-light'); lamp.scale.setScalar(1.5);
      lamp.position.set(x, 0, z); lamp.rotation.y = facingRoad(i, side) + Math.PI / 2;
      trackGroup.add(lamp); solids.push({ x, z, r: 1.4, vr: 0, obj: new THREE.Object3D() });
    }
    // building frontage with small parks and parked cars in the gaps
    for (let i = 0, next = rnd() * 12; i < N; i++) {
      if (D[i] < next) continue;
      if (rnd() < 0.18) {                     // a gap: park bits or a parked vehicle
        const off = ROAD_HALF + 10, x = P[i].x + R[i].x * side * off, z = P[i].z + R[i].z * side * off;
        const id = rnd() < 0.5 ? PARKED[Math.floor(rnd() * PARKED.length)] : ['fountain', 'tree', 'planter'][Math.floor(rnd() * 3)];
        if (streetFits(x, z, 8, 4, i, ROAD_HALF + 5) && !placed.some((p) => (p.x - x) ** 2 + (p.z - z) ** 2 < (p.r + 4) ** 2)) {
          const m = streetModel(id); m.scale.setScalar(id === 'tree' ? 2.4 : 1.35);
          m.position.set(x, 0, z); m.rotation.y = PARKED.includes(id) ? alongRoad(i) : rnd() * 6.28;
          trackGroup.add(m); placed.push({ x, z, r: 4 }); solids.push({ x, z, r: 2.8, vr: 3.5, obj: m });
        }
        next = D[i] + 12; continue;
      }
      const id = pickW(BUILDINGS), sc = 2.4;
      const bb = streetGeometry(id).boundingBox, w = (bb.max.x - bb.min.x) * sc, d = (bb.max.z - bb.min.z) * sc;
      const off = ROAD_HALF + 7 + d / 2, x = P[i].x + R[i].x * side * off, z = P[i].z + R[i].z * side * off;
      if (!streetFits(x, z, w, d, i, ROAD_HALF + 5.5) || placed.some((p) => (p.x - x) ** 2 + (p.z - z) ** 2 < (p.r + Math.max(w, d) / 2 * 0.8) ** 2)) { next = D[i] + 3; continue; }
      const b = streetModel(id); b.scale.setScalar(sc);
      b.position.set(x, 0, z); b.rotation.y = facingRoad(i, side);
      trackGroup.add(b);
      placed.push({ x, z, r: Math.max(w, d) / 2 });
      solids.push({ x, z, r: Math.min(w, d) / 2 + 1, vr: Math.max(w, d) / 2 + 0.5, obj: b });
      next = D[i] + w + 1.5 + rnd() * 4;
    }
    // street furniture on the pavement between the lights
    for (let i = 0, next = 14; i < N; i++) {
      if (D[i] < next) continue;
      next = D[i] + 9 + rnd() * 14;
      const off = ROAD_HALF + 4.6, x = P[i].x + R[i].x * side * off, z = P[i].z + R[i].z * side * off;
      if (!farFromTrack(x, z, ROAD_HALF + 4) || placed.some((p) => (p.x - x) ** 2 + (p.z - z) ** 2 < (p.r + 1.5) ** 2)) continue;
      const id = CURV[i] > 0.5 && rnd() < 0.6 ? (rnd() < 0.5 ? 'traffic-light' : 'stop-sign') : pickW(FURNITURE);
      const m = streetModel(id); m.scale.setScalar(id === 'tree' ? 2.2 : 1.45);
      m.position.set(x, 0, z); m.rotation.y = facingRoad(i, side);
      trackGroup.add(m); placed.push({ x, z, r: 1.6 }); solids.push({ x, z, r: 1.3, vr: 0, obj: new THREE.Object3D() });
    }
  }
}

// ---------- far-away backdrop, different for every track ----------
function addBackdrop(mid, span) {
  const kind = track.backdrop;
  if (!kind || kind === 'hills' || kind === 'mountains') return;   // the terrain does these now
  const R0 = span + 120, n = kind === 'skyline' ? 70 : kind === 'islands' ? 9 : 30;
  for (let k = 0; k < n; k++) {
    const a = (k / n) * Math.PI * 2 + rnd() * 0.15, r = R0 + rnd() * (kind === 'skyline' ? 90 : 60);
    const x = mid.x + Math.cos(a) * r, z = mid.z + Math.sin(a) * r;
    if (kind === 'hills') {
      const m = own(new THREE.Mesh(new THREE.SphereGeometry(1, 24, 12), new THREE.MeshStandardMaterial({ color: new THREE.Color().setHSL(0.28 + rnd() * 0.06, 0.55, 0.38 + rnd() * 0.12), roughness: 1 })));
      m.scale.set(45 + rnd() * 50, 16 + rnd() * 26, 45 + rnd() * 50); m.position.set(x, -4, z);
    } else if (kind === 'mountains') {
      const h = 80 + rnd() * 70, w = 45 + rnd() * 35;
      const m = own(new THREE.Mesh(new THREE.ConeGeometry(1, 1, 7), new THREE.MeshStandardMaterial({ color: 0x8fa3c8, roughness: 1, flatShading: true })));
      m.scale.set(w, h, w); m.position.set(x, h / 2 - 2, z); m.rotation.y = rnd() * 6;
      const cap = own(new THREE.Mesh(new THREE.ConeGeometry(1, 1, 7), new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, flatShading: true })));
      cap.scale.set(w * 0.38 + 0.5, h * 0.38, w * 0.38 + 0.5); cap.position.set(x, h - h * 0.19 - 1.9, z); cap.rotation.y = m.rotation.y;
    } else if (kind === 'candy') {
      const cols = [0xff4fa8, 0x8f5cff, 0x2bc8ff, 0xffb21a, 0x35d68a, 0xff6b6b];
      if (k % 2) {
        const h = 60 + rnd() * 50, w = 22 + rnd() * 14;
        const tex = canvasTex(8, 64, (g) => { for (let i = 0; i < 8; i++) { g.fillStyle = i % 2 ? '#ffffff' : '#ff6fb5'; g.fillRect(0, i * 8, 8, 8); } }, true);
        tex.repeat.set(1, 3);
        const m = own(new THREE.Mesh(new THREE.ConeGeometry(1, 1, 24), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.5 })));
        m.scale.set(w, h, w); m.position.set(x, h / 2 - 1 + heightAt(x, z), z);
      } else {
        const m = own(new THREE.Mesh(new THREE.SphereGeometry(1, 28, 14, 0, Math.PI * 2, 0, Math.PI / 2), new THREE.MeshStandardMaterial({ color: cols[k % cols.length], roughness: 0.3 })));
        m.scale.set(35 + rnd() * 25, 30 + rnd() * 25, 35 + rnd() * 25); m.position.set(x, -1 + heightAt(x, z), z);
      }
    } else if (kind === 'islands') {
      const m = own(new THREE.Mesh(new THREE.SphereGeometry(1, 48, 16, 0, Math.PI * 2, 0, Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x3d6b2a, roughness: 1, ...pbrCopy(groundTex.bump('isle', 8, 8), 6, 3) })));
      m.material.map = null; m.material.roughnessMap = null;
      m.scale.set(30 + rnd() * 30, 10 + rnd() * 12, 30 + rnd() * 30); m.position.set(x, -0.5, z);
      const beach = own(new THREE.Mesh(new THREE.CircleGeometry(1, 48), new THREE.MeshStandardMaterial({ color: 0xe2c690, roughness: 1 })));
      beach.rotation.x = -Math.PI / 2; beach.scale.set(m.scale.x * 1.15, m.scale.z * 1.15, 1); beach.position.set(x, -0.2, z);
      for (let p = 0; p < 6; p++) { const palm = makeNature('palm', {}, rnd()); palm.scale.setScalar(2 + rnd()); const a2 = rnd() * 6.28, d2 = 0.3 + rnd() * 0.5; palm.position.set(x + Math.cos(a2) * m.scale.x * d2, m.scale.y * Math.sqrt(1 - d2 * d2) - 0.5, z + Math.sin(a2) * m.scale.z * d2); palm.rotation.y = rnd() * 6; trackGroup.add(palm); }
    } else if (kind === 'skyline') {
      const h = 35 + rnd() * 80, w = 12 + rnd() * 14, dd = 12 + rnd() * 14;
      const tex = canvasTex(32, 64, (g, W, H) => {
        g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
        for (let yy = 4; yy < H; yy += 8) for (let xx = 3; xx < W; xx += 7) if (Math.random() < 0.55) { g.fillStyle = Math.random() < 0.8 ? '#ffd27a' : '#9fd2fb'; g.fillRect(xx, yy, 4, 4); }
      }, true);
      tex.repeat.set(Math.round(w / 8), Math.round(h / 14));
      const col = new THREE.Color().setHSL(0.68 + rnd() * 0.2, 0.25, 0.35 + rnd() * 0.15);
      const m = own(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: col, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 0.9, roughness: 0.8 })));
      m.scale.set(w, h, dd); m.position.set(x, h / 2, z); m.rotation.y = -a;
    }
  }
}

// ---------- flags (lipis/flag-icons SVGs), dragon kites (Noto emoji SVG), grandstand ----------
function svgTexture(svg, w, h) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
  const img = new Image();
  img.onload = () => { c.getContext('2d').drawImage(img, 0, 0, w, h); tex.needsUpdate = true; URL.revokeObjectURL(img.src); };
  img.src = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  return tex;
}
const flagMats = Object.values(FLAGS).map((svg) => new THREE.MeshStandardMaterial({ map: svgTexture(svg, 160, 120), side: THREE.DoubleSide, roughness: 0.8 }));
const dragonMat = new THREE.MeshBasicMaterial({ map: svgTexture(DRAGON, 256, 256), transparent: true, alphaTest: 0.05, side: THREE.DoubleSide, fog: true });
// three cloth shapes with different phases so flags don't wave in step
const flagGeos = [0, 2.1, 4.2].map((ph) => {
  const g = new THREE.PlaneGeometry(2.6, 1.95, 14, 6); g.translate(1.3, 0, 0);
  g.userData = { ph, base: g.attributes.position.array.slice() };
  return g;
});
function waveFlags(t) {
  for (const g of flagGeos) {
    const p = g.attributes.position.array, b = g.userData.base;
    for (let i = 0; i < p.length; i += 3) {
      const x = b[i], w = x / 2.6;
      p[i + 2] = Math.sin(x * 2.3 - t * 7 + g.userData.ph) * 0.22 * w;
      p[i + 1] = b[i + 1] - w * w * 0.15 + Math.sin(x * 1.7 - t * 5 + g.userData.ph) * 0.05 * w;
    }
    g.attributes.position.needsUpdate = true; g.computeVertexNormals();
  }
}
const WIND_YAW = 0.6; // flags all stream the same way
function flagAt(x, z, k) {
  const pole = model(['flagpole']);
  pole.position.set(x, 0, z);
  const flag = new THREE.Mesh(flagGeos[k % 3], flagMats[k % flagMats.length]);
  flag.position.y = 5.05; flag.rotation.y = WIND_YAW; flag.castShadow = true;
  pole.add(flag);
  trackGroup.add(pole);
  return pole;
}
function addFlags(placed) {
  let k = Math.floor(rnd() * 16);
  // a row along the start straight (left side), then a pair outside each tight corner
  for (let i = N - 96; i < N + 97; i += 16) {
    const j = i % N, x = P[j].x - R[j].x * (ROAD_HALF + 4.5), z = P[j].z - R[j].z * (ROAD_HALF + 4.5);
    if (!farFromTrack(x, z, ROAD_HALF + 3)) continue;
    flagAt(x, z, k++); placed.push({ x, z, r: 1.5 });
  }
  for (let i = 0; i < N; i += 5) {
    if (CURV[i] < 0.6 || placed.some((p) => p.flagCorner && Math.abs(p.i - i) < 120)) continue;
    const a = T[i], b = T[(i + 40) % N], outside = (a.x * b.z - a.z * b.x) > 0 ? -1 : 1;
    for (const d of [0, 24]) {
      const j = (i + d) % N, x = P[j].x + R[j].x * outside * (ROAD_HALF + 7), z = P[j].z + R[j].z * outside * (ROAD_HALF + 7);
      if (!farFromTrack(x, z, ROAD_HALF + 5)) continue;
      flagAt(x, z, k++); placed.push({ x, z, r: 1.5, flagCorner: true, i });
    }
  }
}
const kites = [];
function addKites() {
  kites.length = 0;
  for (let k = 0; k < 3; k++) {
    const i = Math.floor(((k + 0.3) / 3) * N), side = k % 2 ? 1 : -1;
    const anchor = P[i].clone().addScaledVector(R[i], side * (ROAD_HALF + 14));
    const kite = new THREE.Mesh(new THREE.PlaneGeometry(7, 7), dragonMat);
    kite.userData.ownGeo = true; // per-track geometry, shared material
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([anchor, anchor]), new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.7 }));
    line.userData.own = true;
    trackGroup.add(kite, line);
    kites.push({ kite, line, anchor, ph: rnd() * 6, h: 24 + rnd() * 8, off: new THREE.Vector3(Math.cos(WIND_YAW) * 18, 0, -Math.sin(WIND_YAW) * 18) });
  }
}
function flyKites(t) {
  for (const k of kites) {
    const p = k.kite.position;
    p.copy(k.anchor).add(k.off);
    p.x += Math.sin(t * 0.7 + k.ph) * 4; p.z += Math.cos(t * 0.5 + k.ph) * 3;
    p.y = k.h + Math.sin(t * 1.1 + k.ph) * 2.5;
    k.kite.lookAt(camera.position.x, p.y, camera.position.z);
    k.kite.rotation.z += Math.sin(t * 2 + k.ph) * 0.25;
    const a = k.line.geometry.attributes.position.array;
    a[0] = k.anchor.x; a[1] = 0.2; a[2] = k.anchor.z; a[3] = p.x; a[4] = p.y - 2.5; a[5] = p.z;
    k.line.geometry.attributes.position.needsUpdate = true;
  }
}
// grandstand with a bouncing crowd beside the start straight
let crowd = null, cheerT = 0;
const crowdBody = new THREE.CapsuleGeometry(0.28, 0.35, 4, 8), crowdHead = new THREE.SphereGeometry(0.22, 10, 8);
const crowdBodyMat = new THREE.MeshStandardMaterial({ roughness: 0.6 }), crowdHeadMat = new THREE.MeshStandardMaterial({ roughness: 0.7 });
function addGrandstand(placed) {
  crowd = null;
  const i = 34;
  for (const side of [1, -1]) {
    // the stand reaches 7 m away from the road and 9.5 m along it
    const off = ROAD_HALF + 3.5, ok = [-9, 0, 9].every((d) => [0, 3.5, 7].every((o) => {
      const j = (i + Math.round(d / 0.72) + N) % N;
      const x = P[j].x + R[j].x * side * (off + o), z = P[j].z + R[j].z * side * (off + o);
      return farFromTrack(x, z, ROAD_HALF + 2);
    }));
    if (!ok) continue;
    const stand = model(['stand_steps', 'stand_posts', 'stand_roof']);
    placeAlong(i, side, off, stand);
    if (side < 0) stand.rotation.y += Math.PI;
    const seats = [];
    for (let row = 0; row < 5; row++) for (let y = -8.4; y <= 8.4; y += 0.95) if (rnd() < 0.85) seats.push([0.65 + 1.3 * row, 0.5 * (row + 1), -y + (rnd() - 0.5) * 0.2]);
    const bodies = new THREE.InstancedMesh(crowdBody, crowdBodyMat, seats.length);
    const heads = new THREE.InstancedMesh(crowdHead, crowdHeadMat, seats.length);
    const shirts = [0xff4f8b, 0xffc21a, 0x2bb5ff, 0x2ee59d, 0xa46bff, 0xff7a2b, 0xffffff];
    const skins = [0xf5d0b0, 0xe0ac82, 0xc68642, 0x8d5524, 0xffe0c4];
    const col = new THREE.Color();
    seats.forEach((_, k) => {
      bodies.setColorAt(k, col.setHex(shirts[Math.floor(rnd() * shirts.length)]));
      heads.setColorAt(k, col.setHex(skins[Math.floor(rnd() * skins.length)]));
    });
    stand.add(bodies, heads);
    crowd = { bodies, heads, seats, ph: seats.map(() => rnd() * 6) };
    const c = stand.position.clone().addScaledVector(R[i], side * 3.5);
    placed.push({ x: c.x, z: c.z, r: 11 });
    solids.push({ x: c.x, z: c.z, r: 6, vr: 0, obj: new THREE.Object3D() });
    return;
  }
}
const _m = new THREE.Matrix4();
function animateCrowd(t, dt) {
  if (!crowd) return;
  cheerT = Math.max(0, cheerT - dt);
  const hype = Math.min(1, cheerT);
  crowd.seats.forEach(([x, y, z], k) => {
    const ph = crowd.ph[k];
    const jump = hype * Math.max(0, Math.sin(t * 9 + ph)) * 0.45 + Math.sin(t * 2 + ph) * 0.03;
    _m.makeTranslation(x, y + 0.45 + jump, z); crowd.bodies.setMatrixAt(k, _m);
    _m.makeTranslation(x, y + 1.05 + jump, z); crowd.heads.setMatrixAt(k, _m);
  });
  crowd.bodies.instanceMatrix.needsUpdate = true; crowd.heads.instanceMatrix.needsUpdate = true;
}
function cheer(big) { cheerT = big ? 4 : 2.2; sfx.cheer(big); }

function setupTrack(n) {
  trackIdx = n; track = n === SURPRISE ? makeSurprise() : TRACKS[n];
  try { localStorage.setItem('kart.track', String(n)); } catch {}
  // clear the old circuit (Bob geometry is shared, so only free what this track made)
  scene.remove(trackGroup);
  trackGroup.traverse((o) => {
    if (o.userData.own) { o.geometry.dispose(); for (const k of ['map', 'normalMap', 'roughnessMap']) o.material[k]?.dispose(); o.material.dispose(); }
    else if (o.userData.ownGeo) o.geometry.dispose(); // shared material (kites)
  });
  trackGroup = new THREE.Group(); scene.add(trackGroup);
  stars.length = 0; pads.length = 0; cones.length = 0; floaters.length = 0; solids.length = 0; waterTex = null;
  seed = track.surprise ? (track.seed % 100000) + 3 : 7 + n * 101;
  snd?.setTheme(track.theme || track.id);
  sampleTrack(track.ctrl);

  // look
  scene.fog.color.setHex(track.fog);
  hemi.groundColor.setHex(track.hemi);
  hemi.color.setHex(track.hemiSky || 0xdff3ff);
  let [sunCol, sunI, az, el] = track.sun || [0xfff3dc, 1.9, 220, 55];
  if (track.sunEl != null) el = track.sunEl;
  if (track.sunI != null) sunI = track.sunI;
  sun.color.setHex(sunCol); sun.intensity = sunI;
  sunDir.set(Math.cos(el * Math.PI / 180) * Math.sin(az * Math.PI / 180), Math.sin(el * Math.PI / 180), Math.cos(el * Math.PI / 180) * Math.cos(az * Math.PI / 180));
  glassMat.emissive.setHex(track.glow ? 0xffc46a : 0x000000); glassMat.emissiveIntensity = track.glow ? 1.4 : 0;
  sky.set({ ...(track.skyP || {}), hdri: track.hdri, center: new THREE.Box3().setFromPoints(P).getCenter(new THREE.Vector3()) }, sunDir);
  scene.fog.color.setHex(track.fogC ?? track.fog);
  [scene.fog.near, scene.fog.far] = track.fogNF || [150, 1100];
  for (const m of cloudSet?.mats || []) m.color.setHex(track.cloudC ?? (el < 12 ? 0xffd2b8 : 0xffffff));
  grassPuffMat.color.setHex(track.puff);
  snowFall.visible = !!track.snow;

  // road + kerbs
  // photo asphalt + a painted-line layer; Candy Land keeps its glossy toy road
  const roadSet = !track.glossyRoad && roadPhoto(track.asphalt || '#46484e');
  if (roadSet) {
    strip(-ROAD_HALF, ROAD_HALF, 0.02, pbrMat(roadSet, ROAD_HALF * 2 / roadSet.tile, 1, { normalScale: new THREE.Vector2(0.8, 0.8) }), roadSet.tile);
    strip(-ROAD_HALF, ROAD_HALF, 0.02, new THREE.MeshStandardMaterial({ map: roadLinesTex(), transparent: true, depthWrite: false, roughness: 0.55,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }), 10);
  } else {
    strip(-ROAD_HALF, ROAD_HALF, 0.02, pbrMat(asphaltTex(track.asphalt || '#46484e', !!track.glossyRoad), 1, 1, { normalScale: new THREE.Vector2(0.6, 0.6) }), 10);
  }
  const curbSet = curbTex(track.curb[0], track.curb[1]);
  strip(-ROAD_HALF - 1.4, -ROAD_HALF, 0.05, pbrMat(curbSet, 1, 1), 3);
  strip(ROAD_HALF, ROAD_HALF + 1.4, 0.05, pbrMat(curbSet, 1, 1), 3);

  // ground: a big field, or a sand island in the sea
  const land = track.land || { tex: 'grass' };
  const landTex = groundTex[land.tex](land.tint);
  const box = new THREE.Box3().setFromPoints(P), mid = box.getCenter(new THREE.Vector3());
  const span = box.getSize(new THREE.Vector3()).length() / 2;
  heightAt = () => 0;
  if (track.water) {
    const r = span + 70;
    const ground = own(new THREE.Mesh(new THREE.CircleGeometry(r, 128), pbrMat(landTex, r / (landTex.tile || 4), r / (landTex.tile || 4))));
    ground.rotation.x = -Math.PI / 2; ground.position.set(mid.x, -0.03, mid.z); ground.receiveShadow = true;
    const wet = own(new THREE.Mesh(new THREE.RingGeometry(r - 6, r, 128), new THREE.MeshStandardMaterial({ color: 0x8a7350, roughness: 0.25, transparent: true, opacity: 0.55 })));
    wet.rotation.x = -Math.PI / 2; wet.position.set(mid.x, -0.02, mid.z);
    const foam = own(new THREE.Mesh(new THREE.RingGeometry(r - 0.5, r + 2.5, 128), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.6 })));
    foam.rotation.x = -Math.PI / 2; foam.position.set(mid.x, -0.05, mid.z);
    const wn = pbrCopy(groundTex.water(), 160, 160);
    waterTex = wn.normalMap;
    const sea = own(new THREE.Mesh(new THREE.PlaneGeometry(3000, 3000), new THREE.MeshStandardMaterial({ color: 0x0f5e78, roughness: 0.06, metalness: 0.0, normalMap: wn.normalMap, normalScale: new THREE.Vector2(0.35, 0.35) })));
    sea.rotation.x = -Math.PI / 2; sea.position.set(mid.x, -0.3, mid.z); sea.receiveShadow = true;
  } else if (track.city) {
    const ground = own(new THREE.Mesh(new THREE.PlaneGeometry(2400, 2400), pbrMat(landTex, 2400 / (landTex.tile || 6), 2400 / (landTex.tile || 6))));
    ground.rotation.x = -Math.PI / 2; ground.position.set(mid.x, -0.03, mid.z); ground.receiveShadow = true;
  } else {
    const terr = buildTerrain({ P, mid, look: { ...land, tex: landTex, tile: landTex.tile || (land.tex === 'grass' ? 7 : 8) } });
    own(terr.mesh); heightAt = terr.heightAt;
  }
  addBackdrop(mid, span);
  // wind-blown grass along the verges
  if (track.grass) {
    const want = track.grassN || 30000;
    const g = grassField({ count: want, colors: track.grass, place: () => {
      const i = Math.floor(Math.random() * N), side = Math.random() < 0.5 ? -1 : 1;
      const off = ROAD_HALF + 1.6 + Math.random() ** 2.2 * 45;
      const x = P[i].x + R[i].x * side * off, z = P[i].z + R[i].z * side * off;
      if (track.water && Math.hypot(x - mid.x, z - mid.z) > span + 64) return null;
      if (!farFromTrack(x, z, ROAD_HALF + 1.6)) return null;
      return { x, y: heightAt(x, z), z };
    } });
    own(g); grass = g; grass.userData.full = g.count; setGrassAmount();
  } else grass = null;

  // checkered start line + arch
  const startLine = own(new THREE.Mesh(new THREE.PlaneGeometry(ROAD_HALF * 2, 2.4), new THREE.MeshStandardMaterial({
    map: canvasTex(224, 32, (g) => { for (let i = 0; i < 14; i++) for (let j = 0; j < 2; j++) { g.fillStyle = (i + j) % 2 ? '#222' : '#fff'; g.fillRect(i * 16, j * 16, 16, 16); } }), roughness: 0.7 })));
  startLine.rotation.set(-Math.PI / 2, yawOf(T[0]), 0, 'YXZ');
  startLine.position.copy(P[0]).setY(0.04); startLine.receiveShadow = true;
  const arch = model(['arch_posts', 'arch_white', 'arch_black']);
  arch.scale.set(1.12, 1.55, 1.12); // tall enough for the chase camera to pass under
  placeAlong(0, 0, 0, arch);

  const placed = [];
  if (track.city) addCity(placed);
  addGrandstand(placed);
  addFlags(placed);

  // scenery from Bob models
  const kinds = track.scenery, tot = kinds.reduce((a, k) => a + k.w, 0);
  const limit = track.water ? span + 62 : Infinity;
  let tries = 0;
  const plants = [];
  while (kinds.length && placed.length < 230 && tries++ < 6000) {
    let pick = rnd() * tot, kind = kinds[0];
    for (const k of kinds) { if ((pick -= k.w) < 0) { kind = k; break; } }
    const i = Math.floor(rnd() * N), side = rnd() < 0.5 ? -1 : 1;
    const off = ROAD_HALF + 5 + kind.r + rnd() ** 1.6 * 55;
    const x = P[i].x + R[i].x * side * off, z = P[i].z + R[i].z * side * off;
    if (Math.hypot(x - mid.x, z - mid.z) > limit) continue;
    if (!farFromTrack(x, z, ROAD_HALF + 3 + kind.r)) continue;
    if (placed.some((p) => (p.x - x) ** 2 + (p.z - z) ** 2 < (p.r + kind.r + 1) ** 2)) continue;
    if (kind.real) {
      const solid = { x, z, r: 1.4, vr: 5, obj: null };   // obj: the tree's handle, set once the forest is built
      plants.push({ preset: kind.real, leafTint: kind.leafTint, height: kind.h[0] + rnd() * (kind.h[1] - kind.h[0]), x, y: heightAt(x, z) - 0.2, z, rot: rnd() * Math.PI * 2, solid });
      placed.push({ x, z, r: kind.r });
      solids.push(solid);
      continue;
    }
    const m = kind.gen ? makeNature(kind.gen, kind.style, rnd()) : model(kind.parts);
    for (const [ci, list] of Object.entries(kind.gen ? {} : kind.colors || {})) {
      const part = m.children[+ci]; part.material = part.material.clone();
      part.material.color.setHex(list[Math.floor(rnd() * list.length)]);
    }
    const s = kind.s[0] + rnd() * (kind.s[1] - kind.s[0]);
    m.scale.setScalar(s);
    m.position.set(x, heightAt(x, z) - (kind.gen === 'rock' ? 0.15 * s : 0), z);
    m.rotation.y = kind.house ? yawOf(T[i]) + (side > 0 ? -Math.PI / 2 : Math.PI / 2) : rnd() * Math.PI * 2;
    trackGroup.add(m);
    placed.push({ x, z, r: kind.r * s });
    solids.push({ x, z, r: kind.r * s * 0.55 + 1.2, vr: kind.r * s * 1.15 + 1, obj: m });
    if (kind.sway) floaters.push({ obj: m, type: 'sway', ph: rnd() * 6, base: m.rotation.z });
  }

  const forest = plantTrees(plants);
  for (const m of forest.meshes) trackGroup.add(m);
  plants.forEach((p, n) => { p.solid.obj = forest.handles[n]; });

  // balloons floating near the track
  if (track.balloons) {
    const balloonColors = [0xff4f8b, 0xffc21a, 0x2bb5ff, 0x2ee59d, 0xa46bff];
    for (let k = 0; k < 14; k++) {
      const i = Math.floor((k / 14) * N + rnd() * 30) % N, side = k % 2 ? 1 : -1;
      const b = model(['balloon']);
      b.children[0].material = b.children[0].material.clone();
      b.children[0].material.color.setHex(balloonColors[k % balloonColors.length]);
      b.scale.setScalar(2.2);
      placeAlong(i, side, ROAD_HALF + 9 + rnd() * 8, b, 7 + rnd() * 6);
      floaters.push({ obj: b, type: 'bob', ph: rnd() * 6, y: b.position.y });
    }
  }

  // stars (rows of 3) along the road
  for (let i = 60; i < N - 30; i += 70) {
    const lane = [-4, 0, 4][Math.floor(rnd() * 3)];
    for (let j = 0; j < 3; j++) {
      const k = (i + j * 8) % N;
      const s = model(['star']);
      s.scale.setScalar(1.1);
      placeAlong(k, 1, lane, s, 1.6);
      stars.push({ obj: s, i: k, taken: 0 });
    }
  }
  // boost pads on the straightest stretches, spread around the lap
  const cand = [];
  for (let i = 120; i < N - 120; i += 10) cand.push(i);
  cand.sort((a, b) => CURV[a] - CURV[b]);
  const padAt = [];
  for (const i of cand) { if (padAt.length < 4 && padAt.every((j) => Math.abs(j - i) > N / 6)) padAt.push(i); }
  for (const i of padAt) {
    const p = model(['boost_pad', 'boost_arrows'], { cast: false });
    p.scale.set(1.4, 1, 1.4);
    placeAlong(i, 1, (rnd() - 0.5) * 6, p, 0.03);
    pads.push({ obj: p, i });
  }
  // cones on the outside of the tightest corners
  const corners = [];
  for (let i = 0; i < N; i += 5) if (CURV[i] > 0.55 && !corners.some((c) => Math.abs(c - i) < 80)) corners.push(i);
  for (const ci of corners) {
    const a = T[ci], b = T[(ci + 40) % N];
    const outside = (a.x * b.z - a.z * b.x) > 0 ? -1 : 1;
    for (let j = 0; j < 6; j++) {
      const k = (ci + j * 9) % N;
      const c = model(['cone_body', 'cone_band']);
      c.scale.setScalar(1.6);
      placeAlong(k, outside, ROAD_HALF + 2.6, c);
      cones.push({ obj: c, home: c.position.clone(), v: new THREE.Vector3(), spin: new THREE.Vector3(), hit: 0 });
    }
  }
  drawMinimapBase();
  precompile();   // build every shader now, not mid-race
}

// ---------- helpers for nearest-sample lookup ----------
function nearest(pos, hint) {
  let best = hint, bd = Infinity;
  for (let k = -40; k <= 40; k++) {
    const i = (hint + k + N) % N, p = P[i];
    const d = (p.x - pos.x) ** 2 + (p.z - pos.z) ** 2;
    if (d < bd) { bd = d; best = i; }
  }
  return best;
}
function nearestGlobal(pos) {
  let best = 0, bd = Infinity;
  for (let i = 0; i < N; i += 3) { const d = (P[i].x - pos.x) ** 2 + (P[i].z - pos.z) ** 2; if (d < bd) { bd = d; best = i; } }
  return nearest(pos, best);
}
const lateral = (pos, i) => (pos.x - P[i].x) * R[i].x + (pos.z - P[i].z) * R[i].z;

// ---------- load Bob kit ----------
const kit = {};
const bin = Uint8Array.from(atob(KIT_B64), (c) => c.charCodeAt(0)).buffer;
new GLTFLoader().parse(bin, '', (gltf) => {
  gltf.scene.traverse((o) => { if (o.isMesh) kit[o.name] = o; });
  // toy-like gold: less mirror, a little glow so stars read from far away
  Object.assign(kit.star.material, { metalness: 0.35, roughness: 0.25 });
  kit.star.material.emissive.setHex(0x8a5a00);
  // start gantry: painted steel instead of toy pink
  if (kit.arch_posts) kit.arch_posts.material = new THREE.MeshStandardMaterial({ color: 0x9ba1a8, metalness: 0.75, roughness: 0.35 });
  Promise.all([
    loadPhotoTex().catch((e) => console.warn('photo textures:', e)),
    loadRealCars().then((ok) => { realCars = ok; }, (e) => console.warn('real car models unavailable, using built-in cars:', e)),
  ]).then(build);
}, (e) => { $('loading').textContent = 'Oops, the cars did not load.'; console.error(e); });

function part(name, opts = {}) {
  const src = kit[name];
  if (!src) { console.warn('missing part', name); return new THREE.Group(); }
  const m = new THREE.Mesh(src.geometry, opts.material || src.material);
  m.castShadow = opts.cast !== false; m.receiveShadow = true;
  return m;
}
function model(names, opts) { const g = new THREE.Group(); names.forEach((n) => g.add(part(n, opts))); return g; }

// ---------- world contents ----------
const cars = [], stars = [], pads = [], cones = [], floaters = [], clouds = [], solids = [];
let cloudSet = null;

function placeAlong(i, side, off, obj, y = 0) {
  obj.position.copy(P[i]).addScaledVector(R[i], side * off).setY(y);
  obj.rotation.y = yawOf(T[i]);
  trackGroup.add(obj); return obj;
}
function farFromTrack(x, z, margin) {
  for (let i = 0; i < N; i += 4) if ((P[i].x - x) ** 2 + (P[i].z - z) ** 2 < margin * margin) return false;
  return true;
}

function build() {
  // soft clouds drift over every circuit
  cloudSet = makeClouds(scene, 18);
  clouds.push(...cloudSet.list);
  // glossier sweets and toys
  for (const n of ['lolli_candy', 'lolli_swirl', 'cane_white', 'cane_red', 'donut_icing', 'balloon', 'beachball', 'beachball_band', 'mush_cap']) {
    const src = kit[n]; if (!src) continue;
    src.material = new THREE.MeshPhysicalMaterial({ color: src.material.color, roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.06 });
  }
  RACERS.forEach((r, n) => cars.push(makeCar(r, n)));
  buildPicker();
  buildTrackPicker();
  setupTrack(trackIdx);
  $('loading').hidden = true;
  resetRace();
  requestAnimationFrame(loop);
}

// ---------- cars ----------
let realCars = [];            // names of the real car models that loaded
const ACCENTS = [0xffd21a, 0xff3b3b, 0xffd21a, 0x2b6bff];
function makeCar(racer, n) {
  const root = new THREE.Group();          // position + heading
  const model = realCars.includes(racer.model) ? racer.model : realCars[0];
  const car = model ? buildRealCar({ model, color: racer.color, accent: racer.accent ?? ACCENTS[n % ACCENTS.length] })
    : buildCar({ color: racer.color, accent: ACCENTS[n % ACCENTS.length], name: racer.name, number: n + 1, darkRims: n % 2 === 1 });
  const body = car.body;                   // roll / pitch / bounce
  root.add(body);
  for (const w of car.wheels) root.add(w.steer);
  scene.add(root);
  return {
    racer, n, root, body, wheels: car.wheels, flame: car.flame, tail: car.tail,
    speed: 0, yaw: 0, steer: 0, idx: 0, lap: 0, half: false, prog: 0, finished: 0, finishTime: 0,
    boost: 0, bump: 0, blink: 2 + Math.random() * 3, lane: 0, laneT: Math.random() * 10, skill: 0.92 + n * 0.025, offroad: 0, roll: 0, pitch: 0,
  };
}

// ---------- particles ----------
const puffGeo = new THREE.IcosahedronGeometry(0.45, 0);
const confGeo = new THREE.PlaneGeometry(0.35, 0.2);
const puffMat = new THREE.MeshLambertMaterial({ color: 0xffffff, transparent: true, opacity: 0.85 });
const grassPuffMat = new THREE.MeshLambertMaterial({ color: 0x9be07a, transparent: true, opacity: 0.9 });
const sparkMat = new THREE.MeshBasicMaterial({ color: 0xffe14a });
const confMats = [0xff4f8b, 0xffc21a, 0x2bb5ff, 0x2ee59d, 0xa46bff, 0xffffff].map((c) => new THREE.MeshBasicMaterial({ color: c, side: THREE.DoubleSide }));
const particles = [];
function emit(pos, kind, n = 1, spread = 1) {
  for (let k = 0; k < n; k++) {
    let p = particles.find((q) => q.life <= 0);
    if (!p) { if (particles.length > 500) return; p = { mesh: new THREE.Mesh(puffGeo, puffMat), v: new THREE.Vector3(), w: new THREE.Vector3() }; scene.add(p.mesh); particles.push(p); }
    const m = p.mesh; m.visible = true;
    m.position.copy(pos).add(new THREE.Vector3((Math.random() - 0.5) * spread, Math.random() * 0.4, (Math.random() - 0.5) * spread));
    p.kind = kind;
    if (kind === 'confetti') {
      m.geometry = confGeo; m.material = confMats[Math.floor(Math.random() * confMats.length)];
      p.v.set((Math.random() - 0.5) * 14, 8 + Math.random() * 10, (Math.random() - 0.5) * 14); p.life = p.max = 3 + Math.random() * 2;
      p.w.set(Math.random() * 8, Math.random() * 8, Math.random() * 8);
    } else if (kind === 'spark') {
      m.geometry = puffGeo; m.material = sparkMat;
      p.v.set((Math.random() - 0.5) * 10, 4 + Math.random() * 6, (Math.random() - 0.5) * 10); p.life = p.max = 0.6 + Math.random() * 0.3;
      p.w.set(5, 5, 0);
    } else {
      m.geometry = puffGeo; m.material = kind === 'grass' ? grassPuffMat : puffMat;
      p.v.set((Math.random() - 0.5) * 2, 1.5 + Math.random() * 1.5, (Math.random() - 0.5) * 2); p.life = p.max = 0.5 + Math.random() * 0.4;
      p.w.set(1, 2, 0);
    }
    m.scale.setScalar(kind === 'confetti' ? 1 : 0.6 + Math.random() * 0.5);
  }
}
function updateParticles(dt) {
  for (const p of particles) {
    if (p.life <= 0) continue;
    p.life -= dt;
    const m = p.mesh;
    if (p.life <= 0) { m.visible = false; continue; }
    const k = p.life / p.max;
    if (p.kind === 'confetti') { p.v.y -= 9 * dt; p.v.multiplyScalar(1 - 1.2 * dt); if (m.position.y < 0.1) { p.v.set(0, 0, 0); } }
    else if (p.kind === 'spark') { p.v.y -= 14 * dt; m.scale.setScalar(0.5 * k); }
    else { m.scale.setScalar(0.3 + (1 - k) * 0.7); }
    m.position.addScaledVector(p.v, dt);
    m.rotation.x += p.w.x * dt; m.rotation.y += p.w.y * dt; m.rotation.z += p.w.z * dt;
    if (p.kind === 'puff' || p.kind === 'grass') m.scale.multiplyScalar(Math.min(1, k * 3));
  }
}

// ---------- sound (Web Audio, all synthesised — see audio.js) ----------
const MUSIC_LEVEL = 0.16;
let snd = null, muted = false, musicOn = true;
try { muted = localStorage.getItem('kart.muted') === '1'; musicOn = localStorage.getItem('kart.music') !== '0'; } catch {}
$('mute').textContent = muted ? '🔇' : '🔊';
$('music').classList.toggle('off', !musicOn);
function audio() {
  if (!snd) {
    snd = createAudio();
    if (snd) { snd.setMuted(muted); snd.setMusicLevel(musicOn ? MUSIC_LEVEL : 0); snd.setTheme(track.theme || track.id); }
  }
  snd?.resume();
  return snd;
}
// sfx.name() plays a sound once audio has started; silently does nothing before that
const sfx = new Proxy({}, { get: (_, k) => (...args) => snd?.sfx[k]?.(...args) });
// browsers only allow sound after a tap or key press
addEventListener('pointerdown', () => audio(), { once: true });
addEventListener('keydown', () => audio(), { once: true });
$('mute').onclick = () => {
  muted = !muted; $('mute').textContent = muted ? '🔇' : '🔊';
  try { localStorage.setItem('kart.muted', muted ? '1' : '0'); } catch {}
  audio()?.setMuted(muted);
};
$('music').onclick = () => {
  musicOn = !musicOn; $('music').classList.toggle('off', !musicOn);
  try { localStorage.setItem('kart.music', musicOn ? '1' : '0'); } catch {}
  audio()?.setMusicLevel(musicOn ? MUSIC_LEVEL : 0);
};

// ---------- input ----------
const keys = { up: false, down: false, left: false, right: false };
const KEYMAP = { ArrowUp: 'up', KeyW: 'up', ArrowDown: 'down', KeyS: 'down', ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right' };
addEventListener('keydown', (e) => {
  if (KEYMAP[e.code]) { keys[KEYMAP[e.code]] = true; e.preventDefault(); }
  if (e.code === 'Space' && state === 'race' && !paused) { sfx.honk(); e.preventDefault(); }
  if ((e.code === 'Escape' || e.code === 'KeyP') && !e.repeat) { setPaused(!paused); e.preventDefault(); }
  if (e.code === 'KeyC' && !e.repeat) nextCamera();
});
addEventListener('keyup', (e) => { if (KEYMAP[e.code]) keys[KEYMAP[e.code]] = false; });
addEventListener('blur', () => { Object.keys(keys).forEach((k) => (keys[k] = false)); setPaused(true); });
document.addEventListener('visibilitychange', () => { if (document.hidden) setPaused(true); });

// ---------- pause ----------
let paused = false;
function setPaused(p) {
  if (p && state !== 'race' && state !== 'count') return;   // only a running race can pause
  if (p === paused) return;
  paused = p;
  Object.keys(keys).forEach((k) => (keys[k] = false));
  $('paused').hidden = !p;
  $('pauseBtn').textContent = p ? '▶' : '⏸';
  document.body.classList.toggle('is-paused', p);
  snd?.pause(p);
}
$('pauseBtn').onclick = () => setPaused(!paused);
$('resume').onclick = () => setPaused(false);
$('restart').onclick = () => { setPaused(false); resetRace(); startCountdown(); };
$('quit').onclick = () => {
  setPaused(false);
  $('hud').hidden = true; $('touch').hidden = true; $('title').hidden = false;
  state = 'title'; resetRace(); markTrack();
};

// ---------- camera views ----------
const CAMS = ['Chase', 'Far', 'Driver'];
let camMode = 0;
try { camMode = Math.min(2, +localStorage.getItem('kart.cam') || 0); } catch {}
function nextCamera() {
  camMode = (camMode + 1) % CAMS.length; camInit = false;
  try { localStorage.setItem('kart.cam', String(camMode)); } catch {}
  if (state === 'race' || state === 'count') toast(`${CAMS[camMode]} view`, '#fff');
}
$('camBtn').onclick = () => nextCamera();
const isTouch = matchMedia('(pointer: coarse)').matches;
if (isTouch) document.body.classList.add('touch');
document.querySelectorAll('#touch button').forEach((b) => {
  const k = b.dataset.k;
  const on = (e) => { e.preventDefault(); keys[k] = true; b.classList.add('held'); b.setPointerCapture?.(e.pointerId); };
  const off = () => { keys[k] = false; b.classList.remove('held'); };
  b.addEventListener('pointerdown', on); b.addEventListener('pointerup', off); b.addEventListener('pointercancel', off); b.addEventListener('lostpointercapture', off);
});

// ---------- title / picker ----------
function buildPicker() {
  const wrap = $('picker'); wrap.innerHTML = '';
  RACERS.forEach((r, n) => {
    const b = document.createElement('button');
    b.className = 'pick' + (n === chosen ? ' on' : '');
    b.innerHTML = `<i style="background:${r.css}"></i>${r.name}`;
    b.onclick = () => {
      chosen = n; try { localStorage.setItem('kart.car', String(n)); } catch {}
      wrap.querySelectorAll('.pick').forEach((x, j) => x.classList.toggle('on', j === n));
      audio(); sfx.beep();
      resetRace();
    };
    wrap.appendChild(b);
  });
}
$('start').onclick = () => { audio(); startCountdown(); };
$('again').onclick = () => { $('results').hidden = true; resetRace(); startCountdown(); };
$('next').onclick = () => { $('results').hidden = true; setupTrack((trackIdx + 1) % (TRACKS.length + 1)); markTrack(); resetRace(); startCountdown(); };
$('menu').onclick = () => {
  $('results').hidden = true; $('hud').hidden = true; $('touch').hidden = true; $('title').hidden = false;
  state = 'title'; resetRace(); markTrack();
};
window.claude?.hot?.snapshot?.(() => ({ chosen, trackIdx }));

function bestText(t) {
  if (!t) return 'New map every race!';
  let b = null; try { b = +localStorage.getItem(`kart.best.${t.id}`) || null; } catch {}
  return b ? `Best ${b.toFixed(1)}s` : 'New!';
}
function buildTrackPicker() {
  const wrap = $('tracks'); wrap.innerHTML = '';
  [...TRACKS, null].forEach((t, n) => {
    const b = document.createElement('button');
    b.className = 'tpick' + (n === trackIdx ? ' on' : '');
    const cv = document.createElement('canvas'); cv.width = 120; cv.height = 80;
    const g = cv.getContext('2d');
    if (!t) {
      const gr = g.createLinearGradient(0, 0, 120, 80);
      ['#ff4f8b', '#ffc21a', '#2ee59d', '#2bb5ff', '#a46bff'].forEach((c, i) => gr.addColorStop(i / 4, c));
      g.fillStyle = gr; g.fillRect(0, 0, 120, 80);
      g.fillStyle = '#fff'; g.font = 'bold 54px Fredoka, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText('?', 60, 44);
      b.append(cv);
      const label = document.createElement('span'); label.innerHTML = `Surprise!<small>${bestText(null)}</small>`;
      b.append(label);
      b.onclick = () => { audio(); sfx.beep(); setupTrack(SURPRISE); markTrack(); resetRace(); toast(track.name, '#fff'); };
      wrap.appendChild(b);
      return;
    }
    g.fillStyle = t.ground[0]; g.fillRect(0, 0, 120, 80);
    const curve = new THREE.CatmullRomCurve3(t.ctrl.map(([x, z]) => new THREE.Vector3(x, 0, z)), true, 'centripetal');
    const pts = curve.getSpacedPoints(160);
    const xs = pts.map((p) => p.x), zs = pts.map((p) => p.z);
    const mx = Math.min(...xs), Mx = Math.max(...xs), mz = Math.min(...zs), Mz = Math.max(...zs);
    const sc = Math.min(100 / (Mx - mx), 62 / (Mz - mz));
    const ox = (120 - (Mx - mx) * sc) / 2, oz = (80 - (Mz - mz) * sc) / 2;
    g.lineJoin = g.lineCap = 'round';
    for (const [w, col] of [[9, '#fff'], [5, t.road]]) {
      g.strokeStyle = col; g.lineWidth = w; g.beginPath();
      pts.forEach((p, i) => { const x = ox + (p.x - mx) * sc, y = oz + (p.z - mz) * sc; i ? g.lineTo(x, y) : g.moveTo(x, y); });
      g.stroke();
    }
    b.append(cv);
    const label = document.createElement('span'); label.innerHTML = `${t.name}<small>${bestText(t)}</small>`;
    b.append(label);
    b.onclick = () => {
      if (n === trackIdx) return;
      audio(); sfx.beep();
      setupTrack(n); markTrack(); resetRace();
    };
    wrap.appendChild(b);
  });
}
function markTrack() {
  document.querySelectorAll('.tpick').forEach((x, j) => {
    x.classList.toggle('on', j === trackIdx);
    x.querySelector('small').textContent = bestText(TRACKS[j]);
  });
}

// ---------- race state ----------
let state = 'title', raceTime = 0, countT = 0, player = null, starCount = 0, finishOrder = [], resultsT = 0, lastPlace = 0;

function resetRace() {
  state = state === 'title' ? 'title' : 'title';
  player = cars[chosen];
  // grid: player starts last so kids get to overtake
  const order = cars.filter((c) => c !== player).concat(player);
  order.forEach((c, k) => {
    const i = (N - 22 - k * 12) % N;
    const side = k % 2 ? 1 : -1;
    c.root.position.copy(P[i]).addScaledVector(R[i], side * 3);
    c.root.visible = true;
    c.yaw = yawOf(T[i]); c.idx = i; c.lap = 0; c.half = false; c.speed = 0; c.boost = 0; c.finished = 0; c.steer = 0; c.offroad = 0;
    c.prog = -(N - i);
  });
  stars.forEach((s) => { s.taken = 0; s.obj.visible = true; s.obj.scale.setScalar(1.1); });
  cones.forEach((c) => { c.obj.position.copy(c.home); c.obj.rotation.set(0, c.obj.rotation.y, 0); c.hit = 0; c.v.set(0, 0, 0); });
  starCount = 0; raceTime = 0; finishOrder = []; lastPlace = 0;
  updateHud();
}
function startCountdown() {
  $('title').hidden = true; $('hud').hidden = false; $('touch').hidden = !isTouch;
  state = 'count'; countT = 3.999; lastCount = 4;
}
let lastCount = 4;
function showCount(text) {
  const el = $('countdown'); el.textContent = text; el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop');
}
function toast(text, color) {
  const el = $('toast'); el.textContent = text; el.style.color = color || '#fff';
  el.classList.remove('show'); void el.offsetWidth; el.classList.add('show');
}
const ordinal = (n) => ['1st', '2nd', '3rd', '4th'][n - 1];

// ---------- update ----------
const tmpV = new THREE.Vector3();
function driveCar(c, dt) {
  let throttle = 0, steer = 0;
  const racing = state === 'race' || (state === 'done' && c !== player) || (state === 'done' && c.finished);
  if (c === player && state === 'race' && !c.finished) {
    throttle = keys.up ? 1 : keys.down ? -0.7 : 0;
    steer = (keys.left ? 1 : 0) - (keys.right ? 1 : 0);
  } else if (racing) {
    // AI (also drives the player's car after it finishes)
    c.laneT += dt * 0.35;
    const target = Math.sin(c.laneT + c.n * 2) * 3.5;
    const look = (c.idx + 22) % N;
    tmpV.copy(P[look]).addScaledVector(R[look], target);
    let diff = Math.atan2(-(tmpV.x - c.root.position.x), -(tmpV.z - c.root.position.z)) - c.yaw;
    diff = Math.atan2(Math.sin(diff), Math.cos(diff));
    steer = THREE.MathUtils.clamp(diff * 2.6, -1, 1);
    // rubber band so races stay close and friendly
    const gap = (c.prog - player.prog) / N;
    let want = MAX_SPEED * c.skill * (1 - CURV[c.idx] * 0.45);
    if (c !== player && !player.finished) want *= gap > 0 ? THREE.MathUtils.clamp(1 - gap * 1.4, 0.72, 1) : THREE.MathUtils.clamp(1 - gap * 0.5, 1, 1.12);
    if (c.finished) want = 14;
    throttle = c.speed < want ? 1 : -0.25;
  }
  // physics
  const top = (c.boost > 0 ? BOOST_SPEED : MAX_SPEED) * (c.offroad ? 0.55 : 1);
  if (throttle > 0) c.speed += (c.boost > 0 ? 40 : 18) * throttle * dt;
  else if (throttle < 0) c.speed += (c.speed > 0 ? 40 : 10) * throttle * dt;
  else c.speed -= Math.sign(c.speed) * Math.min(Math.abs(c.speed), 8 * dt);
  if (c.speed > top) c.speed = Math.max(top, c.speed - 30 * dt);
  c.speed = Math.max(-10, c.speed);
  c.steer += (steer - c.steer) * Math.min(1, dt * 8);
  const grip = Math.min(1, Math.abs(c.speed) / 8) * Math.sign(c.speed || 1);
  c.yaw += c.steer * 1.9 * (track.grip || 1) * grip * dt * (1 - Math.min(0.35, Math.abs(c.speed) / 160));
  c.root.position.x += -Math.sin(c.yaw) * c.speed * dt;
  c.root.position.z += -Math.cos(c.yaw) * c.speed * dt;
  c.boost = Math.max(0, c.boost - dt);

  // track position, off-road, soft fence
  const prevIdx = c.idx;
  c.idx = nearest(c.root.position, c.idx);
  const lat = lateral(c.root.position, c.idx);
  c.offroad = Math.abs(lat) > ROAD_HALF + 1.4;
  const fence = ROAD_HALF + 16;
  if (Math.abs(lat) > fence) { c.root.position.addScaledVector(R[c.idx], (Math.sign(lat) * fence - lat)); c.speed *= 0.9; }
  // bounce off scenery (it all sits off the road)
  if (c.offroad) for (const o of solids) {
    const dx = c.root.position.x - o.x, dz = c.root.position.z - o.z, d2 = dx * dx + dz * dz;
    if (d2 < o.r * o.r) {
      const d = Math.sqrt(d2) || 1;
      c.root.position.x = o.x + (dx / d) * o.r; c.root.position.z = o.z + (dz / d) * o.r;
      if (Math.abs(c.speed) > 5 && c.bump < 0.4) { c.bump = 1; if (c === player) sfx.bonk(); }
      c.speed *= 0.6;
    }
  }
  // lap logic
  if (c.idx < 200 && prevIdx > N - 200) { if (c.half) { c.lap++; c.half = false; onLap(c); } }
  if (c.idx > N * 0.45 && c.idx < N * 0.55) c.half = true;
  c.prog = c.lap * N + c.idx + (c.idx > N - 200 && !c.half && c.lap === 0 ? -N : 0);

  // animation: wheels, roll, pitch, bounce, eyes
  const accel = (c.speed - (c.prevSpeed ?? 0)) / Math.max(dt, 1e-3); c.prevSpeed = c.speed;
  c.roll += ((-c.steer * Math.min(1, Math.abs(c.speed) / MAX_SPEED)) * 0.12 - c.roll) * Math.min(1, dt * 6);
  c.pitch += (THREE.MathUtils.clamp(-accel * 0.004, -0.06, 0.06) - c.pitch) * Math.min(1, dt * 5);
  c.bump = Math.max(0, c.bump - dt * 3);
  const t = performance.now() / 1000;
  const wobble = (c.offroad ? Math.sin(t * 40) * 0.06 * Math.min(1, Math.abs(c.speed) / 10) : 0) + Math.sin(c.bump * 12) * c.bump * 0.25;
  const idle = Math.abs(c.speed) < 1 ? Math.abs(Math.sin(t * 9 + c.n)) * 0.03 : 0;
  c.body.rotation.set(c.pitch, 0, c.roll);
  c.body.position.y = wobble + idle;
  c.body.scale.set(1 + c.bump * 0.04, 1 - c.bump * 0.04, 1);
  c.root.position.y = 0;
  c.root.rotation.y = c.yaw;
  for (const w of c.wheels) {
    w.spin.rotation.x -= (c.speed / 0.4) * dt;
    if (w.front) w.steer.rotation.y = c.steer * 0.45;
  }
  c.tail.emissiveIntensity = (c === player && keys.down) || accel < -25 ? 14 : 6;   // brake lights
  c.flame.visible = c.boost > 0;
  if (c.boost > 0) c.flame.scale.set(1, 1, 0.8 + Math.random() * 0.6);

  // dust / grass puffs from rear wheels
  if (Math.abs(c.speed) > 12 && (Math.abs(c.steer) > 0.6 || c.offroad) && Math.random() < 0.35) {
    tmpV.set(c.root.position.x + Math.sin(c.yaw) * 1.6, 0.3, c.root.position.z + Math.cos(c.yaw) * 1.6);
    emit(tmpV, c.offroad ? 'grass' : 'puff', 1, 1.8);
  }
}

function onLap(c) {
  if (c.lap >= LAPS && !c.finished) {
    c.finished = finishOrder.length + 1; c.finishTime = raceTime; finishOrder.push(c);
    if (c === player) {
      state = 'done'; resultsT = 2.2; sfx.win(); cheer(true);
      toast(c.finished === 1 ? 'You Win!' : 'Finished!', '#ffe14a');
      for (let k = 0; k < 120; k++) emit(c.root.position, 'confetti', 1, 6);
    }
    return;
  }
  if (c === player) { sfx.lap(); cheer(false); toast(c.lap === LAPS - 1 ? 'Final Lap!' : `Lap ${c.lap + 1}!`, '#fff'); }
}

function collide() {
  for (let a = 0; a < cars.length; a++) for (let b = a + 1; b < cars.length; b++) {
    const A = cars[a], B = cars[b];
    const dx = B.root.position.x - A.root.position.x, dz = B.root.position.z - A.root.position.z;
    const d = Math.hypot(dx, dz);
    if (d < 3.1 && d > 0.001) {
      const push = (3.1 - d) / 2, nx = dx / d, nz = dz / d;
      A.root.position.x -= nx * push; A.root.position.z -= nz * push;
      B.root.position.x += nx * push; B.root.position.z += nz * push;
      if (A.bump < 0.4 && B.bump < 0.4) {
        A.bump = B.bump = 1;
        const avg = (A.speed + B.speed) / 2; A.speed = avg * 0.9; B.speed = avg * 0.9;
        if (A === player || B === player) sfx.bonk();
      }
    }
  }
}

function pickups(dt, t) {
  for (const s of stars) {
    if (s.taken > 0) {
      s.taken -= dt;
      if (s.taken <= 0) { s.obj.visible = true; s.obj.scale.setScalar(0.01); }
      continue;
    }
    s.obj.rotation.y += dt * 3;
    s.obj.position.y = 1.6 + Math.sin(t * 3 + s.i) * 0.25;
    if (s.obj.scale.x < 1.1) s.obj.scale.setScalar(Math.min(1.1, s.obj.scale.x + dt * 2));
    for (const c of cars) {
      if ((c.root.position.x - s.obj.position.x) ** 2 + (c.root.position.z - s.obj.position.z) ** 2 < 5) {
        s.taken = 8; s.obj.visible = false;
        emit(s.obj.position, 'spark', 14, 0.5);
        if (c === player) { starCount++; sfx.star(); bumpEl('stars'); updateHud(); }
        else c.speed = Math.min(c.speed + 3, MAX_SPEED);
        break;
      }
    }
  }
  for (const p of pads) {
    p.obj.children[1].position.y = Math.abs(Math.sin(t * 6)) * 0.12;
    for (const c of cars) {
      const lat = lateral(p.obj.position, c.idx);
      if (Math.abs(c.idx - p.i) < 6 && Math.abs(lateral(c.root.position, c.idx) - lat) < 2.6 && c.boost < 0.9) {
        c.boost = 1.6; c.speed = Math.max(c.speed, MAX_SPEED + 6);
        if (c === player) { sfx.boost(); toast('Zoom!', '#7ff0ff'); }
      }
    }
  }
  for (const k of cones) {
    if (k.hit) {
      k.hit -= dt;
      k.v.y -= 25 * dt;
      k.obj.position.addScaledVector(k.v, dt);
      if (k.obj.position.y < 0) { k.obj.position.y = 0; k.v.multiplyScalar(0.5); k.v.y = Math.abs(k.v.y) * 0.4; }
      k.obj.rotation.x += k.spin.x * dt; k.obj.rotation.z += k.spin.z * dt;
      if (k.hit <= 0) { k.obj.position.copy(k.home); k.obj.rotation.x = k.obj.rotation.z = 0; k.hit = 0; }
      continue;
    }
    for (const c of cars) {
      const dx = k.obj.position.x - c.root.position.x, dz = k.obj.position.z - c.root.position.z;
      if (dx * dx + dz * dz < 4.5 && Math.abs(c.speed) > 3) {
        const f = Math.abs(c.speed) * 0.7;
        k.v.set(-Math.sin(c.yaw) * f + dx * 2, 8 + Math.random() * 4, -Math.cos(c.yaw) * f + dz * 2);
        k.spin.set((Math.random() - 0.5) * 16, 0, (Math.random() - 0.5) * 16);
        k.hit = 6; c.speed *= 0.85;
        if (c === player) sfx.cone();
        break;
      }
    }
  }
}

function bumpEl(id) { const el = $(id); el.classList.remove('bump'); void el.offsetWidth; el.classList.add('bump'); }
function placeOf(c) {
  if (c.finished) return c.finished;
  const ahead = cars.filter((o) => o !== c && (o.finished || o.prog > c.prog)).length;
  return ahead + 1;
}
function updateHud() {
  if (!player) return;
  $('lap').textContent = `Lap ${Math.min(LAPS, player.lap + 1)}/${LAPS}`;
  const pl = placeOf(player);
  if (pl !== lastPlace) { $('pos').textContent = ordinal(pl); if (lastPlace) bumpEl('pos'); lastPlace = pl; }
  $('stars').textContent = `★ ${starCount}`;
  $('speedbar').style.width = `${Math.min(100, Math.abs(player.speed) / BOOST_SPEED * 100)}%`;
}

// ---------- minimap ----------
const mm = $('minimap'), mg = mm.getContext('2d');
let mmBase = null, mmMap;
function drawMinimapBase() {
  const xs = P.map((p) => p.x), zs = P.map((p) => p.z);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minZ = Math.min(...zs), maxZ = Math.max(...zs);
  const s = 150 / Math.max(maxX - minX, maxZ - minZ);
  mmMap = (p) => [15 + (p.x - minX) * s + (150 - (maxX - minX) * s) / 2, 15 + (p.z - minZ) * s + (150 - (maxZ - minZ) * s) / 2];
  const c = document.createElement('canvas'); c.width = c.height = 180; const g = c.getContext('2d');
  g.lineJoin = g.lineCap = 'round';
  for (const [w, col] of [[14, '#fff'], [8, track.road]]) {
    g.strokeStyle = col; g.lineWidth = w; g.beginPath();
    P.forEach((p, i) => { const [x, y] = mmMap(p); i ? g.lineTo(x, y) : g.moveTo(x, y); }); g.closePath(); g.stroke();
  }
  const [sx, sy] = mmMap(P[0]); g.fillStyle = '#fff'; g.fillRect(sx - 6, sy - 2, 12, 4);
  mmBase = c;
}
function drawMinimap() {
  mg.clearRect(0, 0, 180, 180); mg.drawImage(mmBase, 0, 0);
  for (const c of [...cars].sort((a) => (a === player ? 1 : -1))) {
    const [x, y] = mmMap(c.root.position);
    mg.fillStyle = c.racer.css; mg.strokeStyle = '#fff'; mg.lineWidth = 3;
    mg.beginPath(); mg.arc(x, y, c === player ? 8 : 6, 0, 7); mg.fill(); mg.stroke();
  }
}

// ---------- results ----------
function showResults() {
  // rank remaining cars by progress
  const rest = cars.filter((c) => !c.finished).sort((a, b) => b.prog - a.prog);
  const order = [...finishOrder, ...rest];
  const place = player.finished;
  $('rplace').textContent = place === 1 ? '🏆 1st!' : place === 2 ? '🥈 2nd!' : place === 3 ? '🥉 3rd!' : '4th!';
  $('rline').textContent = `Time ${raceTime.toFixed(1)}s · ★ ${starCount} stars`;
  let best = null;
  const key = `kart.best.${track.id}`;
  if (!track.surprise) try { best = +localStorage.getItem(key) || null; if (!best || raceTime < best) { localStorage.setItem(key, raceTime.toFixed(2)); if (best) $('rline').textContent += ' · New best time!'; } } catch {}
  $('rtrack').textContent = track.name;
  $('next').textContent = `Next: ${TRACKS[(trackIdx + 1) % (TRACKS.length + 1)]?.name || 'Surprise Track'} ▶`;
  $('rlist').innerHTML = order.map((c) => `<li class="${c === player ? 'me' : ''}" style="${c === player ? '' : `color:${c.racer.css}`}">${c.racer.name}${c === player ? ' (you)' : ''}</li>`).join('');
  $('results').hidden = false; $('touch').hidden = true;
}

// ---------- camera ----------
const camPos = new THREE.Vector3(), camLook = new THREE.Vector3();
let camInit = false, shake = 0;
function updateCamera(dt, t) {
  if (state === 'title') {
    const a = t * 0.12;
    const c = P[0];
    camera.position.set(c.x + Math.cos(a) * 26, 9 + Math.sin(t * 0.3) * 2, c.z + Math.sin(a) * 26);
    camera.lookAt(c.x, 2, c.z);
    camInit = false;
    return;
  }
  const c = player, fx = -Math.sin(c.yaw), fz = -Math.cos(c.yaw);
  if (state === 'done') {
    // victory: swing round to the front so the car smiles at you
    const a = c.yaw + Math.sin(t * 0.5) * 0.7;
    const want = tmpV.set(c.root.position.x - Math.sin(a) * 8.5, 2.6, c.root.position.z - Math.cos(a) * 8.5);
    camPos.lerp(want, 1 - Math.exp(-dt * 2));
    camera.position.copy(camPos);
    camera.lookAt(c.root.position.x, 1.0, c.root.position.z);
    c.root.visible = true;
    $('speedlines').classList.remove('on');
    return;
  }
  const sp = Math.abs(c.speed);
  const driver = camMode === 2, far = camMode === 1;
  const back = driver ? -0.6 : far ? 17 + sp * 0.08 : 9.5 + sp * 0.06;
  const up = driver ? 1.75 : far ? 8.5 + sp * 0.03 : 4.2 + sp * 0.02;
  const want = tmpV.set(c.root.position.x - fx * back, up, c.root.position.z - fz * back);
  if (!camInit) { camPos.copy(want); camInit = true; }
  camPos.lerp(want, driver ? 1 : 1 - Math.exp(-dt * 5));
  const ahead = driver ? 30 : 6;
  camLook.set(c.root.position.x + fx * ahead, driver ? 1.4 : 1.5, c.root.position.z + fz * ahead);
  c.root.visible = !driver;
  shake = Math.max(c.boost > 0 ? 0.08 : 0, c.bump * 0.25, c.offroad && sp > 8 ? 0.05 : 0);
  camera.position.copy(camPos).add(new THREE.Vector3((Math.random() - 0.5) * shake, (Math.random() - 0.5) * shake, 0));
  camera.lookAt(camLook);
  const fov = 62 + (sp / BOOST_SPEED) * 10 + (c.boost > 0 ? 6 : 0);
  camera.fov += (fov - camera.fov) * Math.min(1, dt * 4); camera.updateProjectionMatrix();
  $('speedlines').classList.toggle('on', c.boost > 0);
}

// ---------- graphics quality ----------
function precompile() {
  renderer.setRenderTarget(post.quality > 0 ? post.composer.readBuffer : null);   // same tone-mapping path as the real render
  renderer.compile(scene, camera);
  renderer.setRenderTarget(null);
}
function setGfx(q, manual) {
  post.setQuality(q); setGrassAmount();
  const sm = q === 2 ? 4096 : 2048;
  if (sun.shadow.mapSize.x !== sm) { sun.shadow.mapSize.setScalar(sm); sun.shadow.map?.dispose(); sun.shadow.map = null; }
  precompile();
  $('gfxBtn').textContent = `✨ ${GFX[q]}`;
  if (manual) { gfxLocked = true; try { localStorage.setItem('kart.gfx', String(q)); } catch {} }
}
$('gfxBtn').onclick = () => setGfx((post.quality + 2) % 3, true);   // Medium -> Low -> High -> Medium
addEventListener('keydown', (e) => { if (e.code === 'KeyG' && !e.repeat) setGfx((post.quality + 2) % 3, true); });
$('gfxBtn').textContent = `✨ ${GFX[post.quality]}`;
window.__kart = { scene, renderer, post, sun, get grass() { return grass; } };   // for performance checks in devtools
let slowFrames = 0, sampled = 0;
function autoQuality(ms) {
  if (gfxLocked || state !== 'race' || post.quality === 0) return;
  sampled++; if (ms > 24) slowFrames++;
  if (sampled >= 180) {                    // ~3 s of racing
    if (slowFrames > 70) { setGfx(post.quality - 1); toast(`Graphics: ${GFX[post.quality]}`, '#fff'); }
    sampled = 0; slowFrames = 0;
  }
}

// ---------- main loop ----------
let last = performance.now();
function loop(now) {
  const dt = Math.min(0.05, (now - last) / 1000); last = now;
  const t = now / 1000;
  if (paused) { post.render(); requestAnimationFrame(loop); return; }
  autoQuality(now - (loop.prev ?? now)); loop.prev = now;

  if (state === 'count') {
    countT -= dt;
    const n = Math.ceil(countT);
    if (n !== lastCount) {
      lastCount = n;
      if (n > 0) { showCount(String(n)); sfx.beep(); }
      else { showCount('GO!'); sfx.go(); cheer(false); state = 'race'; }
    }
  }
  if (state === 'race' || state === 'done') raceTime += state === 'race' ? dt : 0;
  if (state === 'race' || state === 'done' || state === 'count') {
    for (const c of cars) driveCar(c, state === 'count' ? 0.0001 : dt);
    collide();
    pickups(dt, t);
    updateHud();
    drawMinimap();
  } else {
    for (const c of cars) driveCar(c, 0.0001);
    pickups(dt, t);
  }
  if (state === 'done') {
    resultsT -= dt;
    if (resultsT < 0 && $('results').hidden && state === 'done') showResults();
    if (Math.random() < 0.15) emit(player.root.position.clone().setY(4), 'confetti', 2, 8);
  }
  // world life
  for (const f of floaters) {
    if (f.type === 'bob') { f.obj.position.y = f.y + Math.sin(t * 1.2 + f.ph) * 0.8; f.obj.rotation.y += dt * 0.3; }
    else f.obj.rotation.z = f.base + Math.sin(t * 1.5 + f.ph) * 0.03;
  }
  for (const c of clouds) { c.position.x += dt * 2; if (c.position.x > 950) c.position.x = -850; }
  windUniform.value = t;
  updateTrees(t);
  updateParticles(dt);
  updateSnow(dt, t);
  waveFlags(t);
  flyKites(t);
  animateCrowd(t, dt);
  if (waterTex) waterTex.offset.y += dt * 0.03;

  // engine, skids, rumble, wind
  snd?.update(player && state !== 'title' ? { speed: player.speed, steer: player.steer, offroad: player.offroad, boost: player.boost > 0, active: true } : {});

  // shadow follows the action
  const focus = state === 'title' ? P[0] : player.root.position;
  sun.position.set(focus.x + sunDir.x * 90, sunDir.y * 90, focus.z + sunDir.z * 90); sun.target.position.set(focus.x, 0, focus.z);
  updateCamera(dt, t);
  // hide any scenery the camera is inside, so trees never block the view
  for (const o of solids) {
    const dx = camera.position.x - o.x, dz = camera.position.z - o.z;
    o.obj.visible = dx * dx + dz * dz > o.vr * o.vr;
  }
  post.render();
  requestAnimationFrame(loop);
}
