import * as THREE from "three";

export interface ModelNode { object: THREE.Object3D; ref: string; label: string; kind: string; partId?: string; home: THREE.Vector3; explode: THREE.Vector3; rotation: THREE.Euler }
export interface Model { root: THREE.Object3D; nodes: Map<string, ModelNode>; box: THREE.Box3; shell: THREE.MeshStandardMaterial[] }

const SUFFIX = /_(cap|knob|screen|lens)$/;
const KNOWN = /^(enclosure_top|enclosure_base|key_plate|pcb|screw_\d+|[A-Z]+\d+(_(cap|knob|screen|lens))?)$/;

/** Index a scene that follows the assembly.glb contract. Works the same for the CAD export and the browser sketch. */
export function indexModel(root: THREE.Object3D, unitsPerMetre = 1): Model {
  const nodes = new Map<string, ModelNode>();
  const shell = new Set<THREE.MeshStandardMaterial>();
  root.updateMatrixWorld(true);
  const box = new THREE.Box3();
  root.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      o.castShadow = o.receiveShadow = true;
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) if (m instanceof THREE.MeshStandardMaterial && /^(body|base|accent)\b/.test(m.name)) shell.add(m);
    }
    if (!KNOWN.test(o.name) || nodes.has(o.name)) return;
    const extra = o.userData as { ref?: string; partId?: string; label?: string; explode?: [number, number, number]; kind?: string };
    // `explode` is in metres in world axes; convert to the parent's own units.
    const scale = o.parent?.getWorldScale(new THREE.Vector3()).x || 1;
    const lift = extra.explode ?? defaultExplode(o.name);
    nodes.set(o.name, { object: o, ref: extra.ref || o.name.replace(SUFFIX, ""), label: extra.label ?? "", kind: extra.kind ?? "", partId: extra.partId, home: o.position.clone(), rotation: o.rotation.clone(), explode: new THREE.Vector3(...lift).multiplyScalar(unitsPerMetre / scale) });
  });
  for (const name of ["enclosure_top", "enclosure_base"]) { const n = nodes.get(name); if (n) box.expandByObject(n.object, true); }
  if (box.isEmpty()) box.setFromObject(root, true);
  return { root, nodes, box, shell: [...shell] };
}
const defaultExplode = (name: string): [number, number, number] => (name === "enclosure_top" ? [0, 0.05, 0] : name === "enclosure_base" ? [0, -0.032, 0] : /_(cap|knob)$/.test(name) ? [0, 0.075, 0] : name.startsWith("screw") ? [0, -0.055, 0] : name === "pcb" ? [0, 0, 0] : [0, 0.02, 0]);

/** Which named part a picked mesh belongs to. */
export function ownerOf(o: THREE.Object3D | null): string | null {
  for (; o; o = o.parent) if (KNOWN.test(o.name)) return o.name;
  return null;
}
export const refOfNode = (name: string) => name.replace(SUFFIX, "");

export function disposeModel(root: THREE.Object3D) {
  root.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    (o.geometry as THREE.BufferGeometry).dispose();
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) (m as THREE.Material).dispose();
  });
}
