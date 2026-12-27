import { planCase, type CandidateView, type Design } from "@matterwright/ir";

/** What someone sees looking down at the lid: each control where the design places it, in mm from the middle of the board. */
export function faceOf(d: Design): NonNullable<CandidateView["face"]> {
  const r = (v: number) => Math.round(v * 10) / 10;
  const seen = d.components.flatMap((c) => {
    const part = d.parts[c.partId], at = d.board.placements.find((p) => p.ref === c.ref), m = part?.mechanical, o = m?.panelOpening;
    if (!part || !m || !o || !at) return [];
    const a = (at.rotation * Math.PI) / 180, quarter = Math.abs(Math.round(at.rotation / 90)) % 2 === 1;
    // Footprint to board: counter-clockwise, y down, as in KiCad.
    const x = at.x + o.x * Math.cos(a) + o.y * Math.sin(a) - d.board.widthMm / 2, y = at.y - o.x * Math.sin(a) + o.y * Math.cos(a) - d.board.heightMm / 2;
    return [{ part, m, o, x, y, w: quarter ? o.h : o.w, h: quarter ? o.w : o.h }];
  });
  const round = seen.filter((s) => s.part.category === "switch" && s.o.shape === "circle");
  const controls = seen.flatMap((s) => {
    const make = (kind: NonNullable<CandidateView["face"]>["controls"][number]["kind"], w = s.w, h = s.h) => [{ kind, x: r(s.x), y: r(s.y), w: r(w), h: r(h) }];
    if (s.part.category === "switch") {
      if (s.o.shape === "rect") return make("key", 18, 18);
      // The same rule the case uses for printed caps: as large as the spacing allows, up to 12 mm.
      const near = Math.min(99, ...round.filter((q) => q !== s).map((q) => Math.hypot(q.x - s.x, q.y - s.y)));
      const cap = Math.max(6, s.o.w, Math.min(12, near - 5.4));
      return make("button", cap, cap);
    }
    if (s.part.category === "encoder") { const k = s.m.accessoryDiameter ?? s.o.w; return make("knob", k, k); }
    return s.part.category === "display" ? make("screen") : s.part.category === "led" ? make("light") : [];
  });
  const p = planCase(d);
  return { w: r(p.widthMm), h: r(p.depthMm), radius: d.mechanical.cornerRadiusMm, body: d.mechanical.color.body, accent: d.mechanical.color.accent, controls };
}
