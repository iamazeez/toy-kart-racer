// Realistic race cars from detailed glTF models (models/*.glb; see README for credits).
// The model is loaded once, baked into car space (forward = -Z, up = +Y, wheels on y = 0) and split into
// body parts plus four wheels that spin and steer. Every racer shares the geometry and gets its own paint.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// Each model: file, length in game metres (real cars scaled by the same 0.937), how to find its wheels and which
// materials are the paint, the livery accent and the tail lights.
const purple = (m) => ['9500da', '9500e7', '9600da'].includes(m.color?.getHexString());
export const MODELS = {
  mclaren: {
    url: 'models/mclaren.glb', length: 4.3, flame: { x: 0.14, y: 0.42 },
    wheels: { spatial: 'Material.006' },              // tyre sidewall labels mark the four wheel centres
    tail: (m) => m.name === '.030', accent: purple,
    // body shell = the large glossy-black panels; small glossy-black bits (vents, trims) stay black
    paint: (b) => !b.mat.transparent && b.mat.color.getHex() <= 0x050505 && b.mat.roughness <= 0.1 && Math.max(b.size.x, b.size.y, b.size.z) >= 0.8,
  },
  gtr: {
    url: 'models/gtr.glb', length: 4.48, flame: { x: 0.42, y: 0.3 },
    wheels: { named: true },                           // nodes Wheel.Ft.L ... spin, WheelBrake.Ft.L ... steer
    tail: (m) => m.name === 'taillight', accent: (m) => /goldstripe|GoldenYellow/.test(m.name),
    paint: (b) => /^CarpaintMetallicBlack/.test(b.mat.name),
  },
};

const T = {};

// copy an attribute to plain floats (the file stores quantized, normalized ints)
function floatAttr(a) {
  const n = a.count, s = a.itemSize, out = new Float32Array(n * s), get = [a.getX, a.getY, a.getZ, a.getW];
  for (let i = 0; i < n; i++) for (let j = 0; j < s; j++) out[i * s + j] = get[j].call(a, i);
  return new THREE.BufferAttribute(out, s);
}
function bake(mesh, M) {
  const src = mesh.geometry, g = new THREE.BufferGeometry();
  for (const k of ['position', 'normal', 'uv']) if (src.attributes[k]) g.setAttribute(k, floatAttr(src.attributes[k]));
  if (src.index) g.setIndex(new THREE.BufferAttribute(src.index.array.slice(), 1));
  const flat = g.index ? g.toNonIndexed() : g;
  if (!flat.attributes.normal) flat.computeVertexNormals();
  flat.applyMatrix4(M);
  if (M.determinant() < 0) {                         // mirrored part: restore the triangle winding
    for (const a of Object.values(flat.attributes)) {
      const s = a.itemSize, arr = a.array;
      for (let t = 0; t < a.count; t += 3) for (let j = 0; j < s; j++) {
        const i1 = (t + 1) * s + j, i2 = (t + 2) * s + j, tmp = arr[i1]; arr[i1] = arr[i2]; arr[i2] = tmp;
      }
    }
  }
  return flat;
}

export async function loadRealCars() {
  const names = Object.keys(MODELS);
  const res = await Promise.allSettled(names.map((n) => loadModel(n)));
  res.forEach((r, i) => { if (r.status === 'rejected') console.warn(`car model ${names[i]} unavailable:`, r.reason); });
  return names.filter((n) => T[n]);
}

async function loadModel(name) {
  if (T[name]) return T[name];
  const cfg = MODELS[name];
  const gltf = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(cfg.url);
  const root = gltf.scene; root.updateMatrixWorld(true);
  const meshes = [];
  root.traverse((o) => { if (o.isMesh && !/^material(_\d+)?$/.test(o.material.name) && o.material.opacity > 0) meshes.push(o); });
  const box = new THREE.Box3(); for (const m of meshes) box.expandByObject(m);
  const size = box.getSize(new THREE.Vector3()), c = box.getCenter(new THREE.Vector3()), s = cfg.length / size.z;
  // the models' noses point to +Z; the game drives toward -Z, so turn them round
  const fix = new THREE.Matrix4().makeRotationY(Math.PI)
    .multiply(new THREE.Matrix4().makeScale(s, s, s))
    .multiply(new THREE.Matrix4().makeTranslation(-c.x, -box.min.y, -c.z));

  const baked = meshes.map((m) => {
    const geo = bake(m, new THREE.Matrix4().multiplyMatrices(fix, m.matrixWorld));
    geo.computeBoundingBox();
    return { geo, mat: m.material, node: m, ctr: geo.boundingBox.getCenter(new THREE.Vector3()), size: geo.boundingBox.getSize(new THREE.Vector3()), target: 'body' };
  });
  let wheels;
  if (cfg.wheels.named) {
    // wheel nodes sit at the axle centres; brakes are separate nodes that steer but do not spin
    // (three.js drops the dots from node names: Wheel.Ft.L -> WheelFtL)
    const keys = ['FtL', 'FtR', 'BkL', 'BkR'], v = new THREE.Vector3();
    wheels = keys.map((k) => {
      const node = root.getObjectByName('Wheel' + k);
      if (!node) throw new Error('missing wheel node Wheel' + k);
      const ctr = node.getWorldPosition(v).clone().applyMatrix4(fix);
      return { ctr, front: ctr.z < 0 };
    });
    for (const b of baked) {
      for (let o = b.node; o; o = o.parent) {
        const m = /^(Wheel|WheelBrake)((?:Ft|Bk)[LR])$/.exec(o.name);
        if (m) { b.target = (m[1] === 'Wheel' ? 'spin' : 'steer') + keys.indexOf(m[2]); break; }
      }
    }
  } else {
    // wheel centres from the tyre sidewall labels; every wheel is a set of small meshes around its centre:
    // round parts on the axle spin, off-centre ones (calipers) only steer
    wheels = baked.filter((b) => b.mat.name === cfg.wheels.spatial).map((b) => ({ ctr: b.ctr.clone(), front: b.ctr.z < 0 }));
    for (const b of baked) {
      if (Math.max(b.size.x, b.size.y, b.size.z) > 0.8) continue;
      const w = wheels.findIndex((W) => W.ctr.distanceTo(b.ctr) < 0.4);
      if (w < 0) continue;
      const off = Math.hypot(b.ctr.y - wheels[w].ctr.y, b.ctr.z - wheels[w].ctr.z);
      b.target = (off > 0.03 ? 'steer' : 'spin') + w;
    }
  }
  if (wheels.length !== 4) throw new Error(`expected 4 wheels, found ${wheels.length}`);

  // shared materials: cheaper glass (no transmission pass), tamer light glow (bloom), everything else as authored
  const matCache = new Map();
  const roleOf = (b) => (cfg.tail(b.mat) ? 'tail' : cfg.accent(b.mat) ? 'accent' : b.target === 'body' && cfg.paint(b) ? 'paint' : 'fixed');
  const shared = (m) => {
    if (matCache.has(m)) return matCache.get(m);
    let out = m;
    if (m.transmission > 0 || (m.transparent && m.opacity < 0.5)) {
      const red = /red/i.test(m.name);
      out = new THREE.MeshStandardMaterial({ color: red ? 0x7a0606 : 0x0d1117, roughness: 0.04, metalness: 0.1, transparent: true, opacity: red ? 0.6 : 0.72 });
    } else if (m.isMeshPhysicalMaterial) {
      // specular/IOR extensions make every part a physical material: standard looks the same here and costs less
      out = new THREE.MeshStandardMaterial();
      for (const k of ['color', 'map', 'normalMap', 'normalScale', 'roughness', 'roughnessMap', 'metalness', 'metalnessMap', 'emissive', 'emissiveMap',
        'emissiveIntensity', 'aoMap', 'side', 'transparent', 'opacity', 'alphaTest', 'alphaMap']) {
        if (m[k] === undefined) continue;
        if (m[k]?.isColor || m[k]?.isVector2) out[k].copy(m[k]); else out[k] = m[k];
      }
      out.emissiveIntensity = Math.min(out.emissiveIntensity, 3);
    } else if (m.emissiveIntensity > 3) { out = m.clone(); out.emissiveIntensity = 3; }
    out.name = m.name; matCache.set(m, out);
    return out;
  };

  // merge parts that share a material and a place (body / a wheel's spin / a wheel's steer), to keep draw calls low
  const buckets = new Map();
  for (const b of baked) {
    if (!b.geo.attributes.uv) b.geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(b.geo.attributes.position.count * 2), 2));
    const role = roleOf(b);
    const key = b.target + '|' + role + '|' + b.mat.uuid;
    if (!buckets.has(key)) buckets.set(key, { target: b.target, role, mat: b.mat, geos: [] });
    buckets.get(key).geos.push(b.geo);
  }
  const parts = { cfg, body: [], wheels: wheels.map((w) => ({ ...w, spin: [], steer: [] })) };
  for (const b of buckets.values()) {
    const g = b.geos.length > 1 ? mergeGeometries(b.geos) : b.geos[0];
    const part = { geo: g, role: b.role, mat: shared(b.mat) };
    if (b.target === 'body') parts.body.push(part);
    else {
      const w = parts.wheels[+b.target.slice(-1)];
      g.translate(-w.ctr.x, -w.ctr.y, -w.ctr.z);
      (b.target.startsWith('spin') ? w.spin : w.steer).push(part);
    }
  }
  T[name] = parts;
  return parts;
}

export function buildRealCar({ model, color, accent = 0xffd21a }) {
  const M = T[model], cfg = M.cfg;
  const paint = new THREE.MeshPhysicalMaterial({ color, metalness: 0.25, roughness: 0.38, clearcoat: 1, clearcoatRoughness: 0.03 });
  const stripe = new THREE.MeshStandardMaterial({ color: accent, metalness: 0.2, roughness: 0.45 });
  let tail = null;
  const matFor = (p) => {
    if (p.role === 'paint') return paint;
    if (p.role === 'accent') return stripe;
    if (p.role === 'tail') { if (!tail) { tail = p.mat.clone(); tail.emissive.setHex(0xff1a10); } return tail; }
    return p.mat;
  };
  const mesh = (p) => {
    const m = new THREE.Mesh(p.geo, matFor(p));
    m.castShadow = !m.material.transparent; m.receiveShadow = true;
    return m;
  };
  const body = new THREE.Group();
  for (const p of M.body) body.add(mesh(p));
  const wheels = M.wheels.map((w) => {
    const steer = new THREE.Group(); steer.position.copy(w.ctr);
    const spin = new THREE.Group(); steer.add(spin);
    for (const p of w.spin) spin.add(mesh(p));
    for (const p of w.steer) steer.add(mesh(p));
    return { steer, spin, front: w.front };
  });
  if (!tail) tail = new THREE.MeshStandardMaterial();        // keeps the brake-light code happy

  // twin exhaust flames for boosts
  const flame = new THREE.Group(); flame.position.set(0, cfg.flame.y, cfg.length / 2 - 0.15); flame.visible = false;
  const flameMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.0, 0.55, 0.15).multiplyScalar(9), transparent: true, opacity: 0.85, depthWrite: false, toneMapped: false });
  const coreMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.6, 0.8, 1.0).multiplyScalar(10), transparent: true, opacity: 0.9, depthWrite: false, toneMapped: false });
  for (const sx of [-1, 1]) {
    const f = new THREE.Mesh(new THREE.ConeGeometry(0.08, 0.9, 12), flameMat); f.rotation.x = Math.PI / 2; f.position.set(sx * cfg.flame.x, 0, 0.45);
    const cg = new THREE.Mesh(new THREE.ConeGeometry(0.04, 0.45, 10), coreMat); cg.rotation.x = Math.PI / 2; cg.position.set(sx * cfg.flame.x, 0, 0.22);
    flame.add(f, cg);
  }
  body.add(flame);
  return { body, wheels, flame, paint, tail };
}
