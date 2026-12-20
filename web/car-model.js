// A detailed sports car built from code: sculpted body, glass, alloy wheels, brakes, lights, wing.
// Local axes: forward = -Z, up = +Y, right = +X. Wheels sit on y = 0.
import * as THREE from 'three';
import { mergeVertices, mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { pbr } from './gfx.js';

export const WHEEL_R = 0.4;
export const WHEELS = [[-0.84, WHEEL_R, -1.25, true], [0.84, WHEEL_R, -1.25, true], [-0.84, WHEEL_R, 1.25, false], [0.84, WHEEL_R, 1.25, false]];
const BODY_W = 1.74, BEVEL = 0.1;
export const HALF_W = BODY_W / 2 + BEVEL;

// extrude a side profile (x = car length, y = height) across the car's width
function extrudeAcross(shape, width, { bt = BEVEL, bs = 0.08, seg = 5, cs = 24 } = {}) {
  const g = new THREE.ExtrudeGeometry(shape, { depth: width, bevelEnabled: true, bevelThickness: bt, bevelSize: bs, bevelSegments: seg, curveSegments: cs, steps: 1 });
  g.translate(0, 0, -width / 2);
  g.rotateY(-Math.PI / 2);
  g.deleteAttribute('normal'); g.deleteAttribute('uv');
  const m = mergeVertices(g, 1e-4);
  g.dispose();
  return m;
}
function deform(g, fn) {
  const p = g.attributes.position, v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p, i); fn(v); p.setXYZ(i, v.x, v.y, v.z); }
  g.computeVertexNormals();
  return g;
}

// ---------- shared geometry (built once) ----------
let G = null;
function geometry() {
  if (G) return G;
  // body: lower shell with wheel arches, hood and boot
  const s = new THREE.Shape();
  s.moveTo(-2.0, 0.24);
  s.lineTo(-1.78, 0.2); s.lineTo(-1.78, 0.36);
  s.absarc(-1.25, 0.4, 0.53, Math.PI - 0.08, 0.08, true);
  s.lineTo(-0.72, 0.2); s.lineTo(0.72, 0.2); s.lineTo(0.72, 0.36);
  s.absarc(1.25, 0.4, 0.53, Math.PI - 0.08, 0.08, true);
  s.lineTo(1.78, 0.2); s.lineTo(2.0, 0.26);
  s.quadraticCurveTo(2.1, 0.5, 2.06, 0.82);       // rear bumper
  s.quadraticCurveTo(1.9, 0.95, 1.45, 0.97);        // boot lid
  s.lineTo(-0.62, 0.98);                             // belt line
  s.quadraticCurveTo(-0.9, 0.95, -1.4, 0.86);       // cowl and hood
  s.quadraticCurveTo(-1.95, 0.78, -2.08, 0.62);     // nose
  s.quadraticCurveTo(-2.12, 0.4, -2.0, 0.24);
  const body = deform(extrudeAcross(s, BODY_W), (v) => {
    if (v.z < -1.5) { const t = (-1.5 - v.z) / 0.6; v.x *= 1 - 0.17 * t * t; }   // rounded nose in plan view
    if (v.z > 1.55) { const t = (v.z - 1.55) / 0.55; v.x *= 1 - 0.1 * t * t; }
    if (v.y > 0.7) v.y += 0.035 * (1 - (v.x / HALF_W) ** 2) * (v.z < -0.6 ? 1 : 0.5); // crowned hood
    if (v.y > 0.9) v.x *= 1 - (v.y - 0.9) * 0.25;                                  // soft shoulders
  });

  // glasshouse
  const c = new THREE.Shape();
  c.moveTo(-0.66, 0.94);
  c.quadraticCurveTo(-0.32, 1.24, -0.02, 1.36);
  c.quadraticCurveTo(0.35, 1.41, 0.72, 1.36);
  c.quadraticCurveTo(1.18, 1.24, 1.46, 0.95);
  c.lineTo(-0.66, 0.94);
  const cabinW = 1.44;
  const cabin = deform(extrudeAcross(c, cabinW, { bt: 0.07, bs: 0.06, seg: 4 }), (v) => { if (v.y > 0.95) v.x *= 1 - (v.y - 0.95) * 0.34; });

  // painted roof panel over the glass
  const r = new THREE.Shape();
  r.moveTo(-0.06, 1.345);
  r.quadraticCurveTo(0.35, 1.395, 0.76, 1.345);
  r.lineTo(0.74, 1.39);
  r.quadraticCurveTo(0.35, 1.44, -0.04, 1.39);
  r.lineTo(-0.06, 1.345);
  const roofHalf = (cabinW / 2 + 0.07) * (1 - (1.39 - 0.95) * 0.34);
  const roof = extrudeAcross(r, roofHalf * 2 - 0.12, { bt: 0.06, bs: 0.025, seg: 3 });
  roof.computeVertexNormals();

  // wheel parts
  const prof = [[0.27, -0.15], [0.35, -0.158], [0.383, -0.146], [0.398, -0.118], [0.402, -0.06], [0.402, 0.06], [0.398, 0.118], [0.383, 0.146], [0.35, 0.158], [0.27, 0.15]]
    .map(([x, y]) => new THREE.Vector2(x, y));
  const tire = new THREE.LatheGeometry(prof, 56); tire.rotateZ(Math.PI / 2);
  const rimShape = new THREE.Shape(); rimShape.absarc(0, 0, 0.262, 0, Math.PI * 2, false);
  for (let k = 0; k < 5; k++) {
    const a = (k / 5) * Math.PI * 2 + Math.PI / 5, h = new THREE.Path();
    const pt = (rr, aa) => [Math.cos(aa) * rr, Math.sin(aa) * rr];
    h.moveTo(...pt(0.095, a - 0.2));
    h.lineTo(...pt(0.225, a - 0.47));
    h.absarc(0, 0, 0.225, a - 0.47, a + 0.47, false);
    h.lineTo(...pt(0.095, a + 0.2));
    h.quadraticCurveTo(...pt(0.08, a), ...pt(0.095, a - 0.2));
    rimShape.holes.push(h);
  }
  const rim = new THREE.ExtrudeGeometry(rimShape, { depth: 0.04, bevelEnabled: true, bevelThickness: 0.015, bevelSize: 0.012, bevelSegments: 2, curveSegments: 40 });
  rim.rotateY(Math.PI / 2); rim.translate(0.1, 0, 0);
  const barrel = new THREE.CylinderGeometry(0.262, 0.262, 0.27, 40, 1, true); barrel.rotateZ(Math.PI / 2);
  const cap = new THREE.CylinderGeometry(0.055, 0.06, 0.05, 20); cap.rotateZ(Math.PI / 2); cap.translate(0.16, 0, 0);
  const disc = new THREE.CylinderGeometry(0.205, 0.205, 0.025, 40); disc.rotateZ(Math.PI / 2); disc.translate(0.03, 0, 0);
  const caliper = new RoundedBoxGeometry(0.07, 0.17, 0.12, 2, 0.02); caliper.translate(0.06, 0.12, 0.13);

  // little parts
  const pill = (r0, len) => { const g = new THREE.CapsuleGeometry(r0, len, 6, 16); g.rotateZ(Math.PI / 2); return g; };
  G = {
    body, cabin, roof, tire, rim, barrel, cap, disc, caliper,
    head: pill(0.075, 0.34), tail: pill(0.05, 0.46), bar: pill(0.022, 0.62),
    grille: new RoundedBoxGeometry(1.08, 0.18, 0.12, 3, 0.05),
    splitter: new RoundedBoxGeometry(1.84, 0.04, 0.3, 2, 0.015),
    diffuser: new RoundedBoxGeometry(1.5, 0.16, 0.3, 2, 0.04),
    skirt: new RoundedBoxGeometry(0.08, 0.13, 1.42, 2, 0.03),
    mirror: new RoundedBoxGeometry(0.24, 0.12, 0.16, 3, 0.05),
    stalk: new THREE.BoxGeometry(0.12, 0.03, 0.05),
    wing: new RoundedBoxGeometry(1.74, 0.045, 0.34, 2, 0.02),
    strut: new RoundedBoxGeometry(0.05, 0.2, 0.14, 2, 0.015),
    endplate: new RoundedBoxGeometry(0.03, 0.17, 0.38, 2, 0.012),
    plate: new RoundedBoxGeometry(0.52, 0.12, 0.02, 2, 0.008),
    pipe: (() => { const g = new THREE.CylinderGeometry(0.06, 0.065, 0.16, 20, 1, true); g.rotateX(Math.PI / 2); return g; })(),
    pipeEnd: (() => { const g = new THREE.CircleGeometry(0.055, 20); return g; })(),
    trim: new THREE.BoxGeometry(0.015, 0.018, 1.95),
    under: new THREE.BoxGeometry(1.7, 0.08, 3.7),
    roundel: new THREE.CircleGeometry(0.27, 32),
  };
  return G;
}

// ---------- shared materials ----------
let M = null;
function materials() {
  if (M) return M;
  const tread = pbr('tread', 128, (u, v, o) => {
    const center = Math.abs(v - 0.5) < 0.32;
    const chevron = (u * 8 + Math.abs(v - 0.5) * 2) % 1;
    const groove = center && (chevron < 0.18 || Math.abs(v - 0.5) < 0.02 || Math.abs(Math.abs(v - 0.5) - 0.2) < 0.015);
    o.c = [255, 255, 255]; o.r = 0.9; o.h = groove ? 0 : 1;
  }, { normal: 5 });
  tread.normalMap.repeat.set(10, 1);
  M = {
    glass: new THREE.MeshPhysicalMaterial({ color: 0x0a0e13, metalness: 0.1, roughness: 0.04, clearcoat: 1, clearcoatRoughness: 0.02, envMapIntensity: 1.6 }),
    black: new THREE.MeshStandardMaterial({ color: 0x141518, roughness: 0.55, metalness: 0.2 }),
    gloss: new THREE.MeshPhysicalMaterial({ color: 0x0d0e10, roughness: 0.25, metalness: 0.3, clearcoat: 1, clearcoatRoughness: 0.1 }),
    chrome: new THREE.MeshStandardMaterial({ color: 0xe8ebef, metalness: 1, roughness: 0.12 }),
    alloy: new THREE.MeshStandardMaterial({ color: 0xc9cdd4, metalness: 1, roughness: 0.3 }),
    darkAlloy: new THREE.MeshStandardMaterial({ color: 0x2c2f35, metalness: 0.9, roughness: 0.35 }),
    disc: new THREE.MeshStandardMaterial({ color: 0x8e9196, metalness: 1, roughness: 0.45 }),
    tire: new THREE.MeshStandardMaterial({ color: 0x1a1a1c, roughness: 0.88, normalMap: tread.normalMap, normalScale: new THREE.Vector2(0.8, 0.8) }),
    head: new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xfff4dc, emissiveIntensity: 5, roughness: 0.1 }),
    under: new THREE.MeshBasicMaterial({ color: 0x050505 }),
    pipeEnd: new THREE.MeshBasicMaterial({ color: 0x000000 }),
  };
  return M;
}

function labelTex(w, h, draw) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}

// Build one car. Returns the pieces the game animates.
export function buildCar({ color, accent = 0xffd21a, name = 'KART', number = 1, darkRims = false }) {
  const g = geometry(), m = materials();
  const body = new THREE.Group();
  // static parts are baked together per material, so a car costs a handful of draw calls
  const bins = new Map(), o3 = new THREE.Object3D();
  const add = (geo, mat, x = 0, y = 0, z = 0, opts = {}) => {
    o3.position.set(x, y, z); o3.rotation.set(opts.rx || 0, opts.ry || 0, opts.rz || 0); o3.updateMatrix();
    const g2 = geo.index ? geo.toNonIndexed() : geo.clone();
    for (const k of Object.keys(g2.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'uv') g2.deleteAttribute(k);
    if (!g2.attributes.uv) g2.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g2.attributes.position.count * 2), 2));
    if (!g2.attributes.normal) g2.computeVertexNormals();
    g2.applyMatrix4(o3.matrix);
    const key = mat.uuid + (opts.cast === false ? 'n' : 'c');
    if (!bins.has(key)) bins.set(key, { mat, cast: opts.cast !== false, geos: [] });
    bins.get(key).geos.push(g2);
  };
  const bake = () => {
    for (const { mat, cast, geos } of bins.values()) {
      const mesh = new THREE.Mesh(mergeGeometries(geos), mat);
      mesh.castShadow = cast; mesh.receiveShadow = true;
      body.add(mesh); geos.forEach((q) => q.dispose());
    }
  };
  const paint = new THREE.MeshPhysicalMaterial({ color, metalness: 0.5, roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.03 });
  const tail = new THREE.MeshStandardMaterial({ color: 0x550000, emissive: 0xff1a12, emissiveIntensity: 6, roughness: 0.15 });

  add(g.body, paint);
  add(g.cabin, m.glass);
  add(g.roof, paint);
  add(g.under, m.under, 0, 0.26, 0, { cast: false });
  // nose
  add(g.grille, m.gloss, 0, 0.44, -2.02);
  add(g.splitter, m.black, 0, 0.2, -1.92);
  for (const sx of [-1, 1]) {
    add(g.head, m.head, sx * 0.6, 0.66, -1.97, { ry: sx * 0.32, rz: sx * -0.12, cast: false });
    add(g.tail, tail, sx * 0.56, 0.8, 2.02, { ry: sx * -0.18, cast: false });
    add(g.skirt, m.black, sx * (HALF_W - 0.02), 0.27, 0);
    add(g.mirror, paint, sx * 0.95, 1.04, -0.52);
    add(g.stalk, m.black, sx * 0.84, 1.0, -0.52);
    add(g.trim, m.chrome, sx * (HALF_W - 0.075), 0.975, 0.38, { cast: false });
    add(g.pipe, m.chrome, sx * 0.45, 0.3, 2.04);
    add(g.pipeEnd, m.pipeEnd, sx * 0.45, 0.3, 2.11, { cast: false });
    add(g.strut, m.gloss, sx * 0.5, 1.05, 1.82);
    add(g.endplate, m.gloss, sx * 0.87, 1.16, 1.86);
  }
  add(g.bar, tail, 0, 0.83, 2.06, { cast: false });
  add(g.diffuser, m.black, 0, 0.28, 1.97);
  add(g.wing, m.gloss, 0, 1.16, 1.86, { rx: -0.08 });

  // number plates and door numbers
  const plate = new THREE.MeshStandardMaterial({ roughness: 0.4, map: labelTex(256, 60, (c, w, h) => {
    c.fillStyle = '#f4f1e8'; c.fillRect(0, 0, w, h);
    c.strokeStyle = '#222'; c.lineWidth = 4; c.strokeRect(3, 3, w - 6, h - 6);
    c.fillStyle = '#16181c'; c.font = 'bold 40px "Fredoka", Arial, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
    c.fillText(`${name.toUpperCase().slice(0, 6)} ${number}`, w / 2, h / 2 + 2);
  }) });
  add(g.plate, plate, 0, 0.46, -2.1, { cast: false });
  add(g.plate, plate, 0, 0.56, 2.075, { ry: Math.PI, cast: false });
  const roundel = new THREE.MeshStandardMaterial({ roughness: 0.35, polygonOffset: true, polygonOffsetFactor: -4, map: labelTex(128, 128, (c, w, h) => {
    c.fillStyle = '#ffffff'; c.beginPath(); c.arc(w / 2, h / 2, w / 2 - 2, 0, 7); c.fill();
    c.strokeStyle = '#111'; c.lineWidth = 6; c.stroke();
    c.fillStyle = '#111'; c.font = 'bold 84px "Fredoka", Arial, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
    c.fillText(String(number), w / 2, h / 2 + 4);
  }) });
  for (const sx of [-1, 1]) add(g.roundel, roundel, sx * (HALF_W + 0.004), 0.62, 0.05, { ry: sx * Math.PI / 2, cast: false });
  bake();

  // wheels: steer group (positioned, steers) > spin group (rolls)
  const caliperMat = new THREE.MeshStandardMaterial({ color: accent, roughness: 0.35, metalness: 0.2 });
  const capMat = new THREE.MeshStandardMaterial({ color, metalness: 0.6, roughness: 0.25 });
  const wheels = WHEELS.map(([x, y, z, front]) => {
    const steer = new THREE.Group(); steer.position.set(x, y, z);
    if (x < 0) steer.scale.x = -1;                    // rim faces outwards on both sides
    const spin = new THREE.Group(); steer.add(spin);
    const part = (geo, mat, parent = spin) => { const mm = new THREE.Mesh(geo, mat); mm.castShadow = geo === g.tire; mm.receiveShadow = true; parent.add(mm); return mm; };
    part(g.tire, m.tire); part(g.rim, darkRims ? m.darkAlloy : m.alloy); part(g.barrel, m.darkAlloy); part(g.cap, capMat); part(g.disc, m.disc);
    part(g.caliper, caliperMat, steer);
    return { steer, spin, front };
  });

  // twin exhaust flames for boosts
  const flame = new THREE.Group(); flame.position.set(0, 0.3, 2.1); flame.visible = false;
  const flameMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.0, 0.55, 0.15).multiplyScalar(9), transparent: true, opacity: 0.85, depthWrite: false, toneMapped: false });
  const coreMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.6, 0.8, 1.0).multiplyScalar(10), transparent: true, opacity: 0.9, depthWrite: false, toneMapped: false });
  for (const sx of [-1, 1]) {
    const f = new THREE.Mesh(new THREE.ConeGeometry(0.09, 1.0, 12), flameMat); f.rotation.x = Math.PI / 2; f.position.set(sx * 0.45, 0, 0.5);
    const cg = new THREE.Mesh(new THREE.ConeGeometry(0.045, 0.5, 10), coreMat); cg.rotation.x = Math.PI / 2; cg.position.set(sx * 0.45, 0, 0.25);
    flame.add(f, cg);
  }
  body.add(flame);
  return { body, wheels, flame, paint, tail };
}
