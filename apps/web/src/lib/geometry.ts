import { planCase, type Component, type Design, type Part, type Placement } from "@matterwright/ir";

/** A rectangle in board coordinates: mm, origin top-left, y down, x/y = centre. */
export interface BoardRect { x: number; y: number; w: number; h: number }

/** Footprint-frame point to board frame. Rotation is counter-clockwise in a y-down frame (KiCad). */
export function toBoard(p: Pick<Placement, "x" | "y" | "rotation">, x: number, y: number): [number, number] {
  const a = (p.rotation * Math.PI) / 180;
  return [p.x + x * Math.cos(a) + y * Math.sin(a), p.y - x * Math.sin(a) + y * Math.cos(a)];
}
export function rectToBoard(p: Placement, r: BoardRect): BoardRect {
  const [x, y] = toBoard(p, r.x, r.y);
  const quarter = Math.abs(Math.round(p.rotation / 90)) % 2 === 1;
  return { x, y, w: quarter ? r.h : r.w, h: quarter ? r.w : r.h };
}

export interface Placed { component: Component; part: Part; placement: Placement; body: BoardRect & { z: number }; opening: (BoardRect & { shape: "rect" | "circle"; purpose: string }) | null }
export function placedParts(d: Design): Placed[] {
  return d.components.flatMap((component) => {
    const part = d.parts[component.partId];
    const placement = d.board.placements.find((p) => p.ref === component.ref);
    if (!part?.mechanical || !placement) return [];
    const m = part.mechanical;
    return [{
      component, part, placement,
      body: { ...rectToBoard(placement, m.body), z: m.body.z },
      opening: m.panelOpening ? { ...rectToBoard(placement, m.panelOpening), shape: m.panelOpening.shape, purpose: m.panelOpening.purpose } : null,
    }];
  });
}

/** Diameter of the printed cap on each push button, by the engine's rule: as big as the spacing allows, up to 12 mm. */
export function buttonCaps(d: Design): Map<string, number> {
  const all = placedParts(d).filter((p) => p.part.category === "switch" && p.opening?.shape === "circle");
  return new Map(all.map((p) => {
    const near = Math.min(99, ...all.filter((o) => o !== p).map((o) => Math.hypot(o.body.x - p.body.x, o.body.y - p.body.y)));
    return [p.component.ref, Math.max(6, p.opening!.w, Math.min(12, near - 5.4))];
  }));
}
/** Outer face of the lid above the board, by the shared planning rule. */
export const topOf = (d: Design): number => planCase(d).topMm;
/** Planned size, used only for sketches; measured sizes come from evidence. */
export function sketchSize(d: Design): { w: number; d: number; h: number } {
  const p = planCase(d);
  return { w: p.widthMm, d: p.depthMm, h: p.heightMm };
}

/** Case size from evidence when a check measured it, else the sketch arithmetic. */
export function caseSize(d: Design, evidence: { measurements: { name: string; value: number; unit: string }[]; result: string; origin?: string }[] = []): { w: number; d: number; h: number; measured: boolean } {
  const find = (re: RegExp) => {
    for (const e of evidence) if (e.result !== "NOT_RUN") for (const m of e.measurements) if (m.unit === "mm" && re.test(m.name)) return m.value;
    return undefined;
  };
  const w = find(/^(overall |outer |case |enclosure )?width/i), dep = find(/^(overall |outer |case |enclosure )?depth/i), h = find(/^(overall |outer |case |enclosure )?height/i);
  if (w !== undefined && dep !== undefined && h !== undefined) return { w, d: dep, h, measured: true };
  return { ...sketchSize(d), measured: false };
}
