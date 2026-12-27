import type { Design } from "@matterwright/ir";
import * as THREE from "three";

/** The print moves with the actual lid, even in the exploded assembly.
 * Sketch vertices use mm and the exported assembly uses metres. */
export function attachPrint(lid: THREE.Object3D, d: Design, sketch: boolean) {
  const a = d.mechanical.decal;
  if (!a) return;
  const unit = sketch ? 1 : 0.001;
  let top = -Infinity;
  lid.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    obj.geometry.computeBoundingBox();
    top = Math.max(top, obj.geometry.boundingBox.max.y + (obj === lid ? 0 : obj.position.y));
  });
  if (!Number.isFinite(top)) return;
  const canvas = document.createElement("canvas");
  canvas.width = a.rows[0]!.length; canvas.height = a.rows.length;
  const g = canvas.getContext("2d")!;
  g.fillStyle = a.ink === "white" ? "#fff" : "#16171a";
  a.rows.forEach((row, y) => { for (let x = 0; x < row.length; x++) if (row[x] === "1") g.fillRect(x, y, 1, 1); });
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace; map.magFilter = THREE.NearestFilter;
  const mat = new THREE.MeshBasicMaterial({ map, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(a.widthMm * unit, a.heightMm * unit), mat);
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.set((a.x - d.board.widthMm / 2) * unit, top + 0.025 * unit, (a.y - d.board.heightMm / 2) * unit);
  mesh.raycast = () => {};
  lid.add(mesh);
  return () => { lid.remove(mesh); map.dispose(); mat.dispose(); mesh.geometry.dispose(); };
}
