// Rendering helpers: noise, procedural PBR textures, physical sky + reflections, post-processing.
import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

// ---------- noise ----------
export function hash2(x, y, s = 0) {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul((s | 0) + 1, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
const hash3 = (x, y, z, s) => hash2(x ^ Math.imul(z | 0, 1103515245), y, s);
const smooth = (t) => t * t * (3 - 2 * t);

// 2D value noise; px/py make it tile (periods in lattice cells)
export function vnoise(x, y, s = 0, px = 0, py = 0) {
  const xi = Math.floor(x), yi = Math.floor(y), u = smooth(x - xi), v = smooth(y - yi);
  const wx = (k) => (px ? ((k % px) + px) % px : k), wy = (k) => (py ? ((k % py) + py) % py : k);
  const x0 = wx(xi), x1 = wx(xi + 1), y0 = wy(yi), y1 = wy(yi + 1);
  const a = hash2(x0, y0, s), b = hash2(x1, y0, s), c = hash2(x0, y1, s), d = hash2(x1, y1, s);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
export function fbm(x, y, oct = 5, s = 0, px = 0, py = 0) {
  let sum = 0, amp = 0.5, norm = 0, f = 1;
  for (let o = 0; o < oct; o++) { sum += amp * vnoise(x * f, y * f, s + o * 17, px * f, py * f); norm += amp; amp *= 0.5; f *= 2; }
  return sum / norm;
}
export function vnoise3(x, y, z, s = 0) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const u = smooth(x - xi), v = smooth(y - yi), w = smooth(z - zi);
  const h = (a, b, c) => hash3(xi + a, yi + b, zi + c, s);
  const l = (a, b, t) => a + (b - a) * t;
  return l(l(l(h(0, 0, 0), h(1, 0, 0), u), l(h(0, 1, 0), h(1, 1, 0), u), v),
           l(l(h(0, 0, 1), h(1, 0, 1), u), l(h(0, 1, 1), h(1, 1, 1), u), v), w);
}
export function fbm3(x, y, z, oct = 4, s = 0) {
  let sum = 0, amp = 0.5, norm = 0, f = 1;
  for (let o = 0; o < oct; o++) { sum += amp * vnoise3(x * f, y * f, z * f, s + o * 31); norm += amp; amp *= 0.5; f *= 2; }
  return sum / norm;
}
export function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
export const sstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const hexRGB = (h) => { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
const mix3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

// ---------- procedural PBR textures ----------
// fn(u, v, out, x, y) fills out.c = [r,g,b] (0-255), out.h = height (0-1), out.r = roughness (0-1)
const texCache = new Map();
export function pbr(key, size, fn, { normal = 2, aniso = 8 } = {}) {
  if (texCache.has(key)) return texCache.get(key);
  const n = size, col = new Uint8ClampedArray(n * n * 4), rough = new Uint8ClampedArray(n * n * 4), H = new Float32Array(n * n);
  const out = { c: [0, 0, 0], h: 0, r: 1 };
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    out.h = 0; out.r = 1;
    fn(x / n, y / n, out, x, y);
    const i = y * n + x, j = i * 4;
    col[j] = out.c[0]; col[j + 1] = out.c[1]; col[j + 2] = out.c[2]; col[j + 3] = 255;
    rough[j] = rough[j + 1] = rough[j + 2] = out.r * 255; rough[j + 3] = 255;
    H[i] = out.h;
  }
  const nrm = new Uint8ClampedArray(n * n * 4);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const L = H[y * n + ((x - 1 + n) % n)], R = H[y * n + ((x + 1) % n)];
    const U = H[((y - 1 + n) % n) * n + x], D = H[((y + 1) % n) * n + x];
    let nx = (L - R) * normal, ny = (D - U) * normal, nz = 1;
    const len = Math.hypot(nx, ny, nz); nx /= len; ny /= len; nz /= len;
    const j = (y * n + x) * 4;
    nrm[j] = (nx * 0.5 + 0.5) * 255; nrm[j + 1] = (ny * 0.5 + 0.5) * 255; nrm[j + 2] = (nz * 0.5 + 0.5) * 255; nrm[j + 3] = 255;
  }
  const toTex = (arr, srgb) => {
    const c = document.createElement('canvas'); c.width = c.height = n;
    c.getContext('2d').putImageData(new ImageData(arr, n, n), 0, 0);
    const t = new THREE.CanvasTexture(c);
    t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = aniso;
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    return t;
  };
  const set = { map: toTex(col, true), normalMap: toTex(nrm, false), roughnessMap: toTex(rough, false) };
  texCache.set(key, set);
  return set;
}
// clone a cached set so each user can have its own repeat/offset
export function pbrCopy(set, rx, ry) {
  const o = {};
  for (const k of ['map', 'normalMap', 'roughnessMap']) { o[k] = set[k].clone(); o[k].needsUpdate = true; o[k].repeat.set(rx, ry); }
  return o;
}

// ---------- photo textures (Poly Haven, CC0; see tex/CREDITS.txt) ----------
// Loaded once before the first track is built. Each ground falls back to its procedural recipe if a file fails.
const PHOTO = { asphalt: 'asphalt_pit_lane', grass: 'leafy_grass', snow: 'snow_02', sand: 'coast_sand_01', pavement: 'pavement_02' };
const PHOTO_TILE = { asphalt: 3.5, grass: 3, snow: 4, sand: 3, pavement: 2.6 };   // metres covered by one tile
const PHOTO_ROUGH_MIN = { asphalt: 0.5, grass: 0.88, snow: 0.45, sand: 0.85, pavement: 0.6 };   // no glossy sheen on grass and sand
const photoImg = {};
export async function loadPhotoTex(base = 'tex/') {
  const load = (src) => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error(src)); i.src = src; });
  const jobs = [];
  for (const [kind, id] of Object.entries(PHOTO)) {
    const im = photoImg[kind] = {};
    for (const m of ['diff', 'nor', 'rough']) jobs.push(load(`${base}${id}_${m}.jpg`).then((img) => { im[m] = img; }));
  }
  const res = await Promise.allSettled(jobs);
  const bad = res.filter((r) => r.status === 'rejected');
  if (bad.length) console.warn('photo textures missing, using procedural ones:', bad.map((r) => r.reason.message));
}
const imgTex = (img, srgb, aniso = 8) => {
  const t = new THREE.Texture(img);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = aniso;
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace; t.needsUpdate = true;
  return t;
};
// tint: pull the photo's colour toward a track colour (amt 0-1) while keeping its detail; gain: brighten/darken
function photoSet(kind, { tint, amt = 0, gain = 1 } = {}) {
  const im = photoImg[kind];
  if (!im?.diff || !im.nor || !im.rough) return null;
  const key = `photo:${kind}:${tint}:${amt}:${gain}`;
  if (texCache.has(key)) return texCache.get(key);
  let shared = texCache.get(`photo:${kind}`);
  if (!shared) {
    // roughness remapped to [min, 1]
    const lo = PHOTO_ROUGH_MIN[kind] ?? 0, w = im.rough.width, h = im.rough.height, c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(im.rough, 0, 0);
    const d = g.getImageData(0, 0, w, h), px = d.data;
    for (let i = 0; i < px.length; i += 4) px[i] = px[i + 1] = px[i + 2] = 255 * lo + px[i + 1] * (1 - lo);
    g.putImageData(d, 0, 0);
    const rough = new THREE.CanvasTexture(c); rough.wrapS = rough.wrapT = THREE.RepeatWrapping; rough.anisotropy = 8; rough.colorSpace = THREE.NoColorSpace;
    texCache.set(`photo:${kind}`, shared = { normalMap: imgTex(im.nor, false), roughnessMap: rough });
  }
  let map;
  if ((tint && amt > 0) || gain !== 1) {
    const w = im.diff.width, h = im.diff.height, c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(im.diff, 0, 0);
    const d = g.getImageData(0, 0, w, h), px = d.data;
    let mean = 0;
    for (let i = 0; i < px.length; i += 4) mean += px[i] * 0.299 + px[i + 1] * 0.587 + px[i + 2] * 0.114;
    mean /= px.length / 4;
    const t = tint ? hexRGB(tint) : [0, 0, 0], a = tint ? amt : 0;
    for (let i = 0; i < px.length; i += 4) {
      const l = (px[i] * 0.299 + px[i + 1] * 0.587 + px[i + 2] * 0.114) / mean;
      for (let k = 0; k < 3; k++) px[i + k] = (px[i + k] + (t[k] * l - px[i + k]) * a) * gain;
    }
    g.putImageData(d, 0, 0);
    map = new THREE.CanvasTexture(c); map.wrapS = map.wrapT = THREE.RepeatWrapping; map.anisotropy = 8; map.colorSpace = THREE.SRGBColorSpace;
  } else map = imgTex(im.diff, true);
  const set = { map, ...shared, tile: PHOTO_TILE[kind], photo: true };
  texCache.set(key, set);
  return set;
}
// Photo asphalt for the road, tinted to the track's road colour. Lane lines come from roadLinesTex().
export const roadPhoto = (tint) => photoSet('asphalt', { tint, amt: 0.6 });
// Lane paint on a transparent layer (u across the 14 m road, v along 10 m): solid edges, dashed centre, a bit worn
export function roadLinesTex() {
  if (texCache.has('roadLines')) return texCache.get('roadLines');
  const W = 512, H = 256, c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d'), d = g.createImageData(W, H), px = d.data;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const u = x / W, v = y / H;
    const edge = (u > 0.035 && u < 0.06) || (u > 0.94 && u < 0.965), dash = Math.abs(u - 0.5) < 0.011 && v < 0.5;
    if (!edge && !dash) continue;
    const worn = fbm(u * 30, v * 20, 3, 7, 30, 20) > 0.68 ? 0.45 : 0;
    const a = Math.max(0, 0.85 + 0.15 * fbm(u * 60, v * 40, 2, 9, 60, 40) - worn - (hash2(x, y, 3) > 0.93 ? 0.5 : 0));
    const j = (y * W + x) * 4; px[j] = 236; px[j + 1] = 234; px[j + 2] = 226; px[j + 3] = a * 255;
  }
  g.putImageData(d, 0, 0);
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8; t.colorSpace = THREE.SRGBColorSpace;
  texCache.set('roadLines', t);
  return t;
}

// Road asphalt: u across the road (14 m), v along (10 m)
export function asphaltTex(tint, glossy) {
  const base = hexRGB(tint);
  return pbr(`asphalt${tint}${glossy}`, 512, (u, v, o, x, y) => {
    const big = fbm(u * 7, v * 5, 4, 1, 7, 5), mid = fbm(u * 56, v * 40, 3, 2, 56, 40), g = hash2(x, y, 3);
    let k = 0.8 + big * 0.3 + (mid - 0.5) * 0.12 + (g - 0.5) * 0.18;
    if (g > 0.94) k += 0.35; else if (g < 0.04) k -= 0.25;               // aggregate stones
    const wear = Math.exp(-(((u - 0.29) / 0.07) ** 2)) + Math.exp(-(((u - 0.71) / 0.07) ** 2));
    k *= 1 - 0.1 * wear;
    let c = [base[0] * k, base[1] * k, base[2] * k], r = (glossy ? 0.45 : 0.9) - 0.15 * wear, h = mid * 0.4 + g * 0.6;
    if (big > 0.7) { c = c.map((q) => q * 0.85); r -= 0.15; }             // oil / tar patches
    // paint: solid edge lines and a dashed centre line, a bit worn
    const edge = (u > 0.035 && u < 0.06) || (u > 0.94 && u < 0.965), dash = Math.abs(u - 0.5) < 0.011 && v < 0.5;
    if ((edge || dash) && g < 0.9) {
      const amt = 0.8 + 0.2 * fbm(u * 60, v * 40, 2, 9, 60, 40) - (fbm(u * 30, v * 20, 3, 7, 30, 20) > 0.68 ? 0.4 : 0);
      c = mix3(c, [232, 230, 222], amt); r = 0.55; h += 0.25;
    }
    o.c = c; o.r = Math.max(0.05, r); o.h = h;
  }, { normal: 3 });
}
// Kerb: u across (1.4 m), v along (3 m): raised red/white rumble blocks
export function curbTex(c1, c2) {
  const a = hexRGB(c1), b = hexRGB(c2);
  return pbr(`curb${c1}${c2}`, 256, (u, v, o, x, y) => {
    const first = v < 0.5, lv = (v % 0.5) / 0.5;
    const ridge = Math.sin(lv * Math.PI) ** 0.5 * sstep(0, 0.12, u) * sstep(1, 0.88, u);
    const dirt = fbm(u * 6, v * 12, 3, 4, 6, 12), g = hash2(x, y, 5);
    let c = first ? a : b; const k = 0.88 + dirt * 0.18 + (g - 0.5) * 0.08 - (1 - ridge) * 0.15;
    o.c = [c[0] * k, c[1] * k, c[2] * k]; o.r = 0.5 + dirt * 0.25; o.h = ridge * 0.8 + g * 0.05;
  }, { normal: 6 });
}
// Ground recipes (each tile covers a few metres; tiled many times)
export const groundTex = {
  grass: (tint = '#5f9a3a') => {
    const ph = photoSet('grass', { tint, amt: 0.8, gain: 0.92 }); if (ph) return ph;
    const base = hexRGB(tint);
    return pbr(`grass${tint}`, 512, (u, v, o, x, y) => {
      const n1 = fbm(u * 6, v * 6, 4, 21, 6, 6), n2 = vnoise(u * 128, v * 128, 22, 128, 128), n3 = vnoise(u * 48, v * 48, 23, 48, 48), g = hash2(x, y, 24);
      let k = 0.62 + n2 * 0.38 + n3 * 0.2 + (g - 0.5) * 0.22;
      let c = [base[0] * k, base[1] * k, base[2] * k];
      c = mix3(c, [base[0] * 1.25 + 30, base[1] * 1.05 + 10, base[2] * 0.6], sstep(0.58, 0.8, n1) * 0.55);   // dry, sunny patches
      c = mix3(c, [96, 78, 52], sstep(0.8, 0.9, fbm(u * 10, v * 10, 3, 25, 10, 10)) * 0.7);              // bare earth
      if (g > 0.9985) c = hash2(x, y, 26) > 0.5 ? [250, 250, 240] : [255, 214, 60];                       // tiny flowers
      o.c = c; o.r = 0.92; o.h = n2 * 0.5 + g * 0.5;
    }, { normal: 3 });
  },
  snow: () => photoSet('snow', { tint: '#f2f6ff', amt: 0.3, gain: 1.12 }) || pbr('snow', 512, (u, v, o, x, y) => {
    const n1 = fbm(u * 5, v * 5, 4, 31, 5, 5), ripple = Math.sin((u * 8 + fbm(u * 3, v * 3, 3, 32, 3, 3) * 2) * Math.PI * 2) * 0.5 + 0.5, g = hash2(x, y, 33);
    const k = 0.9 + n1 * 0.12;
    o.c = [236 * k, 242 * k, 252 * Math.min(1.05, k + 0.04)];
    o.r = g > 0.995 ? 0.08 : 0.55; o.h = ripple * 0.3 + n1 * 0.7;
    if (g > 0.995) o.c = [255, 255, 255];
  }, { normal: 1.5 }),
  sand: (tint = '#e9cf98') => {
    const ph = photoSet('sand', { tint, amt: 0.6 }); if (ph) return ph;
    const base = hexRGB(tint);
    return pbr(`sand${tint}`, 512, (u, v, o, x, y) => {
      const warp = fbm(u * 4, v * 4, 3, 41, 4, 4), ripple = Math.sin((v * 14 + warp * 2.5) * Math.PI * 2) * 0.5 + 0.5, g = hash2(x, y, 42);
      const n1 = fbm(u * 8, v * 8, 4, 43, 8, 8);
      const k = 0.86 + ripple * 0.1 + n1 * 0.12 + (g - 0.5) * 0.14 - (g > 0.985 ? 0.25 : 0);
      o.c = [base[0] * k, base[1] * k, base[2] * k]; o.r = 0.95; o.h = ripple * 0.6 + g * 0.4;
    }, { normal: 2.5 });
  },
  candy: (tint = '#ff8fc8') => {
    const base = hexRGB(tint);
    return pbr(`candy${tint}`, 512, (u, v, o, x, y) => {
      const n1 = fbm(u * 6, v * 6, 4, 51, 6, 6), cell = vnoise(u * 90, v * 90, 52, 90, 90), g = hash2(x, y, 53);
      const k = 0.85 + n1 * 0.2 + cell * 0.1;
      let c = [base[0] * k, base[1] * k, base[2] * k];
      if (g > 0.985) c = mix3(c, [255, 255, 255], 0.7);       // sugar crystals
      o.c = c; o.r = g > 0.985 ? 0.12 : 0.4; o.h = cell * 0.7 + g * 0.3;
    }, { normal: 2 });
  },
  pavement: () => photoSet('pavement', { tint: '#c9cbd2', amt: 0.45, gain: 1.05 }) || pbr('pavement', 512, (u, v, o, x, y) => {
    const N = 4, su = u * N, sv = v * N, iu = Math.floor(su), iv = Math.floor(sv), fu = su - iu, fv = sv - iv;
    const joint = Math.min(fu, 1 - fu, fv, 1 - fv) < 0.015;
    const slab = 0.92 + hash2(iu, iv, 61) * 0.12, n1 = fbm(u * 8, v * 8, 4, 62, 8, 8), g = hash2(x, y, 63);
    const k = joint ? 0.55 : slab * (0.9 + n1 * 0.15 + (g - 0.5) * 0.08);
    o.c = [196 * k, 198 * k, 204 * k]; o.r = joint ? 1 : 0.85 - n1 * 0.2; o.h = joint ? 0 : 0.6 + g * 0.1;
  }, { normal: 4 }),
  water: () => pbr('water', 256, (u, v, o) => {
    o.c = [255, 255, 255]; o.r = 0.05;
    o.h = fbm(u * 8, v * 8, 4, 71, 8, 8) * 0.7 + vnoise(u * 32, v * 24, 72, 32, 24) * 0.3;
  }, { normal: 5 }),
  bump: (key, sx, sy) => pbr(`bump${key}`, 256, (u, v, o, x, y) => {
    o.c = [255, 255, 255]; o.r = 1;
    o.h = fbm(u * sx, v * sy, 4, 81, sx, sy) * 0.7 + hash2(x, y, 82) * 0.3;
  }, { normal: 3 }),
};

// ---------- sky ----------
export function createSky(renderer, scene) {
  const sky = new Sky(); sky.scale.setScalar(10000); scene.add(sky);
  const envScene = new THREE.Scene();
  const envSky = new Sky(); envSky.scale.setScalar(10000); envScene.add(envSky);
  const floor = new THREE.Mesh(new THREE.CircleGeometry(60, 32), new THREE.MeshBasicMaterial({ color: 0x556644 }));
  floor.rotation.x = -Math.PI / 2; floor.position.y = -4; envScene.add(floor);
  // gradient dome for fantasy skies (candy)
  const DOME = 1800, domeGeo = new THREE.SphereGeometry(DOME, 32, 16);
  const dome = new THREE.Mesh(domeGeo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, fog: false, depthWrite: false }));
  const envDome = new THREE.Mesh(domeGeo, dome.material);
  dome.frustumCulled = false; scene.add(dome); envScene.add(envDome);
  const pmrem = new THREE.PMREMGenerator(renderer);
  let envRT = null;
  let hdriToken = 0;
  const hdriCache = new Map();
  const loadHdri = (id) => {
    if (!hdriCache.has(id)) hdriCache.set(id, new RGBELoader().loadAsync(`hdri/${id}_1k.hdr`).then((tex) => {
      tex.mapping = THREE.EquirectangularReflectionMapping;
      const rt = pmrem.fromEquirectangular(tex); tex.dispose();
      return rt;
    }).catch((e) => { console.warn('hdri', id, e); return null; }));
    return hdriCache.get(id);
  };
  const sunPos = new THREE.Vector3();
  return {
    sky,
    set(p, sunDir) {
      const gradient = !!p.gradient;
      sky.visible = envSky.visible = !gradient;
      dome.visible = envDome.visible = gradient;
      if (gradient) {
        const cols = p.gradient.map((h) => new THREE.Color(h));
        const pos = domeGeo.attributes.position, arr = new Float32Array(pos.count * 3), c = new THREE.Color();
        for (let i = 0; i < pos.count; i++) {
          const y = pos.getY(i) / DOME;
          if (y > 0.25) c.lerpColors(cols[1], cols[0], Math.min(1, (y - 0.25) / 0.75));
          else c.lerpColors(cols[2], cols[1], Math.max(0, (y + 0.1) / 0.35));
          arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b;
        }
        domeGeo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      }
      dome.position.copy(p.center || new THREE.Vector3());
      sunPos.copy(sunDir);
      for (const s of [sky, envSky]) {
        const u = s.material.uniforms;
        u.turbidity.value = p.turbidity ?? 4; u.rayleigh.value = p.rayleigh ?? 1.5;
        u.mieCoefficient.value = p.mie ?? 0.005; u.mieDirectionalG.value = p.mieG ?? 0.8;
        u.sunPosition.value.copy(sunPos);
      }
      floor.material.color.setHex(p.floor ?? 0x556644);
      envRT?.dispose();
      envRT = pmrem.fromScene(envScene, 0.03, 0.1, 5000);
      scene.environment = envRT.texture;
      // a real photographed sky (Poly Haven HDRI) for lighting and reflections, when the track names one
      const token = ++hdriToken;
      if (p.hdri) loadHdri(p.hdri).then((rt) => { if (token === hdriToken && rt) scene.environment = rt.texture; });
    },
  };
}

// ---------- post-processing with three quality levels ----------
// 2 = high (AO + bloom + MSAA), 1 = medium (bloom + MSAA), 0 = low (plain render)
export function createPost(renderer, scene, camera) {
  const size = new THREE.Vector2();
  renderer.getSize(size);
  const rt = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, samples: 4 });
  const composer = new EffectComposer(renderer, rt);
  composer.addPass(new RenderPass(scene, camera));
  const gtao = new GTAOPass(scene, camera, size.x, size.y);
  gtao.updateGtaoMaterial({ radius: 1.4, distanceExponent: 1.6, thickness: 2.5, scale: 1.1, samples: 12, distanceFallOff: 1 });
  gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 5, rings: 2, samples: 10 });
  gtao.blendIntensity = 0.85;
  // ambient occlusion at half resolution (it is soft anyway)
  const gtaoSize = gtao.setSize.bind(gtao);
  gtao.setSize = (w, h) => gtaoSize(Math.max(1, Math.floor(w / 2)), Math.max(1, Math.floor(h / 2)));
  // keep see-through things (cloud sprites, flames, particles) out of the AO depth pass
  const hideMore = gtao.overrideVisibility.bind(gtao);
  gtao.overrideVisibility = function () {
    hideMore();
    this.scene.traverse((o) => { if (o.isSprite || o.isInstancedMesh || o.material?.transparent || o.material?.side === THREE.DoubleSide) o.visible = false; });
  };
  composer.addPass(gtao);
  const bloom = new UnrealBloomPass(new THREE.Vector2(size.x, size.y), 0.35, 0.5, 2.2);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());
  let quality = 2;
  const api = {
    composer, gtao, bloom,
    get quality() { return quality; },
    setQuality(q) {
      quality = q;
      const pr = Math.min(devicePixelRatio, q === 2 ? 1.5 : q === 1 ? 1.25 : 1);
      renderer.setPixelRatio(pr);
      composer.setPixelRatio(pr);
      gtao.enabled = q === 2;
      api.resize();
    },
    resize() {
      renderer.setSize(innerWidth, innerHeight);
      composer.setSize(innerWidth, innerHeight);
    },
    render() { if (quality > 0) composer.render(); else renderer.render(scene, camera); },
  };
  return api;
}
