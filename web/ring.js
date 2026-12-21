// Nordschleife: the real 20.7 km circuit, built from open map data (tools/build-ring.py writes ring/).
// Centreline and corner names from OpenStreetMap, heights from terrain tiles, forests where OSM maps woodland.
// Overcast Eifel look: worn asphalt with white edge lines, grass verges, double Armco, forest walls.
import * as THREE from 'three';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';
import { loadPhotoTex, roadPhoto, groundTex, curbTex, fbm, hash2, rng } from './gfx.js';
import { createPost } from './gfx.js';
import { loadRealCars, buildRealCar, MODELS } from './car-real.js';
import { treeVariant, updateTrees } from './trees-real.js';
import { createAudio } from './audio.js';

const $ = (id) => document.getElementById(id);
const HW = 4.8;              // half the road width (the Nordschleife is mostly 8-10 m wide)
const ARM = HW + 3.0;        // Armco line, from the centreline
const CH = 50;               // road geometry chunk, in centreline points (4 m each)
const TCH = 25;              // tree chunk (level of detail), in centreline points
const FOG_FAR = 1500;
const VMAX = 83;             // m/s (300 km/h)

// ---------- renderer, scene, camera ----------
const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
$('game').appendChild(renderer.domElement);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(62, innerWidth / innerHeight, 0.1, 4000);
const post = createPost(renderer, scene, camera);
let quality = 1;
try { quality = Math.min(2, Math.max(0, +(localStorage.getItem('kart.gfx') ?? 1))); } catch {}
post.setQuality(quality);
addEventListener('resize', () => { camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); post.resize(); });

// overcast light: a soft sun and the photographed sky doing most of the work
const SUN_DIR = new THREE.Vector3(-0.45, 0.75, -0.35).normalize();
const sun = new THREE.DirectionalLight(0xfff4e6, 1.1);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -60, right: 60, top: 60, bottom: -60, near: 1, far: 500 });
sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.6; sun.shadow.radius = 4;
scene.add(sun, sun.target);
const hemi = new THREE.HemisphereLight(0xd9e1ea, 0x3d4230, 0.35);
scene.add(hemi);

// ---------- data ----------
let TR, PTS, N, STEP, LEN, SECTIONS, TER, HGT, FOREST;
const P = [], T = [], R = [], CURV = [];
async function loadData() {
  const [tj, tb] = await Promise.all([fetch('ring/track.json').then((r) => r.json()), fetch('ring/terrain.bin').then((r) => r.arrayBuffer())]);
  TR = tj; PTS = tj.pts; N = PTS.length; STEP = tj.length / N; LEN = tj.length; TER = tj.terrain;
  SECTIONS = tj.sections.filter(([, n]) => !/Nordschleife/.test(n));
  HGT = new Int16Array(tb, 0, TER.nx * TER.nz);
  FOREST = new Uint8Array(tb, TER.nx * TER.nz * 2, TER.nx * TER.nz);
  for (const [x, y, z] of PTS) P.push(new THREE.Vector3(x, y, z));
  for (let i = 0; i < N; i++) {
    const a = P[(i - 1 + N) % N], b = P[(i + 1) % N];
    const t = new THREE.Vector3(b.x - a.x, 0, b.z - a.z).normalize();
    T.push(t); R.push(new THREE.Vector3(-t.z, 0, t.x));
  }
  for (let i = 0; i < N; i++) {          // signed curvature (1/m), + = turning right
    const a = T[(i - 3 + N) % N], b = T[(i + 3) % N];
    CURV.push((a.x * b.z - a.z * b.x) / (6 * STEP));
  }
}
const idxW = (i) => ((i % N) + N) % N;
// terrain height (bilinear on the 20 m grid) and forest cover
function gridAt(arr, x, z, scale) {
  const fx = (x - TER.x0) / TER.step, fz = (z - TER.z0) / TER.step;
  const i = Math.max(0, Math.min(TER.nx - 2, Math.floor(fx))), j = Math.max(0, Math.min(TER.nz - 2, Math.floor(fz)));
  const u = Math.min(1, Math.max(0, fx - i)), v = Math.min(1, Math.max(0, fz - j)), k = j * TER.nx + i;
  return ((arr[k] * (1 - u) + arr[k + 1] * u) * (1 - v) + (arr[k + TER.nx] * (1 - u) + arr[k + TER.nx + 1] * u) * v) * scale;
}
const terrainH = (x, z) => gridAt(HGT, x, z, 0.1);
const forestAt = (x, z) => gridAt(FOREST, x, z, 1);

// nearest centreline point: a local search from a starting guess
function nearestIdx(x, z, guess, reach = 30) {
  let best = guess, bd = Infinity;
  for (let k = -reach; k <= reach; k++) {
    const i = idxW(guess + k), p = P[i], d = (p.x - x) ** 2 + (p.z - z) ** 2;
    if (d < bd) { bd = d; best = i; }
  }
  return best;
}
// global nearest (spatial buckets), for placing things
let BUCK;
function buildBuckets() {
  BUCK = new Map();
  P.forEach((p, i) => { const k = `${Math.floor(p.x / 50)},${Math.floor(p.z / 50)}`; (BUCK.get(k) || BUCK.set(k, []).get(k)).push(i); });
}
function nearestGlobal(x, z, reach = 2) {
  const bx = Math.floor(x / 50), bz = Math.floor(z / 50); let best = -1, bd = Infinity;
  for (let i = bx - reach; i <= bx + reach; i++) for (let j = bz - reach; j <= bz + reach; j++) {
    for (const k of BUCK.get(`${i},${j}`) || []) { const d = (P[k].x - x) ** 2 + (P[k].z - z) ** 2; if (d < bd) { bd = d; best = k; } }
  }
  return { i: best, d: Math.sqrt(bd) };
}
const lateralOf = (x, z, i) => (x - P[i].x) * R[i].x + (z - P[i].z) * R[i].z;
// road surface height at a point near centreline index i
function roadY(x, z, i) {
  const a = P[i], t = T[i], s = (x - a.x) * t.x + (z - a.z) * t.z;
  const b = s >= 0 ? P[idxW(i + 1)] : P[idxW(i - 1)], f = Math.min(1, Math.abs(s) / STEP);
  return a.y + (b.y - a.y) * f;
}

// ---------- how far the roadside can reach before it meets a corner's inside or another part of the track ----------
let MAXOFF;
function computeReach() {
  MAXOFF = [new Float32Array(N).fill(58), new Float32Array(N).fill(58)];     // [left, right]
  for (let i = 0; i < N; i++) {
    const k = CURV[i];
    if (Math.abs(k) > 1e-4) { const side = k > 0 ? 1 : 0; MAXOFF[side][i] = Math.min(MAXOFF[side][i], 0.7 / Math.abs(k)); }
    const p = P[i], bx = Math.floor(p.x / 50), bz = Math.floor(p.z / 50);
    for (let a = bx - 3; a <= bx + 3; a++) for (let b = bz - 3; b <= bz + 3; b++) {
      for (const j of BUCK.get(`${a},${b}`) || []) {
        let di = Math.abs(i - j); di = Math.min(di, N - di);
        if (di < 45) continue;
        const d = Math.hypot(P[j].x - p.x, P[j].z - p.z);
        if (d > 130) continue;
        const side = lateralOf(P[j].x, P[j].z, i) > 0 ? 1 : 0;
        MAXOFF[side][i] = Math.min(MAXOFF[side][i], 0.48 * d);
      }
    }
  }
  for (const arr of MAXOFF) {             // no sudden jumps along the track
    const src = Float32Array.from(arr);
    for (let i = 0; i < N; i++) { let m = Infinity; for (let k = -6; k <= 6; k++) m = Math.min(m, src[idxW(i + k)]); arr[i] = Math.max(ARM + 1.5, m); }
  }
}

// ---------- textures ----------
// worn overlay for the road: white edge lines, rubber from the racing line, patched and sealed asphalt.
// u across the 9.6 m road, v along 160 m
const OV_LEN = 160;
function roadOverlayTex() {
  const W = 256, H = 2048, c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d'), r = rng(77);
  // repairs: darker or greyer rectangles of newer / older asphalt, and black crack-sealing snakes
  for (let k = 0; k < 26; k++) {
    const x = r() < 0.5 ? 0 : r() * W * 0.6, w = r() < 0.4 ? W : (0.25 + r() * 0.5) * W, y = r() * H, h = (3 + r() * 14) / OV_LEN * H;
    g.globalAlpha = 0.18 + r() * 0.2; g.fillStyle = r() < 0.6 ? '#0d0e10' : '#8a8a86';
    g.fillRect(x, y, w, h); if (y + h > H) g.fillRect(x, y - H, w, h);
  }
  g.globalAlpha = 0.55; g.strokeStyle = '#08090a'; g.lineCap = 'round';
  for (let k = 0; k < 40; k++) {
    g.lineWidth = 1 + r() * 1.5; g.beginPath();
    let x = r() * W, y = r() * H; g.moveTo(x, y);
    const along = r() < 0.6;
    for (let s = 0; s < 8; s++) { x += along ? (r() - 0.5) * 14 : 12 + r() * 10; y += along ? 10 + r() * 30 : (r() - 0.5) * 8; g.lineTo(x, y); }
    g.stroke();
  }
  g.globalAlpha = 1;
  const d = g.getImageData(0, 0, W, H), px = d.data;
  const over = (j, cr, cg, cb, a) => {
    const ia = px[j + 3] / 255, oa = a + ia * (1 - a);
    if (oa <= 0) return;
    px[j] = (cr * a + px[j] * ia * (1 - a)) / oa; px[j + 1] = (cg * a + px[j + 1] * ia * (1 - a)) / oa; px[j + 2] = (cb * a + px[j + 2] * ia * (1 - a)) / oa; px[j + 3] = oa * 255;
  };
  const lineIn = HW - 0.35, lineW = 0.14;
  for (let y = 0; y < H; y++) {
    const v = y / H;
    for (let x = 0; x < W; x++) {
      const u = x / W, lat = (u - 0.5) * 2 * HW, j = (y * W + x) * 4;
      // rubber: two dark bands where the tyres run, streaky along the road
      const band = Math.exp(-(((Math.abs(lat) - 1.6) / 1.1) ** 2)) * 0.8 + Math.exp(-((lat / 1.2) ** 2)) * 0.25;
      const streak = fbm(u * 64, v * 3, 3, 11, 64, 3);
      const rub = band * (0.12 + 0.3 * streak * streak);
      if (rub > 0.01) over(j, 6, 6, 7, rub);
      // edge lines: solid, slightly worn
      if (Math.abs(Math.abs(lat) - lineIn) < lineW / 2) {
        const worn = fbm(u * 40, v * 160, 3, 7, 40, 160);
        const a = Math.max(0, 0.92 - Math.max(0, worn - 0.62) * 2 - (hash2(x, y, 3) > 0.95 ? 0.4 : 0));
        over(j, 238, 238, 232, a);
      }
    }
  }
  g.putImageData(d, 0, 0);
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8; t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
function armcoTex() {
  const W = 128, H = 256, c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d'), d = g.createImageData(W, H), px = d.data;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const u = x / W, v = y / H, n = fbm(u * 4, v * 8, 4, 31, 4, 8), streak = fbm(u * 2, v * 40, 2, 32, 2, 40);
    let k = 0.78 + n * 0.25 - streak * 0.12; const j = (y * W + x) * 4;
    const rust = Math.max(0, fbm(u * 10, v * 20, 3, 33, 10, 20) - 0.68) * 3;
    px[j] = 200 * k + rust * 40; px[j + 1] = 204 * k + rust * 10; px[j + 2] = 206 * k - rust * 20; px[j + 3] = 255;
  }
  g.putImageData(d, 0, 0);
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return t;
}

// ---------- road, verges, kerbs, Armco ----------
const chunks = [];          // { group, center, radius }
function buildCircuit() {
  const road = roadPhoto('#5a5c60');
  const roadMat = new THREE.MeshStandardMaterial({ map: road.map, normalMap: road.normalMap, roughnessMap: road.roughnessMap, roughness: 1, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 });
  roadMat.normalScale.set(0.8, 0.8);
  const ovMat = new THREE.MeshStandardMaterial({ map: roadOverlayTex(), transparent: true, depthWrite: false, roughness: 0.85, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
  ovMat.map.channel = 1;
  const grass = groundTex.grass('#58772f');
  const grassMat = new THREE.MeshStandardMaterial({ map: grass.map, normalMap: grass.normalMap, roughnessMap: grass.roughnessMap, roughness: 1, vertexColors: true });
  const kerbT = curbTex('#c8202a', '#f2f2f2');
  const kerbMat = new THREE.MeshStandardMaterial({ map: kerbT.map, normalMap: kerbT.normalMap, roughnessMap: kerbT.roughnessMap, roughness: 1, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -3 });
  const armMat = new THREE.MeshStandardMaterial({ map: armcoTex(), color: 0xffffff, metalness: 0.65, roughness: 0.42, side: THREE.DoubleSide });
  const postMat = new THREE.MeshStandardMaterial({ color: 0x8e9398, metalness: 0.5, roughness: 0.6 });
  const postGeo = new THREE.BoxGeometry(0.09, 1.25, 0.16); postGeo.translate(0, 0.62, 0);
  const tileR = 3.5, tileG = grass.tile || 3;
  // crossfall: a slight crown in the middle of the road
  const ACROSS = [-HW, -HW / 2, 0, HW / 2, HW], CROWN = [0, 0.035, 0.05, 0.035, 0];
  // roadside offsets (outwards from the centreline) and how the ground drops away
  const SIDE = [HW - 0.3, HW + 0.6, ARM - 0.4, ARM + 0.8, 13, 21, 31, 43, 58];
  // W-beam profile (outward d, height), two rails stacked
  const W = [[0, -0.155], [-0.055, -0.115], [-0.075, -0.075], [-0.055, -0.04], [-0.018, 0], [-0.055, 0.04], [-0.075, 0.075], [-0.055, 0.115], [0, 0.155]];
  const RAILS = [0.58, 0.9];
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), one = new THREE.Vector3(1, 1, 1), pos = new THREE.Vector3();
  const nChunks = Math.ceil(N / CH);
  for (let c = 0; c < nChunks; c++) {
    const i0 = c * CH, i1 = Math.min(N, i0 + CH);       // points i0..i1 inclusive (wrapping)
    const ids = []; for (let i = i0; i <= i1; i++) ids.push(idxW(i));
    const group = new THREE.Group();
    // road
    {
      const pos = [], uv = [], uv1 = [], idx = [], A = ACROSS.length;
      ids.forEach((i, n) => {
        const p = P[i], r = R[i], s = (i0 + n) * STEP;
        ACROSS.forEach((l, a) => {
          pos.push(p.x + r.x * l, p.y + CROWN[a], p.z + r.z * l);
          uv.push(l / tileR, s / tileR); uv1.push((l + HW) / (2 * HW), s / OV_LEN);
        });
        if (n) for (let a = 0; a < A - 1; a++) { const o = (n - 1) * A + a, o2 = n * A + a; idx.push(o, o2, o + 1, o + 1, o2, o2 + 1); }
      });
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      g.setAttribute('uv1', new THREE.Float32BufferAttribute(uv1, 2));
      g.setIndex(idx); g.computeVertexNormals();
      const m = new THREE.Mesh(g, roadMat); m.receiveShadow = true;
      const o = new THREE.Mesh(g, ovMat); o.receiveShadow = true; o.renderOrder = 1;
      group.add(m, o);
    }
    // verges and embankments, both sides
    {
      const pos = [], uv = [], col = [], idx = [], S = SIDE.length;
      let base = 0;
      for (const side of [-1, 1]) {
        const reach = MAXOFF[side > 0 ? 1 : 0];
        ids.forEach((i, n) => {
          const p = P[i], r = R[i];
          let last = 0;
          SIDE.forEach((o0) => {
            const o = Math.max(last + 0.05, Math.min(o0, reach[i])); last = o;
            const x = p.x + r.x * o * side, z = p.z + r.z * o * side;
            let y = o <= ARM + 1 ? p.y - 0.02 - Math.max(0, o - HW) * 0.018 : terrainH(x, z);
            if (o > ARM + 1 && o < 16) y = Math.min(y, p.y - 0.1);
            pos.push(x, y, z); uv.push(x / tileG, z / tileG);
            const f = o > ARM + 2 ? forestAt(x, z) * THREE.MathUtils.smoothstep(o, ARM + 2, 18) : 0;
            col.push(1 - 0.5 * f, 1 - 0.55 * f, 1 - 0.62 * f);
          });
          if (n) for (let a = 0; a < S - 1; a++) {
            const o = base + (n - 1) * S + a, o2 = base + n * S + a;
            if (side > 0) idx.push(o, o2, o + 1, o + 1, o2, o2 + 1); else idx.push(o, o + 1, o2, o + 1, o2 + 1, o2);
          }
        });
        base += ids.length * S;
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      g.setIndex(idx); g.computeVertexNormals();
      const m = new THREE.Mesh(g, grassMat); m.receiveShadow = true; group.add(m);
    }
    // kerbs on the inside of tight corners
    {
      const pos = [], uv = [], idx = []; let run = -1, len = 0;
      ids.forEach((i, n) => {
        const k = CURV[i], tight = Math.abs(k) > 1 / 130;
        if (!tight) { run = -1; return; }
        const side = k > 0 ? 1 : -1, p = P[i], r = R[i], s = (i0 + n) * STEP;
        const v0 = pos.length / 3;
        for (const [o, dy] of [[HW - 0.25, 0.012], [HW + 0.15, 0.045], [HW + 0.95, 0.01]]) {
          pos.push(p.x + r.x * o * side, p.y + dy, p.z + r.z * o * side); uv.push((o - HW + 0.25) / 1.2, s / 3);
        }
        if (run >= 0 && side === run) for (let a = 0; a < 2; a++) {
          const o = v0 - 3 + a, o2 = v0 + a;
          if (side > 0) idx.push(o, o2, o + 1, o + 1, o2, o2 + 1); else idx.push(o, o + 1, o2, o + 1, o2 + 1, o2);
        }
        run = side; len++;
      });
      if (idx.length) {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
        g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
        g.setIndex(idx); g.computeVertexNormals();
        const m = new THREE.Mesh(g, kerbMat); m.receiveShadow = true; group.add(m);
      }
    }
    // Armco: two W-beam rails on posts, both sides
    {
      const pos = [], uv = [], idx = [], V = W.length;
      let base = 0;
      for (const side of [-1, 1]) for (const hc of RAILS) {
        ids.forEach((i, n) => {
          const p = P[i], r = R[i], s = (i0 + n) * STEP;
          for (const [d, h] of W) {
            const o = (ARM + d) * side;
            pos.push(p.x + r.x * o, p.y - 0.05 + hc + h, p.z + r.z * o); uv.push(h * 3 + 0.5, s / 8);
          }
          if (n) for (let a = 0; a < V - 1; a++) { const o = base + (n - 1) * V + a, o2 = base + n * V + a; idx.push(o, o2, o + 1, o + 1, o2, o2 + 1); }
        });
        base += ids.length * V;
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      g.setIndex(idx); g.computeVertexNormals();
      const m = new THREE.Mesh(g, armMat); m.castShadow = true; m.receiveShadow = true; group.add(m);
      const posts = new THREE.InstancedMesh(postGeo, postMat, (ids.length - 1) * 2);
      let k = 0;
      for (let n = 0; n < ids.length - 1; n++) for (const side of [-1, 1]) {
        const i = ids[n], p = P[i], r = R[i], o = (ARM + 0.11) * side;
        q.setFromAxisAngle(up, Math.atan2(-T[i].x, -T[i].z));
        posts.setMatrixAt(k++, m4.compose(pos.set(p.x + r.x * o, p.y - 0.35, p.z + r.z * o), q, one));
      }
      posts.castShadow = true; posts.receiveShadow = true; posts.computeBoundingSphere(); group.add(posts);
    }
    scene.add(group);
    const box = new THREE.Box3().setFromObject(group), center = box.getCenter(new THREE.Vector3());
    chunks.push({ group, center, radius: box.getSize(new THREE.Vector3()).length() / 2 });
  }
  addKmBoards();
}

// kilometre boards on the right-hand Armco, like the real ones
function addKmBoards() {
  const mats = [];
  for (let km = 1; km * 1000 < LEN; km++) {
    const c = document.createElement('canvas'); c.width = 128; c.height = 160;
    const g = c.getContext('2d');
    g.fillStyle = '#f4f4f0'; g.fillRect(0, 0, 128, 160);
    g.strokeStyle = '#111'; g.lineWidth = 8; g.strokeRect(6, 6, 116, 148);
    g.fillStyle = '#111'; g.font = 'bold 92px Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(String(km), 64, 86);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
    const m = new THREE.MeshStandardMaterial({ map: t, roughness: 0.7 }); mats.push(m);
    const i = Math.round(km * 1000 / STEP) % N, p = P[i], r = R[i], o = ARM + 0.6;
    const board = new THREE.Mesh(new THREE.PlaneGeometry(0.8, 1.0), m);
    board.position.set(p.x + r.x * o, p.y + 1.7, p.z + r.z * o);
    board.rotation.y = Math.atan2(-T[i].x, -T[i].z) + Math.PI;   // faces oncoming cars
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 1.3, 8), new THREE.MeshStandardMaterial({ color: 0x777b80, metalness: 0.6, roughness: 0.5 }));
    pole.position.set(board.position.x, p.y + 0.6, board.position.z);
    board.castShadow = true; scene.add(board, pole);
  }
}

// ---------- terrain ----------
function buildTerrain() {
  const { nx, nz, x0, z0, step } = TER;
  // distance from every grid node to the circuit (stamped from the centreline points)
  const dist = new Float32Array(nx * nz).fill(1e9), near = new Int32Array(nx * nz).fill(-1);
  const RAD = 16;
  for (let i = 0; i < N; i++) {
    const p = P[i], ci = Math.round((p.x - x0) / step), cj = Math.round((p.z - z0) / step);
    for (let j = Math.max(0, cj - RAD); j <= Math.min(nz - 1, cj + RAD); j++) for (let a = Math.max(0, ci - RAD); a <= Math.min(nx - 1, ci + RAD); a++) {
      const k = j * nx + a, d = Math.hypot(x0 + a * step - p.x, z0 + j * step - p.z);
      if (d < dist[k]) { dist[k] = d; near[k] = i; }
    }
  }
  const pos = new Float32Array(nx * nz * 3), uv = new Float32Array(nx * nz * 2), col = new Float32Array(nx * nz * 3);
  const tile = 3;
  for (let j = 0; j < nz; j++) for (let a = 0; a < nx; a++) {
    const k = j * nx + a, x = x0 + a * step, z = z0 + j * step;
    let y = HGT[k] / 10;
    if (near[k] >= 0 && dist[k] < 70) {      // tuck the grid under the roadside strips
      const i = near[k], side = lateralOf(x, z, i) > 0 ? 1 : 0;
      y -= 1.6 * THREE.MathUtils.clamp((MAXOFF[side][i] - 3 - dist[k]) / 14, 0, 1);
    }
    pos[k * 3] = x; pos[k * 3 + 1] = y; pos[k * 3 + 2] = z;
    uv[k * 2] = x / tile; uv[k * 2 + 1] = z / tile;
    const f = FOREST[k];
    col[k * 3] = 1 - 0.5 * f; col[k * 3 + 1] = 1 - 0.55 * f; col[k * 3 + 2] = 1 - 0.62 * f;
  }
  const idx = new Uint32Array((nx - 1) * (nz - 1) * 6); let n = 0;
  for (let j = 0; j < nz - 1; j++) for (let a = 0; a < nx - 1; a++) {
    const k = j * nx + a;
    idx[n++] = k; idx[n++] = k + nx; idx[n++] = k + 1; idx[n++] = k + 1; idx[n++] = k + nx; idx[n++] = k + nx + 1;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setIndex(new THREE.BufferAttribute(idx, 1)); g.computeVertexNormals();
  const grass = groundTex.grass('#58772f');
  const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ map: grass.map, normalMap: grass.normalMap, roughnessMap: grass.roughnessMap, roughness: 1, vertexColors: true }));
  m.receiveShadow = true;
  scene.add(m);
  return { dist, near };
}

// ---------- forest ----------
// Every tree is a crossed-plane impostor (a picture of a real EZ-Tree, baked at load time); the front row near
// the camera swaps to the real 3D trees.
const SPECIES = [
  { preset: 'Pine Medium', h: [17, 27], w: 0.5 },      // spruce and pine
  { preset: 'Oak Medium', h: [14, 20], w: 0.25 },      // beech and oak
  { preset: 'Ash Medium', h: [15, 22], w: 0.25 },
];
const VAR = 3, TILE_W = 256, TILE_H = 512;
const FRONT = 21;              // trees closer than this to the centreline can become real 3D trees
const REAL_RANGE = 140;        // tree chunks this close to the camera show real trees
let impMat, variantsList = [], treeChunks = [], realPools = [];
function bakeImpostors() {
  variantsList = [];
  SPECIES.forEach((sp, s) => { for (let k = 0; k < VAR; k++) variantsList.push({ s, v: treeVariant(sp.preset, k, null, true) }); });
  const cols = 3, rows = Math.ceil(variantsList.length / cols);
  const rt = new THREE.WebGLRenderTarget(cols * TILE_W, rows * TILE_H, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter });
  const bake = new THREE.Scene();
  bake.environment = scene.environment;
  bake.add(new THREE.HemisphereLight(0xdfe6ee, 0x3a3a30, 0.6));
  const dl = new THREE.DirectionalLight(0xfff4e6, 1.4); dl.position.set(-0.4, 0.8, 1); bake.add(dl);
  const oldClear = renderer.getClearColor(new THREE.Color()), oldAlpha = renderer.getClearAlpha();
  renderer.setRenderTarget(rt); renderer.setClearColor(0x1d2614, 0); renderer.clear();
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 200);
  variantsList.forEach((e, n) => {
    const v = e.v, box = new THREE.Box3().setFromObject(v.tree), size = box.getSize(new THREE.Vector3());
    const w = Math.max(size.x, size.z) * 1.02, h = size.y * 1.02;
    e.w = w; e.h = h; e.ratio = w / h;
    const cx = (box.min.x + box.max.x) / 2, cz = (box.min.z + box.max.z) / 2;
    // fill the tile height; the width follows the tile's 1:2 shape
    const halfH = h / 2, halfW = halfH * (TILE_W / TILE_H);
    e.w = halfW * 2;
    Object.assign(cam, { left: -halfW, right: halfW, top: halfH, bottom: -halfH }); cam.updateProjectionMatrix();
    cam.position.set(cx, box.min.y + halfH, cz + 100); cam.lookAt(cx, box.min.y + halfH, cz);
    const col = n % cols, row = Math.floor(n / cols);
    rt.viewport.set(col * TILE_W, row * TILE_H, TILE_W, TILE_H); rt.scissor.copy(rt.viewport); rt.scissorTest = true;
    e.tile = [col / cols, row / rows];
    e.base = box.min.y;
    bake.add(v.tree); renderer.setRenderTarget(rt); renderer.render(bake, cam); bake.remove(v.tree);
  });
  rt.scissorTest = false; rt.viewport.set(0, 0, rt.width, rt.height);
  renderer.setRenderTarget(null); renderer.setClearColor(oldClear, oldAlpha);
  impMat = new THREE.MeshBasicMaterial({ map: rt.texture, alphaTest: 0.42, side: THREE.DoubleSide });
  impMat.alphaToCoverage = true;
  const tileSize = new THREE.Vector2(1 / cols, 1 / rows);
  impMat.onBeforeCompile = (sh) => {
    sh.uniforms.uTileSize = { value: tileSize };
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute vec2 aTile;\nuniform vec2 uTileSize;')
      .replace('#include <uv_vertex>', '#include <uv_vertex>\n  vMapUv = vMapUv * uTileSize + aTile;');
  };
}
// two crossed quads, 1 m wide and 1 m tall, standing on y = 0
function crossGeo() {
  const a = new THREE.PlaneGeometry(1, 1); a.translate(0, 0.5, 0);
  const b = a.clone(); b.rotateY(Math.PI / 2);
  const g = new THREE.BufferGeometry();
  const merge = (k) => [...a.attributes[k].array, ...b.attributes[k].array];
  g.setAttribute('position', new THREE.Float32BufferAttribute(merge('position'), 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(merge('normal'), 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(merge('uv'), 2));
  g.setIndex([...a.index.array, ...[...b.index.array].map((i) => i + 4)]);
  return g;
}
function plantForest(nodes) {
  const { nx, nz, x0, z0, step } = TER, r = rng(2024), geo = crossGeo();
  const per = new Map();          // tree chunk -> list
  const pickSpecies = () => { const u = r(); return u < SPECIES[0].w ? 0 : u < SPECIES[0].w + SPECIES[1].w ? 1 : 2; };
  for (let j = 0; j < nz - 1; j++) for (let a = 0; a < nx - 1; a++) {
    const k = j * nx + a;
    const f = (FOREST[k] + FOREST[k + 1] + FOREST[k + nx] + FOREST[k + nx + 1]) / 4;
    if (f <= 0) continue;
    const d = Math.min(nodes.dist[k], nodes.dist[k + 1], nodes.dist[k + nx], nodes.dist[k + nx + 1]);
    if (d > 300) continue;
    const area = step * step, spacing = d < 30 ? 28 : d < 90 ? 42 : 120;
    let count = area / spacing * f; count = Math.floor(count) + (r() < count % 1 ? 1 : 0);
    for (let t = 0; t < count; t++) {
      const x = x0 + (a + r()) * step, z = z0 + (j + r()) * step;
      let i = nodes.near[k], dd = d;
      if (d < 60) { i = nearestIdx(x, z, i >= 0 ? i : 0, 12); dd = Math.abs(lateralOf(x, z, i)); const g2 = nearestGlobal(x, z, 1); if (g2.i >= 0 && g2.d < dd) { i = g2.i; dd = g2.d; } }
      if (dd < ARM + 3.5) continue;
      if (i < 0) i = nearestGlobal(x, z, 6).i;
      const s = pickSpecies(), sp = SPECIES[s], vi = s * VAR + Math.floor(r() * VAR), e = variantsList[vi];
      const big = dd > 90 ? 1.15 : 1;
      const h = (sp.h[0] + r() * (sp.h[1] - sp.h[0])) * big;
      const tc = Math.floor(i / TCH);
      if (!per.has(tc)) per.set(tc, { front: [], back: [] });
      per.get(tc)[dd < FRONT ? 'front' : 'back'].push({ x, z, y: terrainH(x, z) - 0.3, h, vi, rot: r() * Math.PI * 2, shade: 0.82 + r() * 0.3 });
    }
  }
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), pos = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0), c = new THREE.Color();
  const makeImp = (list) => {
    if (!list.length) return null;
    const im = new THREE.InstancedMesh(geo, impMat, list.length), tiles = new Float32Array(list.length * 2);
    list.forEach((t, n) => {
      const e = variantsList[t.vi], s = t.h / e.h;
      im.setMatrixAt(n, m4.compose(pos.set(t.x, t.y, t.z), q.setFromAxisAngle(up, t.rot), sc.set(e.w * s, e.h * s, e.w * s)));
      im.setColorAt(n, c.setScalar(t.shade));
      tiles[n * 2] = e.tile[0]; tiles[n * 2 + 1] = e.tile[1];
    });
    geo.setAttribute('aTile', new THREE.InstancedBufferAttribute(new Float32Array(0), 2));   // placeholder for the shared geometry
    im.geometry = geo.clone(); im.geometry.setAttribute('aTile', new THREE.InstancedBufferAttribute(tiles, 2));
    im.computeBoundingSphere();
    scene.add(im);
    return im;
  };
  treeChunks = [];
  for (const [tc, { front, back }] of per) {
    const i = Math.min(N - 1, tc * TCH + TCH / 2);
    treeChunks.push({ tc, center: P[i].clone(), front, back, impFront: makeImp(front), impBack: makeImp(back), real: false });
  }
  // pools of real trees for the chunks nearest the camera
  realPools = variantsList.map((e) => {
    const cap = 140;
    const mk = (src) => { const im = new THREE.InstancedMesh(src.geometry, src.material, cap); im.count = 0; im.castShadow = true; im.receiveShadow = true; im.frustumCulled = false; scene.add(im); return im; };
    return { e, branches: mk(e.v.branches), leaves: mk(e.v.leaves) };
  });
  return treeChunks.reduce((s, t) => s + t.front.length + t.back.length, 0);
}
let lastTreeUpdate = -1;
function updateForest(camPos, force) {
  const now = performance.now();
  if (!force && now - lastTreeUpdate < 250) return;
  lastTreeUpdate = now;
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), pos = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
  for (const p of realPools) p.n = 0;
  for (const tch of treeChunks) {
    const d = tch.center.distanceTo(camPos);
    const real = d < REAL_RANGE;
    if (tch.impFront) tch.impFront.visible = !real;
    if (real) for (const t of tch.front) {
      const pool = realPools[t.vi]; if (pool.n >= pool.branches.instanceMatrix.count) continue;
      const s = t.h / pool.e.v.height;
      m4.compose(pos.set(t.x, t.y, t.z), q.setFromAxisAngle(up, t.rot), sc.set(s, s, s));
      pool.branches.setMatrixAt(pool.n, m4); pool.leaves.setMatrixAt(pool.n, m4); pool.n++;
    }
    // distance culling: past the fog nothing needs drawing
    const far = d > FOG_FAR + 150;
    if (tch.impBack) tch.impBack.visible = !far;
    if (tch.impFront && far) tch.impFront.visible = false;
  }
  for (const p of realPools) {
    p.branches.count = p.leaves.count = p.n;
    p.branches.instanceMatrix.needsUpdate = p.leaves.instanceMatrix.needsUpdate = true;
  }
  for (const ch of chunks) ch.group.visible = ch.center.distanceTo(camPos) < FOG_FAR + ch.radius;
}

// ---------- sky ----------
async function loadSky() {
  const tex = await new RGBELoader().loadAsync('hdri/overcast_soil_puresky_1k.hdr');
  tex.mapping = THREE.EquirectangularReflectionMapping;
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromEquirectangular(tex).texture;
  scene.background = tex;
  scene.backgroundIntensity = 1;
  // fog the colour of the sky at the horizon, so distant hills melt into it
  const { data, width, height } = tex.image, c = [0, 0, 0]; let n = 0;
  const f = (h) => THREE.DataUtils.fromHalfFloat(h);
  for (let y = Math.floor(height * 0.47); y < Math.floor(height * 0.5); y++) for (let x = 0; x < width; x += 2) {
    const k = (y * width + x) * 4; c[0] += f(data[k]); c[1] += f(data[k + 1]); c[2] += f(data[k + 2]); n++;
  }
  scene.fog = new THREE.Fog(new THREE.Color(c[0] / n, c[1] / n, c[2] / n), 90, FOG_FAR);
}

// ---------- car ----------
let car = null, carModel = 'mclaren', carColor = 0xe8e8e6;
const COLORS = [['Silver', 0xc9cdd2], ['White', 0xe8e8e6], ['Papaya', 0xff6a00], ['Racing green', 0x0f3d2a], ['Midnight', 0x1b3a86], ['Red', 0xa50d18], ['Black', 0x121314]];
const S = { x: 0, z: 0, y: 0, yaw: 0, speed: 0, steer: 0, idx: 2, pitch: 0, roll: 0, lat: 0, gear: 1, lapStart: 0, half: false, best: null, last: null, running: false, offroad: false };
function makeCar() {
  if (car) scene.remove(car.root);
  const built = buildRealCar({ model: carModel, color: carColor, accent: 0x161616 });
  const root = new THREE.Group(); root.rotation.order = 'YXZ';
  root.add(built.body); for (const w of built.wheels) root.add(w.steer);
  scene.add(root);
  car = { root, ...built };
}
function placeCar(i, keepTime) {
  i = idxW(i);
  S.idx = i; S.x = P[i].x; S.z = P[i].z; S.y = P[i].y; S.yaw = Math.atan2(-T[i].x, -T[i].z);
  S.speed = 0; S.steer = 0; S.pitch = 0; S.roll = 0;
  if (!keepTime) { S.half = false; }
  camInit = false;
}

// ---------- input ----------
const keys = { up: false, down: false, left: false, right: false };
const KEYMAP = { ArrowUp: 'up', KeyW: 'up', ArrowDown: 'down', KeyS: 'down', ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right' };
addEventListener('keydown', (e) => {
  if (KEYMAP[e.code]) { keys[KEYMAP[e.code]] = true; e.preventDefault(); }
  if (state === 'title') return;
  if (e.code === 'KeyC') { camMode = (camMode + 1) % 3; camInit = false; toast(['Chase', 'Far chase', 'Bonnet'][camMode] + ' camera'); }
  if (e.code === 'KeyR' && state === 'race') { placeCar(S.idx, true); toast('Back on track'); }
  if (e.code === 'Escape' || e.code === 'KeyP') setPaused(state !== 'paused');
  if (e.code === 'KeyM') { muted = !muted; snd?.setMuted(muted); toast(muted ? 'Sound off' : 'Sound on'); }
});
addEventListener('keyup', (e) => { if (KEYMAP[e.code]) keys[KEYMAP[e.code]] = false; });
for (const b of document.querySelectorAll('#touch button')) {
  const k = b.dataset.k;
  b.addEventListener('pointerdown', (e) => { keys[k] = true; b.setPointerCapture(e.pointerId); e.preventDefault(); });
  for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) b.addEventListener(ev, () => { keys[k] = false; });
}
let snd = null, muted = false;
function audio() {
  if (!snd) { snd = createAudio(); if (snd) { snd.setMusicLevel(0); snd.setTheme('meadow'); snd.setMuted(muted); } }
  snd?.resume();
}
let toastTimer = 0;
function toast(t) { const el = $('toast'); el.textContent = t; el.style.opacity = 1; clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.style.opacity = 0; }, 1400); }

// ---------- driving ----------
const GEARS = [0, 17, 29, 40, 52, 64, 75, 90];        // top speed of each gear (m/s)
function drive(dt) {
  const i0 = S.idx;
  const thr = keys.up ? 1 : 0, brk = keys.down ? 1 : 0, steerIn = (keys.left ? 1 : 0) - (keys.right ? 1 : 0);
  S.steer += (steerIn - S.steer) * Math.min(1, dt * (steerIn ? 5 : 8));
  const v = S.speed, av = Math.abs(v);
  const onGrass = S.offroad;
  const grip = onGrass ? 6.5 : 15.5;                   // lateral grip (m/s²)
  // longitudinal: engine (falls off with speed), brakes, drag, rolling, hills
  let a = 0;
  if (thr && v >= -0.5) a += 10.5 * Math.max(0, 1 - (v / VMAX) ** 2.2);
  if (brk) a += v > 0.5 ? -17 : -5;                     // brake, then reverse slowly
  if (!thr && !brk) a -= Math.sign(v) * 1.2;
  a -= Math.sign(v) * (0.00042 * v * v + (onGrass ? 4 + 0.05 * av : 0));
  const slope = (P[idxW(i0 + 1)].y - P[idxW(i0 - 1)].y) / (2 * STEP);
  const fwdDot = -Math.sin(S.yaw) * T[i0].x - Math.cos(S.yaw) * T[i0].z;
  a -= 9.81 * slope * fwdDot;
  S.speed = Math.max(-12, v + a * dt);
  if (!thr && !brk && Math.abs(S.speed) < 0.3) S.speed = 0;
  // steering: yaw rate from the wheel angle, capped by the grip
  const kin = av * Math.tan(0.55 / (1 + av / 16)) / 2.7, cap = grip / Math.max(av, 1);
  const yawRate = S.steer * Math.min(kin, cap) * Math.sign(S.speed || 1);
  if (kin > cap && Math.abs(S.steer) > 0.6) S.speed -= Math.sign(S.speed) * Math.min(av, 2.5 * dt * (kin / cap - 1));   // scrub
  S.yaw += yawRate * dt;
  S.x += -Math.sin(S.yaw) * S.speed * dt; S.z += -Math.cos(S.yaw) * S.speed * dt;
  // where on the circuit
  S.idx = nearestIdx(S.x, S.z, S.idx, 12);
  const i = S.idx;
  S.lat = lateralOf(S.x, S.z, i);
  S.offroad = Math.abs(S.lat) > HW + 0.4;
  // Armco
  const lim = ARM - 1.05;
  if (Math.abs(S.lat) > lim) {
    const sgn = Math.sign(S.lat), push = Math.abs(S.lat) - lim;
    S.x -= R[i].x * push * sgn; S.z -= R[i].z * push * sgn;
    const ty = Math.atan2(-T[i].x, -T[i].z);
    let dy = Math.atan2(Math.sin(S.yaw - ty), Math.cos(S.yaw - ty));
    const back = Math.abs(dy) > Math.PI / 2;
    const into = Math.abs(Math.sin(dy)) * Math.abs(S.speed);
    if (into > 3) { audio(); snd?.sfx?.bonk?.(); }
    S.speed *= Math.max(0.35, 1 - Math.abs(Math.sin(dy)) * 0.9 * dt * 12);
    const target = back ? (dy > 0 ? Math.PI : -Math.PI) : 0;
    dy += (target - dy) * 0.25;
    S.yaw = ty + dy;
    S.lat = sgn * lim;
  }
  S.y = roadY(S.x, S.z, i) - (S.offroad ? Math.min(0.12, (Math.abs(S.lat) - HW) * 0.018) : 0);
  // laps: the line is centreline point 0
  if (i > N * 0.45 && i < N * 0.55) S.half = true;
  if (S.running && S.half && i0 > N - 60 && i < 60) lapDone();
  // gears (for the sound and the dashboard)
  const g = Math.max(1, GEARS.findIndex((top) => top > av));
  if (g !== -1) S.gear = Math.min(7, g > S.gear ? g : (av < GEARS[S.gear - 1] * 0.92 ? g : S.gear));
  // body pitch and roll
  const wantPitch = Math.atan(slope * fwdDot) - THREE.MathUtils.clamp(a * 0.003, -0.03, 0.03);
  S.pitch += (wantPitch - S.pitch) * Math.min(1, dt * 8);
  S.roll += (THREE.MathUtils.clamp(-yawRate * av * 0.0025, -0.05, 0.05) - S.roll) * Math.min(1, dt * 6);
}
function lapDone() {
  const t = (performance.now() - S.lapStart) / 1000;
  S.last = t; S.half = false; S.lapStart = performance.now();
  const best = S.best == null || t < S.best;
  if (best) { S.best = t; try { localStorage.setItem('ring.best.' + carModel, String(t)); } catch {} }
  toast(`Lap ${fmt(t)}${best ? ' — best!' : ''}`);
}
const fmt = (t) => { const m = Math.floor(t / 60), s = t - m * 60; return `${m}:${s.toFixed(3).padStart(6, '0')}`; };

// ---------- camera ----------
let camMode = 0, camInit = false;
try { camMode = Math.min(2, +localStorage.getItem('ring.cam') || 0); } catch {}
const camPos = new THREE.Vector3(), camLook = new THREE.Vector3();
let camYaw = 0;
function updateCamera(dt) {
  const fwd = new THREE.Vector3(-Math.sin(S.yaw), 0, -Math.cos(S.yaw));
  if (!camInit) { camYaw = S.yaw; camInit = true; }
  let dy = Math.atan2(Math.sin(S.yaw - camYaw), Math.cos(S.yaw - camYaw));
  camYaw += dy * Math.min(1, dt * (camMode === 2 ? 30 : 7));
  const cf = new THREE.Vector3(-Math.sin(camYaw), 0, -Math.cos(camYaw));
  const av = Math.abs(S.speed);
  if (camMode === 2) {
    const len = MODELS[carModel].length;
    camPos.set(S.x, S.y + 1.12, S.z).addScaledVector(fwd, len * 0.05);
    camLook.copy(camPos).addScaledVector(fwd, 20); camLook.y += Math.tan(S.pitch) * 20 - 0.6;
    camera.fov = 68;
  } else {
    const back = camMode === 1 ? 9.5 : 6.4, high = camMode === 1 ? 3.0 : 1.75;
    camPos.set(S.x, 0, S.z).addScaledVector(cf, -back);
    const ci = nearestIdx(camPos.x, camPos.z, S.idx, 6);
    const ground = Math.max(roadY(camPos.x, camPos.z, ci), Math.abs(lateralOf(camPos.x, camPos.z, ci)) > ARM ? terrainH(camPos.x, camPos.z) : -1e9);
    camPos.y = Math.max(S.y + high, ground + 0.8);
    camLook.set(S.x, S.y + 1.0, S.z).addScaledVector(cf, 4);
    camera.fov = 60 + Math.min(12, av * 0.12);
  }
  camera.position.copy(camPos);
  if (av > 50 && camMode !== 2) camera.position.addScaledVector(new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, 0), (av - 50) * 0.0012);
  camera.lookAt(camLook);
  camera.updateProjectionMatrix();
}

// ---------- HUD ----------
let mapPath, mapXf;
function setupMap() {
  const cv = $('map'), W = cv.width, H = cv.height;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const p of P) { minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z); }
  const s = Math.min((W - 16) / (maxX - minX), (H - 16) / (maxZ - minZ));
  mapXf = (x, z) => [W / 2 + (x - (minX + maxX) / 2) * s, H / 2 + (z - (minZ + maxZ) / 2) * s];
  mapPath = new Path2D();
  P.forEach((p, i) => { const [x, y] = mapXf(p.x, p.z); if (i) mapPath.lineTo(x, y); else mapPath.moveTo(x, y); });
  mapPath.closePath();
}
function drawHud() {
  const g = $('map').getContext('2d');
  g.clearRect(0, 0, 999, 999);
  g.lineJoin = 'round';
  g.strokeStyle = '#ffffff55'; g.lineWidth = 5; g.stroke(mapPath);
  g.strokeStyle = '#e9edf1'; g.lineWidth = 2; g.stroke(mapPath);
  const [sx, sy] = mapXf(P[0].x, P[0].z); g.fillStyle = '#fff'; g.fillRect(sx - 1, sy - 5, 3, 10);
  const [cx, cy] = mapXf(S.x, S.z);
  g.fillStyle = '#ff3a2a'; g.beginPath(); g.arc(cx, cy, 5, 0, Math.PI * 2); g.fill();
  g.strokeStyle = '#000a'; g.lineWidth = 1.5; g.stroke();
  const d = S.idx * STEP;
  let name = SECTIONS[0][1];
  for (const [s, n] of SECTIONS) if (s <= d) name = n;
  $('cornerName').textContent = name;
  $('elev').textContent = `${Math.round(S.y + TER.base)} m above sea level`;
  $('kmh').textContent = Math.round(Math.abs(S.speed) * 3.6);
  $('gear').textContent = S.speed < -0.5 ? 'R' : Math.abs(S.speed) < 0.5 && !keys.up ? 'N' : `${S.gear}`;
  $('lapTime').textContent = S.running ? fmt((performance.now() - S.lapStart) / 1000) : '0:00.000';
  $('lastBest').textContent = `Last ${S.last ? fmt(S.last) : '—'} · Best ${S.best ? fmt(S.best) : '—'}`;
  $('dist').textContent = `${(d / 1000).toFixed(1)} / ${(LEN / 1000).toFixed(1)} km`;
}

// ---------- game states ----------
let state = 'loading', countT = 0, pausedAt = 0;
function setPaused(p) {
  if (p && state === 'race') { state = 'paused'; pausedAt = performance.now(); $('pause').hidden = false; snd?.pause(true); }
  else if (!p && state === 'paused') { state = 'race'; S.lapStart += performance.now() - pausedAt; $('pause').hidden = true; snd?.pause(false); }
}
function startLap() {
  audio();
  $('title').hidden = true; $('hud').hidden = false; $('touch').hidden = !matchMedia('(pointer: coarse)').matches;
  makeCar(); placeCar(4);
  try { const b = +localStorage.getItem('ring.best.' + carModel); S.best = b > 0 ? b : null; } catch {}
  S.last = null; S.running = false;
  state = 'count'; countT = 3.2;
  updateForest(new THREE.Vector3(S.x, S.y, S.z), true);
}
function showTitle() {
  state = 'title'; $('title').hidden = false; $('hud').hidden = true; $('touch').hidden = true; $('pause').hidden = true;
  if (!car) makeCar();
  placeCar(4);
}
function buildMenu(models) {
  const carsEl = $('cars'), colEl = $('colors'), gfxEl = $('gfx');
  const NAMES = { mclaren: 'Mid-engine supercar', gtr: 'Twin-turbo GT' };
  const sel = (el, b) => { for (const x of el.children) x.classList.toggle('on', x === b); };
  for (const m of models) {
    const b = document.createElement('button'); b.textContent = NAMES[m] || m;
    b.onclick = () => { carModel = m; sel(carsEl, b); makeCar(); placeCar(4); };
    carsEl.append(b); if (m === carModel) b.classList.add('on');
  }
  for (const [n, c] of COLORS) {
    const b = document.createElement('button'); b.textContent = n;
    b.style.borderLeft = `14px solid #${c.toString(16).padStart(6, '0')}`;
    b.onclick = () => { carColor = c; sel(colEl, b); car.paint.color.setHex(c); };
    colEl.append(b); if (c === carColor) b.classList.add('on');
  }
  ['Low', 'Medium', 'High'].forEach((n, q) => {
    const b = document.createElement('button'); b.textContent = n;
    b.onclick = () => { quality = q; post.setQuality(q); sel(gfxEl, b); try { localStorage.setItem('kart.gfx', String(q)); } catch {} };
    gfxEl.append(b); if (q === quality) b.classList.add('on');
  });
  $('start').onclick = startLap;
  $('back').onclick = () => { location.href = 'index.html'; };
  $('resume').onclick = () => setPaused(false);
  $('restart').onclick = () => { $('pause').hidden = true; snd?.pause(false); startLap(); };
  $('menu').onclick = () => { snd?.pause(false); showTitle(); };
}

// ---------- main loop ----------
let last = performance.now(), titleT = 0;
function loop(now) {
  requestAnimationFrame(loop);
  const dt = Math.min(0.05, (now - last) / 1000); last = now;
  if (state === 'race') drive(dt);
  if (state === 'count') {
    countT -= dt;
    $('msg').textContent = countT > 0.2 ? String(Math.ceil(countT - 0.2)) : 'GO';
    if (countT <= 0.2 && !S.running) { S.running = true; S.lapStart = performance.now(); state = 'race'; setTimeout(() => { $('msg').textContent = ''; }, 700); }
  }
  // car pose
  if (car) {
    car.root.position.set(S.x, S.y, S.z);
    car.root.rotation.set(S.pitch, S.yaw, S.roll);
    for (const w of car.wheels) { w.spin.rotation.x -= (S.speed / 0.34) * dt; if (w.front) w.steer.rotation.y = S.steer * 0.42 / (1 + Math.abs(S.speed) / 25); }
    car.tail.emissiveIntensity = keys.down && state === 'race' ? 14 : 4;
  }
  if (state === 'title') {          // slow orbit around the car on the grid
    titleT += dt;
    const a = titleT * 0.12;
    camera.position.set(S.x + Math.cos(a) * 7.5, S.y + 1.6, S.z + Math.sin(a) * 7.5);
    camera.lookAt(S.x, S.y + 0.7, S.z); camera.fov = 50; camera.updateProjectionMatrix();
  } else updateCamera(dt);
  sun.position.set(S.x, S.y, S.z).addScaledVector(SUN_DIR, 200); sun.target.position.set(S.x, S.y, S.z);
  updateForest(camera.position);
  updateTrees(now / 1000);
  if (state !== 'title' && state !== 'loading') drawHud();
  const av = Math.abs(S.speed), g = S.gear, lo = (GEARS[g - 1] || 0) * 0.55, hi = GEARS[g] || VMAX;
  const rev = THREE.MathUtils.clamp((av - lo) / (hi - lo), 0, 1);
  snd?.update(state === 'race' || state === 'count' ? { speed: 8 + rev * 30 + (keys.up ? 2 : 0), steer: S.steer * (av > 30 ? 1 : 0.3), offroad: S.offroad && av > 2, active: true } : {});
  post.render();
}

// ---------- start ----------
(async () => {
  try {
    await loadData();
    buildBuckets(); computeReach();
    const [models] = await Promise.all([loadRealCars(), loadPhotoTex(), loadSky()]);
    if (!models.length) throw new Error('no car models loaded');
    carModel = models.includes(carModel) ? carModel : models[0];
    buildCircuit();
    const nodes = buildTerrain();
    bakeImpostors();
    const trees = plantForest(nodes);
    console.log(`Nordschleife: ${(LEN / 1000).toFixed(2)} km, ${N} points, ${trees} trees`);
    setupMap();
    buildMenu(models);
    showTitle();
    $('loading').hidden = true;
    requestAnimationFrame(loop);
  } catch (e) {
    console.error(e);
    $('loading').textContent = 'Could not load the circuit: ' + e.message;
  }
})();
