import type { Part, Placement, Rect } from "@matterwright/ir";

/** KiCad rotation: counter-clockwise on screen, in a y-down frame. */
export function rotate(x: number, y: number, deg: number): { x: number; y: number } {
  const r = (deg * Math.PI) / 180;
  const c = Math.round(Math.cos(r) * 1e12) / 1e12, s = Math.round(Math.sin(r) * 1e12) / 1e12;
  return { x: x * c + y * s, y: -x * s + y * c };
}

export function placedRect(rect: Pick<Rect, "x" | "y" | "w" | "h">, p: Pick<Placement, "x" | "y" | "rotation">): Rect {
  const c = rotate(rect.x, rect.y, p.rotation);
  const swap = Math.abs(p.rotation % 180) === 90;
  return { x: p.x + c.x, y: p.y + c.y, w: swap ? rect.h : rect.w, h: swap ? rect.w : rect.h };
}

/** Footprint anchor position that puts the courtyard centre at (cx, cy). */
export function anchorFor(part: Part, cx: number, cy: number, rotation: number): { x: number; y: number } {
  const cy0 = part.mechanical!.courtyard;
  const c = rotate(cy0.x, cy0.y, rotation);
  return { x: round(cx - c.x), y: round(cy - c.y) };
}

export const round = (v: number, step = 0.01): number => Math.round(Math.round(v / step) * step * 1e4) / 1e4;

export const overlaps = (a: Rect, b: Rect, gap = 0): boolean =>
  Math.abs(a.x - b.x) * 2 < a.w + b.w + 2 * gap - 1e-6 && Math.abs(a.y - b.y) * 2 < a.h + b.h + 2 * gap - 1e-6;

export const courtyardSize = (part: Part, rotation = 0): { w: number; h: number } => {
  const c = part.mechanical!.courtyard;
  return rotation % 180 === 0 ? { w: c.w, h: c.h } : { w: c.h, h: c.w };
};
