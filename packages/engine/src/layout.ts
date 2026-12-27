import type { Board, Part, Placement, Rect } from "@matterwright/ir";
import { anchorFor, courtyardSize, overlaps, placedRect, round } from "./geometry.ts";

/**
 * Deterministic placement. User-facing parts go on a panel grid; every
 * arrangement in a small family is generated and scored, then passives are
 * dropped into the nearest free space beside the part they serve.
 */
export interface LayoutItem { ref: string; part: Part; near?: string }
export interface LayoutInput {
  mcu: LayoutItem;
  buttons: LayoutItem[];
  encoders: LayoutItem[];
  display: LayoutItem | null;
  /** LEDs and sensors: visible, but small. */
  small: LayoutItem[];
  passives: LayoutItem[];
  style: "wide" | "compact";
}
export interface LayoutResult { widthMm: number; heightMm: number; placements: Placement[]; holes: Board["mountingHoles"]; score: number; arrangement: string }

export const LAYOUT = {
  gap: 1.0,
  /** Side margin that leaves room for the corner screws. */
  inset: 8,
  frontMargin: 2.5,
  rearMargin: 2.5,
  holeOffset: 4,
  holeDrill: 2.7,
  holeKeepout: 6.4,
  edgeKeepout: 1.5,
  /** A climate sensor or a buzzer sits under a field of vent slots, which needs its own area of the top face. */
  ventWidth: 17,
  ventHeight: 14,
  /** Clearance on both sides, the funnel around a recessed light and half a printable web. */
  openingRim: 7,
} as const;

interface Cell { items: { ref: string; part: Part; cx: number; cy: number }[]; w: number; h: number }

/** Room a part needs on the top face: its courtyard, or its opening plus the plastic around it. */
const faceSize = (part: Part): { w: number; h: number } => {
  const s = courtyardSize(part), o = part.mechanical?.panelOpening;
  if (part.category === "sensor" || o?.purpose === "vent") return { w: Math.max(s.w, LAYOUT.ventWidth), h: Math.max(s.h, LAYOUT.ventHeight) };
  return o ? { w: Math.max(s.w, o.w + LAYOUT.openingRim), h: Math.max(s.h, o.h + LAYOUT.openingRim) } : s;
};

const single = (it: LayoutItem): Cell => {
  const { w, h } = faceSize(it.part);
  return { items: [{ ref: it.ref, part: it.part, cx: w / 2, cy: h / 2 }], w, h };
};

/** Uniform grid of identical controls. The gap keeps neighbouring pads apart where they reach the courtyard edge. */
function grid(items: LayoutItem[], cols: number): Cell {
  const size = courtyardSize(items[0]!.part), w = size.w + LAYOUT.gap, h = size.h + LAYOUT.gap;
  const rows = Math.ceil(items.length / cols);
  return {
    items: items.map((it, i) => ({ ref: it.ref, part: it.part, cx: (i % cols) * w + w / 2, cy: Math.floor(i / cols) * h + h / 2 })),
    w: cols * w,
    h: rows * h,
  };
}

const stack = (cells: Cell[]): Cell => {
  const w = Math.max(...cells.map((c) => c.w));
  let y = 0;
  const items: Cell["items"] = [];
  for (const c of cells) {
    for (const i of c.items) items.push({ ...i, cx: i.cx + (w - c.w) / 2, cy: i.cy + y });
    y += c.h + LAYOUT.gap;
  }
  return { items, w, h: y - LAYOUT.gap };
};

/** Row of cells, centred vertically, spread to fill `width` when it is wider than the content. */
function row(cells: Cell[], width = 0): Cell {
  const content = cells.reduce((s, c) => s + c.w, 0);
  const gaps = Math.max(1, cells.length - 1);
  const gap = Math.max(LAYOUT.gap, cells.length > 1 ? (width - content) / gaps : 0);
  const h = Math.max(...cells.map((c) => c.h));
  const total = content + gap * (cells.length - 1);
  let x = cells.length === 1 ? Math.max(0, (width - total) / 2) : 0;
  const items: Cell["items"] = [];
  for (const c of cells) {
    for (const i of c.items) items.push({ ...i, cx: i.cx + x, cy: i.cy + (h - c.h) / 2 });
    x += c.w + gap;
  }
  return { items, w: Math.max(total, width), h };
}

export function layout(input: LayoutInput): LayoutResult {
  const { mcu, buttons, encoders, display, small, passives, style } = input;
  const mcuCell = single(mcu);
  const n = buttons.length;
  const results: LayoutResult[] = [];
  const colsOptions = n === 0 ? [0] : Array.from({ length: n }, (_, i) => i + 1).filter((c) => Math.ceil(n / c) * c - n < c && c <= 6);
  const smallCell = small.length ? (small.length > 2 ? row(small.map(single)) : stack(small.map(single))) : null;

  for (const cols of colsOptions) {
    for (const encoderBeside of encoders.length && n ? [false, true] : [false]) {
      for (const mcuColumn of [true, false]) {
        const keys = n ? grid(buttons, cols) : null;
        const encs = encoders.map(single);
        const frontParts = [keys, ...(encoderBeside ? [stack(encs)] : [])].filter((c): c is Cell => !!c);
        const upperParts = [display ? single(display) : null, smallCell, ...(encoderBeside ? [] : encs)].filter((c): c is Cell => !!c);
        const natural = Math.max(row(frontParts.length ? frontParts : [{ items: [], w: 0, h: 0 }]).w, upperParts.length ? row(upperParts).w : 0);
        const items: Cell["items"] = [];
        let w: number, h: number;
        if (mcuColumn) {
          // Controller in its own column at the left, USB leaving at the rear edge.
          const right = [upperParts.length ? row(upperParts, natural) : null, frontParts.length ? row(frontParts, natural) : null].filter((c): c is Cell => !!c);
          const block = right.length ? stack(right) : { items: [], w: 0, h: 0 };
          for (const i of mcuCell.items) items.push(i);
          for (const i of block.items) items.push({ ...i, cx: i.cx + mcuCell.w + LAYOUT.gap, cy: i.cy + LAYOUT.rearMargin });
          w = mcuCell.w + LAYOUT.gap + block.w;
          h = Math.max(mcuCell.h, block.h + LAYOUT.rearMargin);
        } else {
          // Controller shares the rear row.
          const width = Math.max(natural, row([mcuCell, ...upperParts]).w);
          const rear = row([mcuCell, ...upperParts], width);
          for (const i of rear.items) items.push(i.ref === mcu.ref ? { ...i, cy: mcuCell.h / 2 } : { ...i, cy: i.cy + LAYOUT.rearMargin });
          const front = frontParts.length ? row(frontParts, width) : null;
          const rearH = rear.h + LAYOUT.rearMargin;
          if (front) for (const i of front.items) items.push({ ...i, cy: i.cy + rearH + LAYOUT.gap });
          w = width;
          h = rearH + (front ? LAYOUT.gap + front.h : 0);
        }
        const res = finish(items, w, h, mcu, passives, style, `${mcuColumn ? "column" : "row"}/${cols}${encoderBeside ? "/beside" : ""}`);
        if (res) results.push(res);
      }
    }
  }
  results.sort((a, b) => a.score - b.score || (a.arrangement < b.arrangement ? -1 : 1));
  const best = results[0];
  if (!best) throw new Error("no arrangement could be placed");
  return best;
}

function finish(items: Cell["items"], w: number, h: number, mcu: LayoutItem, passives: LayoutItem[], style: "wide" | "compact", arrangement: string): LayoutResult | null {
  const W = round(Math.ceil((w + 2 * LAYOUT.inset) * 2) / 2);
  const base = Math.ceil((h + LAYOUT.frontMargin) * 2) / 2;
  const c = mcu.part.mechanical!.courtyard, body = mcu.part.mechanical!.body;
  // Move the controller up so its board edge, not its courtyard, meets the rear edge.
  const lift = body.y - body.h / 2 - (c.y - c.h / 2);
  for (let extra = 0; extra <= 16; extra += 2) {
    const H = round(base + extra);
    const placements: Placement[] = items.map((i) => ({ ref: i.ref, ...anchorFor(i.part, i.cx + LAYOUT.inset, i.cy - (i.ref === mcu.ref ? lift : 0), 0), rotation: 0, side: "top" }));
    const parts = new Map(items.map((i) => [i.ref, i.part]));
    const o = LAYOUT.holeOffset;
    const holes = [[o, o], [W - o, o], [o, H - o], [W - o, H - o]].map(([x, y]) => ({ x: round(x!), y: round(y!), drillMm: LAYOUT.holeDrill, keepoutMm: LAYOUT.holeKeepout }));
    const taken: Rect[] = placements.map((p) => placedRect(parts.get(p.ref)!.mechanical!.courtyard, p));
    const holeRects = holes.map((q) => ({ x: q.x, y: q.y, w: q.keepoutMm, h: q.keepoutMm }));
    if (holeRects.some((q) => taken.some((t) => overlaps(q, t)))) continue;
    taken.push(...holeRects);
    if (!placePassives(passives, placements, parts, taken, W, H)) continue;
    const aspect = Math.max(W / H, H / W);
    const score = style === "compact" ? W * H * (1 + 0.15 * Math.max(0, aspect - 1.4)) : H * 1000 + W;
    return { widthMm: W, heightMm: H, placements: [...placements].sort((a, b) => (a.ref < b.ref ? -1 : 1)), holes, score, arrangement };
  }
  return null;
}

function placePassives(passives: LayoutItem[], placements: Placement[], parts: Map<string, Part>, taken: Rect[], W: number, H: number): boolean {
  const step = 0.5, e = LAYOUT.edgeKeepout;
  for (const it of passives) {
    const anchor = placements.find((p) => p.ref === it.near) ?? placements[0]!;
    const target = placedRect(parts.get(anchor.ref)!.mechanical!.courtyard, anchor);
    let best: { d: number; x: number; y: number; r: number } | null = null;
    for (const r of [0, 90]) {
      const s = courtyardSize(it.part, r);
      for (let y = e + s.h / 2; y <= H - e - s.h / 2; y += step) {
        for (let x = e + s.w / 2; x <= W - e - s.w / 2; x += step) {
          const d = Math.max(0, Math.abs(x - target.x) - target.w / 2) + Math.max(0, Math.abs(y - target.y) - target.h / 2);
          if (best && d >= best.d - 1e-9) continue;
          if (taken.some((t) => overlaps({ x, y, ...s }, t, 0.5))) continue;
          best = { d, x, y, r };
        }
      }
    }
    if (!best) return false;
    const p: Placement = { ref: it.ref, ...anchorFor(it.part, best.x, best.y, best.r), rotation: best.r, side: "top" };
    placements.push(p);
    parts.set(it.ref, it.part);
    taken.push(placedRect(it.part.mechanical!.courtyard, p));
  }
  return true;
}
