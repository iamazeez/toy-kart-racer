// Procedural landscape: terrain with hills and mountains, trees, pines, palms, bushes, rocks, grass, clouds.
import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { fbm, vnoise, fbm3, vnoise3, rng, sstep, groundTex } from './gfx.js';

const lin = (hex) => new THREE.Color(hex);          // THREE.Color stores linear values
const tmpC = new THREE.Color();

// ---------- terrain ----------
// Flat near the track (where cars drive), rolling hills further out, mountains on the horizon.
export function buildTerrain({ P, mid, look }) {
  const size = 2200, seg = 230, G = 120, cell = size / G, x0 = mid.x - size / 2, z0 = mid.z - size / 2;
  // distance-to-track grid
  const dist = new Float32Array((G + 1) * (G + 1));
  const pts = P.filter((_, i) => i % 5 === 0);
  for (let j = 0; j <= G; j++) for (let i = 0; i <= G; i++) {
    const x = x0 + i * cell, z = z0 + j * cell; let best = Infinity;
    for (const p of pts) { const d = (p.x - x) ** 2 + (p.z - z) ** 2; if (d < best) best = d; }
    dist[j * (G + 1) + i] = Math.sqrt(best);
  }
  const distAt = (x, z) => {
    const fx = Math.min(G - 1e-3, Math.max(0, (x - x0) / cell)), fz = Math.min(G - 1e-3, Math.max(0, (z - z0) / cell));
    const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j, W = G + 1;
    const a = dist[j * W + i], b = dist[j * W + i + 1], c = dist[(j + 1) * W + i], d = dist[(j + 1) * W + i + 1];
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  };
  const { hills = 0, hillScale = 160, mountains = 0, mtnScale = 260, flat = 34, seed = 1 } = look;
  const ridged = (x, z) => {
    let s = 0, amp = 0.5, f = 1, norm = 0;
    for (let o = 0; o < 5; o++) { const n = 1 - Math.abs(2 * vnoise(x * f, z * f, seed + 90 + o) - 1); s += amp * n * n; norm += amp; amp *= 0.5; f *= 2.03; }
    return s / norm;
  };
  const heightAt = (x, z) => {
    const d = distAt(x, z);
    const s1 = sstep(flat, flat + 80, d), s2 = sstep(170, 480, d);
    let h = 0;
    if (hills) h += hills * Math.max(0, fbm(x / hillScale, z / hillScale, 4, seed) - 0.3) * 1.6 * s1;
    if (mountains) h += mountains * ridged(x / mtnScale, z / mtnScale) * s2;
    return h - 0.03;
  };

  const geo = new THREE.PlaneGeometry(size, size, seg, seg);
  geo.rotateX(-Math.PI / 2); geo.translate(mid.x, 0, mid.z);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) pos.setY(i, heightAt(pos.getX(i), pos.getZ(i)));
  geo.computeVertexNormals();
  const nrm = geo.attributes.normal, col = new Float32Array(pos.count * 3), texw = new Float32Array(pos.count);
  const rockC = lin(look.rock || 0x6f6a63), snowC = lin(0xf3f7ff);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i), ny = nrm.getY(i);
    const macro = fbm(x / 70, z / 70, 3, seed + 5);
    let w = 1;
    tmpC.setRGB(0.86 + macro * 0.28, 0.86 + macro * 0.28, 0.86 + macro * 0.28);       // break up tiling
    if (look.tint) tmpC.lerp(lin(look.tint), sstep(0.55, 0.8, fbm(x / 140, z / 140, 3, seed + 6)) * 0.5);
    const steep = sstep(0.9, 0.72, ny);
    if (steep > 0) { tmpC.lerp(rockC.clone().multiplyScalar(0.8 + macro * 0.4), steep); w *= 1 - steep; }
    if (look.snowLine != null) {
      const snow = sstep(look.snowLine, look.snowLine + 25, y + (fbm(x / 30, z / 30, 3, seed + 7) - 0.5) * 30) * sstep(0.6, 0.8, ny);
      if (snow > 0) { tmpC.lerp(snowC, snow); w *= 1 - snow; }
    }
    col[i * 3] = tmpC.r; col[i * 3 + 1] = tmpC.g; col[i * 3 + 2] = tmpC.b; texw[i] = w;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setAttribute('texw', new THREE.BufferAttribute(texw, 1));
  const rep = size / (look.tile || 7), tex = {};
  for (const k of ['map', 'normalMap', 'roughnessMap']) { tex[k] = look.tex[k].clone(); tex[k].needsUpdate = true; tex[k].repeat.set(rep, rep); }
  const mat = new THREE.MeshStandardMaterial({ ...tex, vertexColors: true, roughness: 1, normalScale: new THREE.Vector2(0.9, 0.9) });
  mat.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute float texw;\nvarying float vTexW;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvTexW = texw;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vTexW;')
      .replace('#include <map_fragment>', `#ifdef USE_MAP
        vec4 sampledDiffuseColor = texture2D( map, vMapUv );
        diffuseColor.rgb *= mix( vec3( 0.55 ), sampledDiffuseColor.rgb, vTexW ) / mix( 0.55, 1.0, vTexW );
      #endif`);
  };
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  return { mesh, heightAt, distAt };
}

// ---------- vegetation helpers ----------
function blob(radius, detail, center, seed, amt = 0.28) {
  const g0 = new THREE.IcosahedronGeometry(radius, detail);
  g0.deleteAttribute('normal'); g0.deleteAttribute('uv');
  const g = mergeVertices(g0); g0.dispose();
  const p = g.attributes.position, v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const wx = v.x + center.x, wy = v.y + center.y, wz = v.z + center.z;
    const k = 1 + amt * (fbm3(wx * 0.7, wy * 0.7, wz * 0.7, 3, seed) - 0.5) * 2 + 0.09 * (vnoise3(wx * 3.2, wy * 3.2, wz * 3.2, seed + 7) - 0.5) * 2;
    v.multiplyScalar(k);
    if (v.y < -radius * 0.25) v.y = -radius * 0.25 + (v.y + radius * 0.25) * 0.6;   // flatter underside
    p.setXYZ(i, v.x + center.x, v.y + center.y, v.z + center.z);
  }
  return g;
}
function paint(g, fn) {
  g.computeVertexNormals();
  const p = g.attributes.position, n = g.attributes.normal, c = new Float32Array(p.count * 3), v = new THREE.Vector3(), nn = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i); nn.fromBufferAttribute(n, i);
    fn(v, nn, tmpC); c[i * 3] = tmpC.r; c[i * 3 + 1] = tmpC.g; c[i * 3 + 2] = tmpC.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(c, 3));
  // cheap box-projected UVs for the detail normal map
  const uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i); nn.fromBufferAttribute(n, i);
    const ax = Math.abs(nn.x), ay = Math.abs(nn.y), az = Math.abs(nn.z);
    const [a, b] = ay > ax && ay > az ? [v.x, v.z] : ax > az ? [v.z, v.y] : [v.x, v.y];
    uv[i * 2] = a * 0.8; uv[i * 2 + 1] = b * 0.8;
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return g;
}
function cylinder(r0, r1, h, seg, hseg, bend, seed) {
  const g = new THREE.CylinderGeometry(r1, r0, h, seg, hseg, true);
  g.translate(0, h / 2, 0);
  const p = g.attributes.position, v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const t = v.y / h;
    v.x += Math.sin(t * 2.2 + seed) * bend * t; v.z += Math.cos(t * 1.7 + seed * 2) * bend * t;
    const k = 1 + 0.12 * (vnoise3(v.x * 4, v.y * 2, v.z * 4, seed) - 0.5);
    v.x *= k; v.z *= k;
    p.setXYZ(i, v.x, v.y, v.z);
  }
  g.deleteAttribute('uv'); g.deleteAttribute('normal');
  return g;
}

const leafBump = () => groundTex.bump('leaf', 12, 12);
const barkBump = () => groundTex.bump('bark', 4, 24);
let mats = null;
function materials() {
  if (mats) return mats;
  mats = {
    leaf: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.82, normalMap: leafBump().normalMap, normalScale: new THREE.Vector2(1.4, 1.4) }),
    leaf2: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, side: THREE.DoubleSide, normalMap: leafBump().normalMap, normalScale: new THREE.Vector2(1.0, 1.0) }),
    bark: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, normalMap: barkBump().normalMap, normalScale: new THREE.Vector2(1.5, 1.5) }),
    rock: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, normalMap: groundTex.bump('rock', 6, 6).normalMap, normalScale: new THREE.Vector2(1.6, 1.6) }),
  };
  return mats;
}

const VARIANTS = 4;
const cache = new Map();
function variant(kind, style, k, build) {
  const key = `${kind}:${JSON.stringify(style)}:${k}`;
  if (!cache.has(key)) cache.set(key, build(rng(k * 7919 + kind.length * 131 + 17)));
  return cache.get(key);
}
function group(parts) {
  const grp = new THREE.Group();
  for (const [geo, mat] of parts) { const m = new THREE.Mesh(geo, mat); m.castShadow = true; m.receiveShadow = true; grp.add(m); }
  return grp;
}

// broadleaf tree. style.leaves = [hex, hex] palette
function treeParts(r, style) {
  const h = 2.8 + r() * 1.4, seed = Math.floor(r() * 1000);
  const woodParts = [cylinder(0.32, 0.15, h + 0.6, 10, 6, 0.25, seed)];
  const centers = [new THREE.Vector3(0, h + 1.6, 0)];
  const nb = 4 + Math.floor(r() * 3);
  for (let i = 0; i < nb; i++) {
    const a = (i / nb) * Math.PI * 2 + r() * 0.6, d = 1.3 + r() * 0.6;
    centers.push(new THREE.Vector3(Math.cos(a) * d, h + 0.6 + r() * 1.2, Math.sin(a) * d));
    const br = cylinder(0.1, 0.04, 1.7, 6, 3, 0.1, seed + i);
    br.rotateZ(-0.9); br.rotateY(-a); br.translate(0, h * 0.75, 0);
    woodParts.push(br);
  }
  centers.push(new THREE.Vector3((r() - 0.5) * 0.6, h + 2.6, (r() - 0.5) * 0.6));
  const leaves = mergeGeometries(centers.map((c, i) => blob(i === 0 ? 1.9 : 1.15 + r() * 0.45, i === 0 ? 3 : 2, c, seed + i * 3)));
  const pal = style.leaves.map(lin), cy = h + 1.4;
  paint(leaves, (v, n, c) => {
    const vary = fbm3(v.x * 0.8, v.y * 0.8, v.z * 0.8, 2, seed + 50);
    c.copy(pal[0]).lerp(pal[1], sstep(0.35, 0.7, vary));
    const ao = 0.45 + 0.55 * sstep(-2.2, 1.6, v.y - cy) * (0.6 + 0.4 * Math.max(0, n.y * 0.5 + 0.5));
    c.multiplyScalar(ao * (0.9 + vnoise3(v.x * 5, v.y * 5, v.z * 5, seed) * 0.2));
  });
  const wood = mergeGeometries(woodParts);
  const barkC = lin(style.bark || 0x5a4232);
  paint(wood, (v, n, c) => c.copy(barkC).multiplyScalar(0.7 + vnoise3(v.x * 6, v.y * 1.5, v.z * 6, seed) * 0.5));
  return [[wood, materials().bark], [leaves, materials().leaf]];
}
function pineParts(r, style) {
  const h = 7 + r() * 3.5, seed = Math.floor(r() * 1000), L = 8;
  const trunk = cylinder(0.26, 0.08, h, 8, 4, 0.05, seed);
  const barkC = lin(0x4a3527);
  paint(trunk, (v, n, c) => c.copy(barkC).multiplyScalar(0.7 + vnoise3(v.x * 6, v.y * 1.5, v.z * 6, seed) * 0.5));
  const layers = [];
  for (let k = 0; k < L; k++) {
    const t = k / L, y0 = h * 0.16 + t * h * 0.74, rad = (1 - t) ** 0.85 * 2.6 + 0.35, hh = (h * 0.8 / L) * 1.9;
    const cone = new THREE.ConeGeometry(rad, hh, 14, 2, true);
    cone.deleteAttribute('uv'); cone.deleteAttribute('normal');
    const g = mergeVertices(cone); cone.dispose();
    const p = g.attributes.position, v = new THREE.Vector3(), rot = r() * 6;
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i);
      const ang = Math.atan2(v.z, v.x) + rot, bottom = sstep(0, -hh / 2, v.y);
      const jag = vnoise(ang * 3 + k * 10, 0, seed + k) - 0.5;
      const k1 = 1 + jag * 0.5 * bottom + (vnoise3(v.x * 2, v.y * 2, v.z * 2, seed) - 0.5) * 0.15;
      v.x *= k1; v.z *= k1; v.y -= bottom * (0.25 + Math.abs(jag) * 0.6);
      p.setXYZ(i, v.x, v.y + y0 + hh / 2, v.z);
    }
    layers.push(g);
  }
  const foliage = mergeGeometries(layers);
  const pal = (style.leaves || [0x1d4a2c, 0x2f6a3a]).map(lin), snow = style.snow, snowC = lin(0xf4f8ff);
  paint(foliage, (v, n, c) => {
    c.copy(pal[0]).lerp(pal[1], vnoise3(v.x * 1.5, v.y * 1.5, v.z * 1.5, seed));
    c.multiplyScalar(0.55 + 0.45 * Math.max(0, n.y * 0.6 + 0.4));
    if (snow) c.lerp(snowC, sstep(0.25, 0.6, n.y) * (0.7 + 0.3 * vnoise3(v.x * 3, v.y * 3, v.z * 3, seed + 1)));
  });
  return [[trunk, materials().bark], [foliage, materials().leaf2]];
}
function bushParts(r, style) {
  const seed = Math.floor(r() * 1000), n = 3 + Math.floor(r() * 3), parts = [];
  for (let i = 0; i < n; i++) {
    const a = r() * 6.28, d = i ? 0.5 + r() * 0.5 : 0;
    parts.push(blob(0.7 + r() * 0.45, 2, new THREE.Vector3(Math.cos(a) * d, 0.55 + r() * 0.2, Math.sin(a) * d), seed + i));
  }
  const g = mergeGeometries(parts), pal = (style.leaves || [0x2f5f24, 0x5c8a2e]).map(lin);
  paint(g, (v, nn, c) => {
    c.copy(pal[0]).lerp(pal[1], vnoise3(v.x * 2, v.y * 2, v.z * 2, seed));
    c.multiplyScalar(0.45 + 0.55 * sstep(0, 1.3, v.y));
  });
  return [[g, materials().leaf]];
}
function rockParts(r, style) {
  const seed = Math.floor(r() * 1000);
  const g0 = new THREE.IcosahedronGeometry(1, 3); g0.deleteAttribute('uv'); g0.deleteAttribute('normal');
  const g = mergeVertices(g0); g0.dispose();
  const p = g.attributes.position, v = new THREE.Vector3(), sx = 0.9 + r() * 0.5, sz = 0.8 + r() * 0.5;
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    let k = 1 + (fbm3(v.x * 1.2, v.y * 1.2, v.z * 1.2, 4, seed) - 0.5) * 0.9;
    const facet = Math.abs(vnoise3(v.x * 2.5, v.y * 2.5, v.z * 2.5, seed + 3) - 0.5);   // chipped faces
    k -= facet * 0.25;
    v.multiplyScalar(k); v.x *= sx; v.z *= sz; v.y *= 0.62;
    if (v.y < -0.15) v.y = -0.15 + (v.y + 0.15) * 0.3;
    p.setXYZ(i, v.x, v.y + 0.2, v.z);
  }
  const base = lin(style.rock || 0x8a857c), top = style.top != null ? lin(style.top) : null;
  paint(g, (vv, n, c) => {
    c.copy(base).multiplyScalar(0.6 + fbm3(vv.x * 3, vv.y * 3, vv.z * 3, 3, seed + 9) * 0.7);
    if (top) c.lerp(top, sstep(0.45, 0.8, n.y) * (0.6 + 0.4 * vnoise3(vv.x * 4, vv.y * 4, vv.z * 4, seed)));
  });
  return [[g, materials().rock]];
}
function palmParts(r) {
  const seed = Math.floor(r() * 1000), h = 6 + r() * 2.5, lean = 0.8 + r() * 1.6;
  const curve = new THREE.CatmullRomCurve3([new THREE.Vector3(0, 0, 0), new THREE.Vector3(lean * 0.25, h * 0.35, 0), new THREE.Vector3(lean * 0.65, h * 0.7, 0), new THREE.Vector3(lean, h, 0)]);
  const segs = 30, radial = 10, pos = [], idx = [], cols = [];
  const ringC = lin(0x8a6a48), darkC = lin(0x5a4430);
  const frames = curve.computeFrenetFrames(segs, false);
  for (let i = 0; i <= segs; i++) {
    const t = i / segs, c = curve.getPoint(t), N = frames.normals[i], B = frames.binormals[i];
    const rad = 0.27 * (1 - t * 0.35) * (1 + (i % 2) * 0.07) + (i < 2 ? 0.08 : 0);
    for (let j = 0; j <= radial; j++) {
      const a = (j / radial) * Math.PI * 2;
      pos.push(c.x + (N.x * Math.cos(a) + B.x * Math.sin(a)) * rad, c.y + (N.y * Math.cos(a) + B.y * Math.sin(a)) * rad, c.z + (N.z * Math.cos(a) + B.z * Math.sin(a)) * rad);
      tmpC.copy(i % 2 ? ringC : darkC).multiplyScalar(0.8 + hashish(i, j) * 0.3); cols.push(tmpC.r, tmpC.g, tmpC.b);
      if (i < segs && j < radial) { const k = i * (radial + 1) + j; idx.push(k, k + radial + 1, k + 1, k + 1, k + radial + 1, k + radial + 2); }
    }
  }
  const trunk = new THREE.BufferGeometry();
  trunk.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  trunk.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
  trunk.setIndex(idx); trunk.computeVertexNormals();
  // fronds: a drooping spine with long leaflets on both sides
  const top = curve.getPoint(1), fp = [], fc = [], green = lin(0x3f8a32), tip = lin(0x9bb04a), spineC = lin(0x6b7a2c);
  const nf = 11;
  for (let f = 0; f < nf; f++) {
    const a = (f / nf) * Math.PI * 2 + r() * 0.4, len = 3.4 + r() * 1.0, lift = 0.35 + r() * 0.5, droop = 1.6 + r() * 0.8;
    const dir = new THREE.Vector3(Math.cos(a), 0, Math.sin(a)), side = new THREE.Vector3(-dir.z, 0, dir.x);
    const at = (s) => new THREE.Vector3().copy(top).addScaledVector(dir, s * len).setY(top.y + Math.sin(lift) * s * len - droop * s * s * len * 0.45);
    const n = 22;
    for (let k = 1; k < n; k++) {
      const s0 = k / n, s1 = (k + 0.8) / n, p0 = at(s0), p1 = at(Math.min(1, s1));
      const ll = 0.95 * Math.sin(Math.PI * Math.min(1, s0 * 1.05)) + 0.15;
      for (const sd of [-1, 1]) {
        const tipP = p0.clone().addScaledVector(side, sd * ll).addScaledVector(dir, 0.25).setY(p0.y - ll * 0.55);
        fp.push(p0.x, p0.y, p0.z, p1.x, p1.y, p1.z, tipP.x, tipP.y, tipP.z);
        tmpC.copy(green).lerp(tip, s0 * 0.7); const c0 = [tmpC.r, tmpC.g, tmpC.b];
        tmpC.copy(green).lerp(tip, Math.min(1, s0 * 0.7 + 0.3));
        fc.push(...c0, ...c0, tmpC.r, tmpC.g, tmpC.b);
      }
      fp.push(p0.x, p0.y + 0.03, p0.z, p1.x, p1.y + 0.03, p1.z, p0.x, p0.y - 0.03, p0.z);
      fc.push(spineC.r, spineC.g, spineC.b, spineC.r, spineC.g, spineC.b, spineC.r, spineC.g, spineC.b);
    }
  }
  const fronds = new THREE.BufferGeometry();
  fronds.setAttribute('position', new THREE.Float32BufferAttribute(fp, 3));
  fronds.setAttribute('color', new THREE.Float32BufferAttribute(fc, 3));
  fronds.computeVertexNormals();
  fronds.setAttribute('uv', new THREE.Float32BufferAttribute(fp.map((q, i) => (i % 3 === 1 ? null : q * 0.8)).filter((q) => q !== null), 2));
  const nuts = mergeGeometries([0, 1, 2].map((i) => { const s = new THREE.SphereGeometry(0.17, 10, 8); s.translate(top.x + Math.cos(i * 2.1) * 0.25, top.y - 0.25, top.z + Math.sin(i * 2.1) * 0.25); return s; }));
  paint(nuts, (v, n, c) => c.setHex(0x4a3420));
  paint(trunk, (v, n, c) => c.copy(ringC).multiplyScalar(0.65 + 0.45 * vnoise3(v.x * 3, v.y * 6, v.z * 3, seed)));
  return [[trunk, materials().bark], [fronds, materials().leaf2], [nuts, materials().bark]];
}
const hashish = (i, j) => (Math.sin(i * 12.9898 + j * 78.233) * 43758.5453) % 1 * 0.5 + 0.5;

const BUILDERS = { tree: treeParts, pine: pineParts, bush: bushParts, rock: rockParts, palm: palmParts };
// A new instance (shared geometry) of a generated plant or rock.
export function makeNature(kind, style, pick) {
  const k = Math.floor(pick * VARIANTS);
  const parts = variant(kind, style, k, (r) => BUILDERS[kind](r, style));
  return group(parts);
}

// ---------- grass ----------
let tuftGeo = null;
function grassTuft() {
  if (tuftGeo) return tuftGeo;
  const pos = [], col = [], nrm = [], idx = [], r = rng(99);
  for (let b = 0; b < 12; b++) {
    const a = r() * Math.PI * 2, d = r() * 0.22, h = 0.16 + r() * 0.22, w = 0.022 + r() * 0.018, lean = (r() - 0.5) * 0.9;
    const bx = Math.cos(a) * d, bz = Math.sin(a) * d, fa = r() * Math.PI, fx = Math.cos(fa), fz = Math.sin(fa);
    const base = pos.length / 3;
    for (let s = 0; s <= 2; s++) {
      const t = s / 2, ww = w * (1 - t * 0.9), y = h * t, off = lean * t * t * h;
      for (const sd of [-1, 1]) {
        pos.push(bx + fx * ww * sd + Math.cos(a) * off, y, bz + fz * ww * sd + Math.sin(a) * off);
        const k = 0.62 + 0.45 * t; col.push(k, k, k); nrm.push(0, 1, 0);
      }
      if (s < 2) { const k = base + s * 2; idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setIndex(idx);
  return (tuftGeo = g);
}
export const windUniform = { value: 0 };
export function grassField({ count, place, colors }) {
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 0.9 });
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = windUniform;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform float uTime;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vec4 ip = instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        float sway = sin(uTime * 1.8 + ip.x * 0.13 + ip.z * 0.09) * 0.5 + sin(uTime * 3.1 + ip.x * 0.4) * 0.2;
        transformed.x += sway * position.y * 0.35; transformed.z += cos(uTime * 1.3 + ip.z * 0.15) * position.y * 0.12;`);
  };
  const mesh = new THREE.InstancedMesh(grassTuft(), mat, count);
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
  const pal = colors.map(lin);
  let n = 0;
  for (let tries = 0; n < count && tries < count * 3; tries++) {
    const at = place(); if (!at) continue;
    p.set(at.x, at.y, at.z); q.setFromAxisAngle(up, Math.random() * 6.28);
    const k = 0.8 + Math.random() * 0.7; s.set(k, k * (0.7 + Math.random() * 0.6), k);
    mesh.setMatrixAt(n, m4.compose(p, q, s));
    tmpC.copy(pal[Math.floor(Math.random() * pal.length)]).multiplyScalar(0.85 + Math.random() * 0.3);
    mesh.setColorAt(n, tmpC);
    n++;
  }
  mesh.count = n;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  return mesh;
}

// ---------- clouds (soft sprites) ----------
function cloudTexture(seed) {
  const r = rng(seed), c = document.createElement('canvas'); c.width = 512; c.height = 256;
  const g = c.getContext('2d');
  for (let i = 0; i < 70; i++) {
    const x = 256 + (r() + r() + r() - 1.5) * 260, y = 150 - r() ** 1.5 * 100, rad = 30 + r() * 60 * (1 - Math.abs(x - 256) / 400);
    const gr = g.createRadialGradient(x, y, 0, x, y, rad);
    gr.addColorStop(0, 'rgba(255,255,255,0.55)'); gr.addColorStop(0.6, 'rgba(255,255,255,0.25)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr; g.beginPath(); g.arc(x, y, rad, 0, 7); g.fill();
  }
  g.globalCompositeOperation = 'source-atop';           // shade the underside
  const sh = g.createLinearGradient(0, 60, 0, 220);
  sh.addColorStop(0, 'rgba(255,255,255,0)'); sh.addColorStop(1, 'rgba(110,120,140,0.55)');
  g.fillStyle = sh; g.fillRect(0, 0, 512, 256);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
export function makeClouds(scene, count = 16) {
  const texs = [1, 2, 3].map(cloudTexture);
  const mats = texs.map((map) => new THREE.SpriteMaterial({ map, transparent: true, depthWrite: false, fog: false }));
  const list = [];
  for (let i = 0; i < count; i++) {
    const s = new THREE.Sprite(mats[i % mats.length]);
    const a = Math.random() * Math.PI * 2, d = 350 + Math.random() * 500, w = 160 + Math.random() * 180;
    s.position.set(60 + Math.cos(a) * d, 110 + Math.random() * 90, 10 + Math.sin(a) * d);
    s.scale.set(w, w * 0.45, 1);
    scene.add(s); list.push(s);
  }
  return { list, mats };
}
