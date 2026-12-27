import type { Board, Design, Mechanical, Part, Placement, Rect } from "@matterwright/ir";
import { anchorFor, overlaps, placedRect, rotate, round } from "./geometry.ts";
import type { LayoutItem } from "./layout.ts";

/**
 * Deterministic arrangement of a keyboard: a plain grid of 1u keys at the
 * front, the controller and any knobs in a zone behind it. One diode sits
 * between each switch and the row behind, under the plate.
 */
export const KEYS = {
  /** Distance between key centres. MX switches are drawn on a 1.27 mm grid; 15 steps of it. */
  pitch: 19.05,
  side: 1,
  holeOffset: 4, holeDrill: 2.7, holeKeepout: 6.4,
  /** Between a screw boss and the plate. */
  bossGap: 0.6,
  /** How far the USB mouth sticks out over the board. The wall then stands 1 mm off, which leaves the rests in the base thick enough to print. */
  usbOverhang: 0.6,
  legDiameter: 3,
  /** Longest stretch of board edge without a screw. */
  screwSpan: 120,
  settleUs: 5,
  maxKeys: 60,
} as const;

export interface KeyboardInput { minWallMm: number; mcu: LayoutItem; keys: LayoutItem[]; diodes: LayoutItem[]; encoders: LayoutItem[]; rows: number; cols: number; style: "wide" | "compact" }
export interface KeyboardResult {
  widthMm: number; heightMm: number; placements: Placement[]; holes: Board["mountingHoles"];
  keyGrid: NonNullable<Board["keyGrid"]>;
  keyPlate: NonNullable<Mechanical["keyPlate"]>;
}

/** A controller board longer than this can lie on its side to keep the keyboard shallow. */
export const canLieDown = (mcu: Part): boolean => (mcu.mechanical?.body.h ?? 0) > 30;

export function layoutKeyboard(input: KeyboardInput): KeyboardResult | { problem: string } {
  const { mcu, keys, diodes, encoders, rows, cols, style } = input;
  const P = KEYS.pitch, W = round(cols * P + 2 * KEYS.side), o = KEYS.holeOffset, half = KEYS.holeKeepout / 2;
  const placements: Placement[] = [], parts = new Map<string, Part>(), solid: Rect[] = [];
  const add = (it: LayoutItem, p: Omit<Placement, "ref" | "side">) => {
    const q: Placement = { ref: it.ref, ...p, side: "top" };
    placements.push(q);
    parts.set(it.ref, it.part);
    return placedRect(it.part.mechanical!.courtyard, q);
  };

  // Controller: on its side with USB at the left, or upright with USB at the rear.
  const c = mcu.part.mechanical!.courtyard, usb = mcu.part.mechanical!.edgeConnector;
  if (!usb) return { problem: `${mcu.part.name} has no USB connector in its part data` };
  const rotation = style === "compact" && canLieDown(mcu.part) ? 90 : 0, mouth = rotate(usb.x, usb.y, rotation), centre = rotate(c.x, c.y, rotation);
  const clearOfHoles = o + half + 0.3;
  const at = rotation
    ? { x: round(-KEYS.usbOverhang - mouth.x), y: round(clearOfHoles + c.w / 2 - centre.y) }
    : { x: round((encoders.length ? clearOfHoles + c.w / 2 : W / 2) - centre.x), y: round(-KEYS.usbOverhang - mouth.y) };
  const board = add(mcu, { ...at, rotation });
  solid.push(board);
  let zone = board.y + board.h / 2;

  // Knobs, from the right.
  encoders.forEach((it, i) => {
    const d = it.part.mechanical!, op = d.panelOpening ?? d.courtyard, r = (d.accessoryDiameter ?? 20) / 2;
    const top = clearOfHoles + (op.y - (d.courtyard.y - d.courtyard.h / 2));
    const y = Math.max(top, Math.min(20, zone - r));
    solid.push(add(it, { x: round(W - 14 - i * (2 * r + 6) - op.x), y: round(y - op.y), rotation: 0 }));
    zone = Math.max(zone, y + r + 0.5);
  });

  const y0 = round(zone + 1.6), x0 = KEYS.side, H = round(y0 + rows * P + KEYS.bossGap + half + o);
  keys.forEach((it, i) => {
    const x = x0 + ((i % cols) + 0.5) * P, y = y0 + (Math.floor(i / cols) + 0.5) * P;
    const b = it.part.mechanical!.body;
    add(it, { x: round(x - b.x), y: round(y - b.y), rotation: 0 });
    const d = diodes[i]!;
    // Anode towards the switch's second contact, midway between two rows of switches.
    add(d, { ...anchorFor(d.part, x, y - P / 2, 180), rotation: 180 });
  });

  // Screws along the front and rear edges only: the space between the switches is too narrow for a boss.
  const spans = W > KEYS.screwSpan ? 3 : 1;
  const holes: Board["mountingHoles"] = [];
  for (const y of [o, H - o]) for (let i = 0; i <= spans; i++) {
    const x = o + ((W - 2 * o) * i) / spans, q = { x, y, w: KEYS.holeKeepout, h: KEYS.holeKeepout };
    if (solid.some((s) => overlaps(q, s, 0.2))) {
      if (i === 0 || i === spans) return { problem: "There is no room for a screw at one of the rear corners" };
      continue;
    }
    holes.push({ x: round(x), y: round(y), drillMm: KEYS.holeDrill, keepoutMm: KEYS.holeKeepout });
  }
  for (let i = 0; i < solid.length; i++) for (let j = 0; j < i; j++) if (overlaps(solid[i]!, solid[j]!, 0.3)) return { problem: `A keyboard ${cols} keys wide has no room for this controller and ${encoders.length} knob${encoders.length === 1 ? "" : "s"} beside each other` };
  if (solid.some((s) => s.x + s.w / 2 > W || s.x - s.w / 2 < -4)) return { problem: `A keyboard ${cols} keys wide is too narrow for these parts` };

  // A leg at every second crossing of the gaps between keys, so each key has one at a corner.
  const supports: { x: number; y: number }[] = [], leg = KEYS.legDiameter / 2;
  for (let j = 0; j <= rows; j++) for (let i = 1; i < cols; i++) {
    if ((i + j) % 2) continue;
    supports.push({ x: round(x0 + i * P), y: round(y0 + j * P + (j === 0 ? leg : j === rows ? -leg : 0)) });
  }
  const cut = keys[0]!.part.mechanical!.plateCutout!;
  return {
    widthMm: W, heightMm: H, holes,
    placements: placements.sort((a, b) => (a.ref < b.ref ? -1 : 1)),
    keyGrid: { unitMm: P, origin: { x: x0, y: y0 }, keys: keys.map((k, i) => ({ ref: k.ref, x: i % cols, y: Math.floor(i / cols), w: 1 })) },
    // The clips take the nominal thickness and 0.1 mm more or less. Use that room where the print process needs a thicker wall.
    keyPlate: { thicknessMm: Math.max(cut.plateMm, Math.min(input.minWallMm, round(cut.plateMm + 0.1))), topZMm: cut.topZ, cutoutMm: cut.w, x: x0, y: y0, w: round(cols * P), h: round(rows * P), legDiameterMm: KEYS.legDiameter, supports },
  };
}

/** The keyboard part of the inputs, read back from a design. */
export function extractKeyboard(d: Design) {
  const m = d.firmware.matrix;
  if (!m) return undefined;
  const at = new Map(m.keys.map((k) => [k.ref, k.row * m.cols.length + k.col]));
  return { rows: m.rows.length, cols: m.cols.length, layers: (d.firmware.layers ?? []).map((l) => ({ name: l.name, keys: l.bindings.map((b) => ({ key: at.get(b.ref)!, action: b.action })) })) };
}
