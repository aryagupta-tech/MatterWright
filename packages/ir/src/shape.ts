import type { Design } from "./design.ts";

/**
 * Planned outside size of the case, used for estimates and sketches before the
 * CAD engine has run. It follows the same clearances the engine applies, but it
 * is a plan: the size that counts is the one measured on the exported solids.
 */
export interface CasePlan { widthMm: number; depthMm: number; heightMm: number; /** Outer top face above the board. */ topMm: number; /** Board edge to inner wall. */ gapMm: number }

const PLUG_H = 6.6; // opening for a USB cable plug
export function planCase(d: Design): CasePlan {
  const m = d.mechanical, W = d.board.widthMm, H = d.board.heightMm, wall = m.wallMm, minWall = m.process.minWallMm;
  const air = Math.max(0.3, Math.min(m.boardClearanceMm, m.openingClearanceMm));
  let gap = m.boardClearanceMm;
  const inner = Math.max(m.cornerRadiusMm - wall, 0.8), corner = d.board.cornerRadiusMm;
  if (inner > corner + gap) gap = (gap + (inner - corner) * (Math.SQRT2 - 1)) / Math.SQRT2 + 0.02;

  let top = 1.2 * m.fastener.screwDiameterMm + 0.5 + Math.max(1, minWall);
  for (const c of d.components) {
    const part = d.parts[c.partId], g = part?.mechanical, p = d.board.placements.find((x) => x.ref === c.ref);
    if (!g) continue;
    const use = g.panelOpening?.purpose;
    top = Math.max(top, use === "keycap" ? (g.panelOpening!.shape === "circle" ? g.body.z + 1.45 + wall : g.panelZ ?? 5)
      : use === "screen" ? g.body.z + air + Math.min(wall, Math.max(minWall, 1.2)) + 0.4
      : (use === "light" && part!.category === "led") || use === "shaft" ? g.panelZ ?? 0
      : g.body.z + air + wall);
    const e = g.edgeConnector;
    if (!e || !p) continue;
    top = Math.max(top, e.zCenter + Math.max(PLUG_H, e.h) / 2 + m.openingClearanceMm + Math.max(minWall, 1.6) + 0.8);
    // A connector that overhangs the board pushes the wall out.
    const a = (p.rotation * Math.PI) / 180, x = p.x + e.x * Math.cos(a) + e.y * Math.sin(a), y = p.y - e.x * Math.sin(a) + e.y * Math.cos(a);
    gap = Math.max(gap, air - Math.min(x, y, W - x, H - y));
  }
  const width = W + 2 * (gap + wall), depth = H + 2 * (gap + wall), height = top + d.board.thicknessMm + m.underBoardMm + wall;
  const tilt = (m.tiltDeg * Math.PI) / 180;
  return { widthMm: width, depthMm: depth * Math.cos(tilt) + height * Math.sin(tilt), heightMm: (height + depth * Math.tan(tilt)) * Math.cos(tilt), topMm: top, gapMm: gap };
}
