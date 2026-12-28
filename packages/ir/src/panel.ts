import { z } from "zod";
import type { Board, Design } from "./design.ts";
import type { Part, Rect } from "./part.ts";

/** Overrides are absolute KiCad footprint anchors, never screen coordinates. */
const coord = z.number().min(0).max(210);
export const Panel = z.object({
  widthMm: coord.min(20), heightMm: coord.min(20),
  moves: z.array(z.object({ ref: z.string().regex(/^(SW|ENC|DS|LED)[1-9][0-9]?$/), x: coord, y: coord })).max(21),
});
export type Panel = z.infer<typeof Panel>;

/** A single-colour print, separate from the solid. Only bounded rows of bits
 * cross the API. No markup, fonts, filenames or uploaded image bytes. */
export const Decal = z.object({
  x: coord, y: coord, widthMm: z.number().min(3).max(60), heightMm: z.number().min(1).max(30),
  rows: z.array(z.string().regex(/^[01]{1,160}$/)).min(1).max(48),
  ink: z.enum(["black", "white"]),
}).refine((d) => d.rows.every((r) => r.length === d.rows[0]!.length) && d.rows.some((r) => r.includes("1")), "Use a non-empty rectangular image");
export type Decal = z.infer<typeof Decal>;

export function panelBoard(b: Board, panel: Panel): Board {
  const { widthMm, heightMm, moves } = panel;
  return { ...b, widthMm, heightMm, panel,
    placements: b.placements.map((p) => ({ ...p, ...moves.find((m) => m.ref === p.ref) })),
    mountingHoles: b.mountingHoles.map((h) => ({ ...h,
      x: h.x > b.widthMm / 2 ? widthMm - (b.widthMm - h.x) : h.x,
      y: h.y > b.heightMm / 2 ? heightMm - (b.heightMm - h.y) : h.y,
    })),
  };
}

const touch = (a: Rect, b: Rect, gap: number) =>
  Math.abs(a.x - b.x) * 2 < a.w + b.w + 2 * gap - 1e-6 && Math.abs(a.y - b.y) * 2 < a.h + b.h + 2 * gap - 1e-6;

/** Fast planning checks shared by the drag handles and the proposal API.
 * All accepted edits still go through KiCad and the independent CAD checks. */
export function panelProblem(board: Board, parts: Map<string, Part>, decal?: Decal, radius = 0): string | null {
  const moves = board.panel?.moves ?? [];
  if (new Set(moves.map((m) => m.ref)).size !== moves.length) return "Move each control only once.";
  for (const m of moves) {
    const p = board.placements.find((x) => x.ref === m.ref);
    if (!p || p.rotation !== 0 || !parts.get(m.ref)?.mechanical?.panelOpening) return `Cannot move ${m.ref} in this layout. Reset the layout first.`;
  }
  const taken: (Rect & { ref: string })[] = [];
  const out = (r: Rect, gap: number) => r.x - r.w / 2 < gap || r.y - r.h / 2 < gap || r.x + r.w / 2 > board.widthMm - gap || r.y + r.h / 2 > board.heightMm - gap;
  const print = decal && { x: decal.x, y: decal.y, w: decal.widthMm, h: decal.heightMm };
  if (print && out(print, Math.max(2.5, radius * 0.35))) return "Move the print away from the curved edge.";
  for (const p of board.placements) {
    const mech = parts.get(p.ref)?.mechanical;
    if (!mech) return `Missing dimensions for ${p.ref}.`;
    const place = (r: Rect) => p.rotation === 90 ? { x: p.x + r.y, y: p.y - r.x, w: r.h, h: r.w } : { ...r, x: p.x + r.x, y: p.y + r.y };
    const c = place(mech.courtyard);
    if (board.panel) {
      // Only the fixed controller is allowed to reach past the rear edge.
      if (p.ref === "U1" ? c.x - c.w / 2 < 0 || c.x + c.w / 2 > board.widthMm || c.y + c.h / 2 > board.heightMm : out(c, 1))
        return `${p.ref} needs more room at the edge.`;
      if (board.mountingHoles.some((h) => touch(c, { ...h, w: h.keepoutMm, h: h.keepoutMm }, 0))) return `${p.ref} is too close to a screw.`;
      const other = taken.find((t) => touch(c, t, 0.5));
      if (other) return `Leave space between ${p.ref} and ${other.ref}.`;
      taken.push({ ...c, ref: p.ref });
    }
    if (print && (mech.panelOpening || parts.get(p.ref)?.category === "sensor")) {
      const opening = place(mech.panelOpening ?? mech.body);
      const min = p.ref.startsWith("SW") ? 12 : p.ref.startsWith("ENC") ? 18 : mech.panelOpening?.purpose === "vent" || p.ref === "U2" ? 17 : 0;
      if (touch(print, { ...opening, w: Math.max(min, opening.w), h: Math.max(min, opening.h) }, 2)) return `Move the print clear of ${p.ref}.`;
    }
  }
  return null;
}

export const panelParts = (d: Design) => new Map(d.components.map((c) => [c.ref, d.parts[c.partId]!]));
export function decalSvg(d: Decal): string {
  const runs = d.rows.flatMap((row, y) => [...row.matchAll(/1+/g)].map((m) => `M${m.index} ${y}h${m[0].length}v1h-${m[0].length}z`));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${d.widthMm}mm" height="${d.heightMm}mm" viewBox="0 0 ${d.rows[0]!.length} ${d.rows.length}" preserveAspectRatio="none"><path fill="${d.ink}" d="${runs.join("")}"/></svg>\n`;
}
