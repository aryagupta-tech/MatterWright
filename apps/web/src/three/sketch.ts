import { planCase, type CaseStyle, type Design } from "@matterwright/ir";
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { buttonCaps, placedParts, topOf } from "../lib/geometry";

/**
 * A quick model drawn in the browser straight from the design, with the same
 * node names as assembly.glb. It stands in until the CAD engine has finished
 * and shows shape changes while a slider moves. It is always labelled a sketch.
 */
const MM = 0.001;

function roundedRect(w: number, h: number, r: number): THREE.Shape {
  const s = new THREE.Shape(), x = -w / 2, y = -h / 2;
  r = Math.min(r, w / 2 - 0.01, h / 2 - 0.01);
  s.moveTo(x + r, y).lineTo(x + w - r, y).absarc(x + w - r, y + r, r, -Math.PI / 2, 0, false).lineTo(x + w, y + h - r).absarc(x + w - r, y + h - r, r, 0, Math.PI / 2, false)
    .lineTo(x + r, y + h).absarc(x + r, y + h - r, r, Math.PI / 2, Math.PI, false).lineTo(x, y + r).absarc(x + r, y + r, r, Math.PI, 1.5 * Math.PI, false);
  return s;
}
/** Extrude a plan-view outline upward. Shapes are drawn x right, y up = away from the viewer. */
function slab(shape: THREE.Shape, height: number): THREE.BufferGeometry {
  const g = new THREE.ExtrudeGeometry(shape, { depth: height, bevelEnabled: false, curveSegments: 20 });
  g.rotateX(-Math.PI / 2);
  return g;
}

/** Outside of the case by style. Same numbers as STYLES in workers/cad/mw_cad/styles.py, before a design limits them. */
interface Look { edge: number; round?: boolean; foot: number; inset: number; baseEdge: number; tray?: boolean; ribs?: boolean }
const LOOK: Record<CaseStyle, Look> = {
  soft: { edge: 4.5, round: true, foot: 1.2, inset: 1.6, baseEdge: 1 },
  wedge: { edge: 3.2, round: true, foot: 1.2, inset: 1.6, baseEdge: 1 },
  crisp: { edge: 2.2, foot: 1.2, inset: 1.6, baseEdge: 0.8 },
  tray: { edge: 3, round: true, foot: 0.7, inset: 0, baseEdge: 1.6, tray: true },
  ribbed: { edge: 2, foot: 1.2, inset: 1.6, baseEdge: 0.8, ribs: true },
};
const REVEAL = 3.2, TRAY_SEAM = 3.4, FLUTE = 0.8;

/** Points along the outline of the case at some distance behind its face. Every ring has the same number of points. */
type Ring = THREE.Vector2[];
function ring(w: number, d: number, r: number, inset: number, ribs: boolean): Ring {
  const hw = w / 2 - inset, hd = d / 2 - inset, q = Math.max(Math.min(r, w / 2, d / 2) - inset, 0.3), points: Ring = [];
  // Counter-clockwise from the front left corner. Grooves only cut the outermost ring.
  const put = (x: number, y: number, nx: number, ny: number, phase: number) => { const g = ribs && inset === 0 ? (FLUTE * Math.max(0, 0.3 - Math.cos(2 * Math.PI * phase))) / 1.3 : 0; points.push(new THREE.Vector2(x - nx * g, y - ny * g)); };
  for (let side = 0; side < 4; side++) {
    const a = side * (Math.PI / 2), c = Math.round(Math.cos(a)), t = Math.round(Math.sin(a)), half = (side % 2 ? d : w) / 2 - r, n = ribs ? Math.max(1, Math.round((2 * half) / 3.2)) : 1, turns = ribs ? Math.max(1, Math.round((Math.PI * r) / 6.4)) : 1;
    const lx = side % 2 ? hd - q : hw - q, ly = side % 2 ? hw : hd;      // half length of this side, and how far out it lies
    for (let k = 0; k <= n * 8; k++) { const f = k / (n * 8), u = -lx + 2 * lx * f; put(c * u + t * ly, t * u - c * ly, t, -c, f * n); }
    for (let k = 1; k <= turns * 8; k++) { const f = k / (turns * 8), b = f * (Math.PI / 2), nx = Math.sin(b), ny = -Math.cos(b), u = lx + q * nx, v = -(ly - q) + q * ny; put(c * u - t * v, t * u + c * v, c * nx - t * ny, t * nx + c * ny, f * turns); }
  }
  return points;
}
/** Skin between stacked rings. Each strip shades smoothly on its own, so creases between strips stay sharp. */
function skin(strips: { ring: Ring; y: (v: THREE.Vector2) => number }[][]): THREE.BufferGeometry {
  const pos: number[] = [], idx: number[] = [];
  for (const strip of strips) for (const [k, s] of strip.entries()) {
    const n = s.ring.length, base = pos.length / 3;
    for (const v of s.ring) pos.push(v.x, s.y(v), -v.y);
    if (k) for (let i = 0; i < n - 1; i++) { const a = base - n + i, b = base + i; idx.push(a, a + 1, b, b, a + 1, b + 1); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
  return g;
}
const mat = (name: string, color: string, extra: THREE.MeshStandardMaterialParameters = {}) => new THREE.MeshStandardMaterial({ name, color, roughness: 0.72, metalness: 0, ...extra });

/** The style's top edge, or as much of it as the cable opening and the corners leave room for. The engine applies more limits. */
function topEdge(d: Design, look: Look, top: number, r: number): number {
  const m = d.mechanical, ports = d.components.flatMap((c) => { const e = d.parts[c.partId]?.mechanical?.edgeConnector; return e ? [e.zCenter + Math.max(6.6, e.h) / 2 + m.openingClearanceMm] : []; });
  for (let k = 1; k > 0.1; k -= 0.05) {
    const a = look.edge * k, drop = (x: number) => (x >= a ? 0 : look.round ? a - Math.sqrt(a * a - (a - x) ** 2) : a - x);
    if (a <= r - 0.3 && ports.every((z) => top - drop(0.7) - z >= m.process.minFeatureMm && top - drop(planCase(d).wallMm) - z >= m.process.minWallMm)) return a;
  }
  return 0;
}

export function buildSketch(d: Design): THREE.Group {
  const root = new THREE.Group();
  const m = d.mechanical, { gapMm, wallMm } = planCase(d), w = d.board.widthMm + 2 * (gapMm + wallMm), dep = d.board.heightMm + 2 * (gapMm + wallMm), t = d.board.thicknessMm;
  const cx = d.board.widthMm / 2, cy = d.board.heightMm / 2;
  const parts = placedParts(d);
  const top = topOf(d), caps = buttonCaps(d);
  const bottom = -(t + m.underBoardMm + wallMm);
  const body = mat("body", m.color.body), base = mat("base", m.color.base), accent = mat("accent", m.color.accent, { roughness: 0.5 });
  const green = mat("board", "#1f5d4a", { roughness: 0.55 }), dark = mat("module", "#22272b"), metal = mat("metal", "#b9bec2", { metalness: 0.9, roughness: 0.35 }), brass = mat("brass", "#c9a45c", { metalness: 0.8, roughness: 0.4 });

  const node = (name: string, extras: Record<string, unknown>) => { const g = new THREE.Group(); g.name = name; g.userData = extras; root.add(g); return g; };
  const add = (g: THREE.Object3D, geo: THREE.BufferGeometry, material: THREE.Material, x = 0, y = 0, z = 0) => { const mesh = new THREE.Mesh(geo, material); mesh.position.set(x, y, z); mesh.castShadow = mesh.receiveShadow = true; g.add(mesh); return mesh; };

  // Case, top half: a plate with real openings inside a skin that has the edges of the chosen style.
  const r = m.cornerRadiusMm, look = LOOK[m.style], slope = Math.tan((m.tiltDeg * Math.PI) / 180);
  const edge = topEdge(d, look, top, r), foot = Math.min(look.foot, wallMm - 0.8), inset = Math.min(look.inset, wallMm - 0.8);
  const seam = look.tray ? Math.min(TRAY_SEAM, top - 3.4) : Math.min(bottom + REVEAL, -t - 2.6);
  const level = (y: number) => () => y, out = (i: number) => ring(w, dep, r, i, !!look.ribs), plain = (i: number) => ring(w, dep, r, i, false);
  const lap = Math.max(edge - 0.1, 0);        // a hair over the skin, so no gap shows between them
  const flat = (i: number) => roundedRect(w - 2 * i, dep - 2 * i, Math.max(r - i, 0.3)), plate = flat(lap);
  // A keyboard has one opening around all its keys, with the plate seen inside it.
  const field = m.keyPlate;
  if (field) plate.holes.push(new THREE.Path(roundedRect(field.w + 0.6, field.h + 0.6, 1.5).getPoints(8).map((v) => new THREE.Vector2(v.x + field.x + field.w / 2 - cx, v.y + cy - field.y - field.h / 2)).reverse()));
  for (const p of parts) {
    if (!p.opening || (field && p.part.category === "switch")) continue;
    const { x, y, h: oh, shape } = p.opening, ow = caps.get(p.component.ref) ?? p.opening.w, c = m.openingClearanceMm;
    const hole = shape === "circle" ? new THREE.Path().absarc(x - cx, cy - y, ow / 2 + c, 0, Math.PI * 2, true) : new THREE.Path(roundedRect(ow + 2 * c, oh + 2 * c, 0.8).getPoints(4).map((v) => new THREE.Vector2(v.x + x - cx, v.y + cy - y)).reverse());
    plate.holes.push(hole);
  }
  // A little behind the face, so it never shows through the skin.
  const wall = () => { const s = roundedRect(w - 2 * wallMm + 0.6, dep - 2 * wallMm + 0.6, Math.max(0.5, r - wallMm + 0.3)); s.holes.push(new THREE.Path(roundedRect(w - 2 * wallMm, dep - 2 * wallMm, Math.max(0.5, r - wallMm)).getPoints(16).reverse())); return s; };
  const topShell = node("enclosure_top", { ref: "enclosure_top", label: "Top case", kind: "shell", explode: [0, 0.05, 0] });
  const steps = look.round && edge ? 8 : 1;
  add(topShell, skin([
    [{ ring: out(wallMm), y: level(seam) }, { ring: out(foot), y: level(seam) }],
    [{ ring: out(foot), y: level(seam) }, { ring: out(0), y: level(seam + foot) }],
    [{ ring: out(0), y: level(seam + foot) }, { ring: out(0), y: level(top - edge) }],
    Array.from({ length: steps + 1 }, (_, k) => { const a = (k / steps) * (Math.PI / 2); return look.round ? { ring: out(edge * (1 - Math.cos(a))), y: level(top - edge * (1 - Math.sin(a))) } : { ring: out(k ? edge : 0), y: level(k ? top : top - edge) }; }),
  ]), body);
  add(topShell, slab(plate, wallMm), body, 0, top - wallMm, 0);
  add(topShell, slab(wall(), top - wallMm - seam), body, 0, seam, 0);
  const baseShell = node("enclosure_base", { ref: "enclosure_base", label: "Bottom case", kind: "shell", explode: [0, -0.032, 0] });
  const under = (y: number) => (v: THREE.Vector2) => y - (v.y + dep / 2) * slope;     // the floor drops towards the rear when tilted
  const lid = (i: number, y: (v: THREE.Vector2) => number, up: boolean) => {
    const g = new THREE.ShapeGeometry(roundedRect(w - 2 * i, dep - 2 * i, Math.max(r - i, 0.3)), 12), q = g.attributes.position as THREE.BufferAttribute;
    for (let k = 0; k < q.count; k++) { const v = new THREE.Vector2(q.getX(k), q.getY(k)); q.setXYZ(k, v.x, y(v), -v.y); }
    if (!up) { const ix = g.index!; for (let k = 0; k < ix.count; k += 3) { const a = ix.getX(k); ix.setX(k, ix.getX(k + 1)); ix.setX(k + 1, a); } }
    g.computeVertexNormals();
    return g;
  };
  const cut = Math.min(look.baseEdge, look.tray ? 9 : seam - bottom - 0.4);
  add(baseShell, skin([
    [{ ring: plain(inset + cut), y: under(bottom) }, { ring: plain(inset), y: under(bottom + cut) }],
    [{ ring: plain(inset), y: under(bottom + cut) }, { ring: plain(inset), y: level(seam) }],
    [{ ring: plain(inset), y: level(seam) }, { ring: plain(wallMm), y: level(seam) }],
  ]), base);
  add(baseShell, lid(inset + cut, under(bottom), false), base);
  add(baseShell, lid(wallMm - 0.3, look.tray ? under(bottom + wallMm) : level(Math.min(seam, bottom + wallMm)), true), base);
  if (look.tray) add(baseShell, slab(wall(), seam - bottom - wallMm), base, 0, bottom + wallMm, 0);
  for (const h of d.board.mountingHoles) add(baseShell, new THREE.CylinderGeometry(2.6, 2.6, m.underBoardMm, 20), base, h.x - cx, -t - m.underBoardMm / 2, h.y - cy);

  const pcb = node("pcb", { ref: "pcb", label: "Circuit board", kind: "board", explode: [0, 0, 0] });
  const outline = roundedRect(d.board.widthMm, d.board.heightMm, d.board.cornerRadiusMm);
  for (const h of d.board.mountingHoles) outline.holes.push(new THREE.Path().absarc(h.x - cx, cy - h.y, h.drillMm / 2, 0, Math.PI * 2, true));
  add(pcb, slab(outline, t), green, 0, -t, 0);

  if (field) add(node("key_plate", { ref: "key_plate", label: "Key plate", kind: "plate", explode: [0, 0.03, 0] }), new THREE.BoxGeometry(field.w - 0.4, field.thicknessMm, field.h - 0.4), base, field.x + field.w / 2 - cx, field.topZMm - field.thicknessMm / 2, field.y + field.h / 2 - cy);

  for (const p of parts) {
    const { ref } = p.component, x = p.body.x - cx, z = p.body.y - cy, { w: bw, h: bh, z: bz } = p.body, cat = p.part.category;
    const g = node(ref, { ref, partId: p.part.id, label: p.component.label ?? p.part.name, kind: cat, explode: [0, cat === "resistor" || cat === "mcu-module" ? 0.012 : 0.022, 0] });
    if (cat === "switch") {
      if (p.opening?.shape === "circle") {
        // A low push button under a printed round cap, as the CAD engine draws it.
        const capR = caps.get(ref)! / 2;
        add(g, new RoundedBoxGeometry(bw, bz * 0.6, bh, 2, 0.6), dark, x, bz * 0.3, z);
        const cap = node(`${ref}_cap`, { ref, label: p.component.label, kind: "button", explode: [0, 0.075, 0] });
        add(cap, new THREE.CylinderGeometry(capR - 0.5, capR, top + 1.4 - bz, 48), accent, x, (top + 1.4 + bz) / 2, z);
        continue;
      }
      add(g, new RoundedBoxGeometry(Math.min(bw, 14), bz * 0.62, Math.min(bh, 14), 2, 0.8), dark, x, bz * 0.31, z);
      add(g, new THREE.BoxGeometry(4, bz * 0.5, 4), accent, x, bz * 0.72, z);
      const cap = node(`${ref}_cap`, { ref, label: p.component.label, kind: "keycap", explode: [0, 0.075, 0] });
      const geo = new RoundedBoxGeometry(17.6, 7.4, 17.6, 4, 1.5), pos = geo.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < pos.count; i++) if (pos.getY(i) > 0) { pos.setX(i, pos.getX(i) * 0.82); pos.setZ(i, pos.getZ(i) * 0.82 - 0.4); }
      geo.computeVertexNormals();
      add(cap, geo, ref === "SW1" ? accent : base, x, top + 5.6, z);
    } else if (cat === "encoder") {
      add(g, new THREE.BoxGeometry(bw, bz, bh), metal, x, bz / 2, z);
      add(g, new THREE.CylinderGeometry(3, 3, 13, 24), metal, x, bz + 6.5, z);
      const knob = node(`${ref}_knob`, { ref, label: p.component.label, kind: "knob", explode: [0, 0.075, 0] });
      knob.position.set(x, 0, z);
      const kr = (p.part.mechanical?.accessoryDiameter ?? 16) / 2;
      add(knob, new THREE.CylinderGeometry(kr - 0.5, kr, 13, 64), accent, 0, top + 7.5, 0);
      add(knob, new THREE.CylinderGeometry(kr - 1.6, kr - 0.9, 0.7, 64), accent, 0, top + 14.2, 0);
      add(knob, new THREE.BoxGeometry(1.3, 0.5, kr * 0.62), base, 0, top + 14.5, -kr * 0.5);
    } else if (cat === "display") {
      const glassZ = top - wallMm - 0.6, o = p.opening ?? { x: p.body.x, y: p.body.y, w: bw, h: bh };
      add(g, new THREE.BoxGeometry(bw, 1.4, bh), mat("oledBoard", "#1d3b57"), x, glassZ - 1.6, z);
      add(g, new THREE.BoxGeometry(o.w + 3, 1, o.h + 5), mat("glass", "#0b0d0f", { roughness: 0.12, metalness: 0.2 }), o.x - cx, glassZ - 0.45, o.y - cy);
      const screen = node(`${ref}_screen`, { ref, label: "Screen", kind: "screen", explode: [0, 0.022, 0] });
      const plane = new THREE.PlaneGeometry(o.w - 0.8, o.h - 0.8).rotateX(-Math.PI / 2);
      add(screen, plane, mat("screen", "#07090a", { roughness: 0.2 }), o.x - cx, glassZ + 0.1, o.y - cy);
    } else if (cat === "led") {
      const lens = node(`${ref}_lens`, { ref, label: p.component.label ?? "Light", kind: "lens", explode: [0, 0.022, 0] });
      add(lens, new THREE.SphereGeometry(2.5, 24, 16), mat("lens", "#f4f0de", { roughness: 0.3 }), x, Math.max(bz, top - 1), z);
    } else if (cat === "mcu-module") {
      add(g, new THREE.BoxGeometry(bw, 1, bh), mat("module", "#2b6a57"), x, 2.6, z);
      add(g, new THREE.BoxGeometry(7, 1, 7), dark, x + 2, 3.6, z);
      add(g, new THREE.BoxGeometry(7, 2.7, 8), metal, p.placement.rotation % 180 ? p.body.x - bw / 2 - cx + 2.5 : x, 4.2, p.placement.rotation % 180 ? z : p.body.y - bh / 2 - cy + 3);
      add(g, new THREE.BoxGeometry(bw * 0.92, 2.2, 2), brass, x, 1.1, z - bh / 2 + 1.6);
      add(g, new THREE.BoxGeometry(bw * 0.92, 2.2, 2), brass, x, 1.1, z + bh / 2 - 1.6);
    } else if (cat === "buzzer") {
      add(g, new THREE.CylinderGeometry(bw / 2, bw / 2, bz, 40), dark, x, bz / 2, z);
    } else {
      const long = bw >= bh;
      const geo = cat === "resistor" ? new THREE.CapsuleGeometry(Math.min(bw, bh) / 2, Math.max(bw, bh) - Math.min(bw, bh), 6, 16) : new THREE.BoxGeometry(bw, bz, bh);
      if (cat === "resistor") geo.rotateZ(Math.PI / 2).rotateY(long ? 0 : Math.PI / 2);
      add(g, geo, cat === "resistor" ? mat("resistor", "#d9c39a") : dark, x, cat === "resistor" ? Math.min(bw, bh) / 2 : bz / 2, z);
    }
  }
  d.board.mountingHoles.forEach((h, i) => {
    const g = node(`screw_${i + 1}`, { ref: `screw_${i + 1}`, label: "Screw", kind: "fastener", explode: [0, -0.055, 0] });
    add(g, new THREE.CylinderGeometry(m.fastener.headDiameterMm / 2, m.fastener.headDiameterMm / 2, m.fastener.headHeightMm, 24), metal, h.x - cx, bottom + 1, h.y - cy);
  });

  root.rotation.x = (m.tiltDeg * Math.PI) / 180;      // the whole device leans toward the viewer
  root.scale.setScalar(MM);
  const outer = new THREE.Group();
  outer.add(root);
  return outer;
}
