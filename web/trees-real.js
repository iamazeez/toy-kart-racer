// Realistic trees from EZ-Tree (MIT, github.com/dgreenheck/ez-tree): a few generated variants per species,
// drawn as instanced meshes so a whole forest costs two draw calls per variant.
import * as THREE from 'three';
import { Tree } from 'ez-tree';

const VARIANTS = 3;          // different shapes per species
const variants = new Map();  // `${preset}|${tint}|${k}` -> { tree, height, branches, leaves }

// lighter than the presets: fewer leaves and branch rings, same look from a car's distance
function lighten(o) {
  o.leaves.count = Math.round(o.leaves.count * 0.65);
  for (const k of Object.keys(o.branch.sections)) o.branch.sections[k] = Math.max(3, Math.round(o.branch.sections[k] * 0.55));
  for (const k of Object.keys(o.branch.segments)) o.branch.segments[k] = Math.max(3, Math.round(o.branch.segments[k] * 0.6));
}

function toStandard(m, extra) {
  const out = new THREE.MeshStandardMaterial({
    color: m.color, map: m.map, normalMap: m.normalMap ?? null, aoMap: m.aoMap ?? null, alphaMap: m.alphaMap ?? null,
    alphaTest: m.alphaTest, side: m.side, transparent: m.transparent, flatShading: m.flatShading, metalness: 0, ...extra,
  });
  out.onBeforeCompile = m.onBeforeCompile;   // keeps EZ-Tree's wind shader
  return out;
}

export function treeVariant(preset, k, leafTint, lite = false) { return variant(preset, k, leafTint, lite); }
function variant(preset, k, leafTint, lite = false) {
  const key = `${preset}|${leafTint ?? ''}|${k}|${lite}`;
  if (variants.has(key)) return variants.get(key);
  const tree = new Tree();
  tree.loadPreset(preset);
  tree.options.seed = 4021 + k * 977;
  if (leafTint != null) tree.options.leaves.tint = leafTint;
  lighten(tree.options);
  if (lite) lighten(tree.options);     // the long circuit plants far more trees: lighter still
  tree.generate();
  // EZ-Tree's leaf wind shader writes its own vertex projection, which skips the per-instance transform: add it back
  // and swap EZ-Tree's Phong materials for standard ones, so trees get the same sky lighting as everything else
  tree.branchesMesh.material = toStandard(tree.branchesMesh.material, { roughness: 0.95 });
  const lm = tree.leavesMesh.material = toStandard(tree.leavesMesh.material, { roughness: 0.75 }), wind = lm.onBeforeCompile;
  lm.onBeforeCompile = (sh, r) => {
    wind(sh, r);
    lm.userData.shader = sh;                 // Tree.update() drives the wind through this
    sh.vertexShader = sh.vertexShader.replace('mvPosition = modelViewMatrix * mvPosition;',
      '#ifdef USE_INSTANCING\n  mvPosition = instanceMatrix * mvPosition;\n#endif\n  mvPosition = modelViewMatrix * mvPosition;');
  };
  lm.customProgramCacheKey = () => 'ez-tree-leaves-instanced';
  tree.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(tree);
  const v = { tree, height: box.max.y - box.min.y, branches: tree.branchesMesh, leaves: tree.leavesMesh };
  variants.set(key, v);
  return v;
}

// One planted tree inside the instanced meshes; `visible = false` collapses it (used when the camera is inside it).
const HIDDEN = new THREE.Matrix4().makeScale(0, 0, 0);
class TreeHandle {
  constructor(matrix) { this.parts = []; this.matrix = matrix.clone(); this.shown = true; }
  get visible() { return this.shown; }
  set visible(v) {
    if (v === this.shown) return;
    this.shown = v;
    for (const { mesh, i } of this.parts) { mesh.setMatrixAt(i, v ? this.matrix : HIDDEN); mesh.instanceMatrix.needsUpdate = true; }
  }
}

// plants: [{ preset, leafTint?, height, x, y, z, rot }]; returns { meshes (add them to the scene), handles (one per plant) }.
// Instances are grouped per variant AND per 100 m map cell, so groups off screen (or outside the shadow area) are culled.
const CELL = 100;
export function plantTrees(plants) {
  const groups = new Map();
  const handles = [];
  plants.forEach((p, n) => {
    p.n = n;
    const v = variant(p.preset, n % VARIANTS, p.leafTint);
    const key = `${v.leaves.uuid}|${Math.floor(p.x / CELL)}|${Math.floor(p.z / CELL)}`;
    if (!groups.has(key)) groups.set(key, { v, list: [] });
    groups.get(key).list.push(p);
  });
  const meshes = [], m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), pos = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
  for (const { v, list } of groups.values()) {
    for (const src of [v.branches, v.leaves]) {
      const im = new THREE.InstancedMesh(src.geometry, src.material, list.length);
      list.forEach((p, i) => {
        const sc = p.height / v.height;
        m4.compose(pos.set(p.x, p.y, p.z), q.setFromAxisAngle(up, p.rot), s.set(sc, sc, sc));
        im.setMatrixAt(i, m4);
        (handles[p.n] ||= new TreeHandle(m4)).parts.push({ mesh: im, i });
      });
      im.castShadow = true; im.receiveShadow = true;
      im.computeBoundingSphere();
      im.userData.shared = true;           // geometry and material outlive the track
      meshes.push(im);
    }
  }
  return { meshes, handles };
}

// leaves sway in the wind (EZ-Tree drives this through its materials)
export function updateTrees(t) {
  const seen = new Set();
  for (const v of variants.values()) if (!seen.has(v.tree)) { seen.add(v.tree); v.tree.update(t); }
}
