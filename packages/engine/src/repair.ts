import { rupees, type CheckOutcome, type Design, type Operation } from "@matterwright/ir";
import { estimateMetrics, requirementProblems } from "./metrics.ts";
import { diffDesigns, preview, summarize, type Preview } from "./operations.ts";
import type { Catalog } from "./synthesize.ts";

export interface RepairOption { operations: Operation[]; summary: string; rationale: string; preview: Preview; addresses: string[] }

/** Checks a mechanical or layout change can plausibly fix. Anything else is escalated to a person. */
function moves(d: Design, failed: CheckOutcome[], live: Catalog): Operation[][] {
  const out: Operation[][] = [];
  const ids = new Set(failed.map((f) => f.checkId));
  const hit = (...p: string[]) => [...ids].some((i) => p.some((x) => i === x || i.startsWith(x)));
  const measured = (id: string) => failed.find((f) => f.checkId === id)?.measurements.find((m) => m.threshold !== undefined);
  const m = d.mechanical;
  if (hit("mech.min_wall", "engine.wall_too_thin")) {
    const need = measured("mech.min_wall")?.threshold ?? m.process.minWallMm;
    out.push([{ op: "set_mechanical", patch: { wallMm: Math.max(need + 0.4, Math.round((m.wallMm + 0.8) * 10) / 10) } }]);
    if (m.process.minWallMm > 1.2) out.push([{ op: "set_mechanical", patch: { processId: "mjf-pa12", wallMm: Math.max(m.wallMm, 1.6) } }]);
  }
  if (hit("mech.interference", "mech.clearance")) out.push([{ op: "set_mechanical", patch: { boardClearanceMm: Math.min(3, m.boardClearanceMm + 0.4), openingClearanceMm: Math.min(2, m.openingClearanceMm + 0.2) } }], [{ op: "set_layout", style: d.board.layoutStyle === "wide" ? "compact" : "wide" }]);
  if (hit("mech.openings")) out.push([{ op: "set_mechanical", patch: { openingClearanceMm: Math.min(2, m.openingClearanceMm + 0.3) } }]);
  if (hit("pcb.", "unrouted", "engine.eda", "engine.openings_too_close", "engine.opening_at_edge", "engine.boss_collision", "engine.part_overhang", "engine.geometry_failed")) out.push([{ op: "set_layout", style: d.board.layoutStyle === "wide" ? "compact" : "wide" }]);
  if (hit("engine.opening_at_edge", "engine.boss_collision", "engine.geometry_failed") && m.cornerRadiusMm > 3) out.push([{ op: "set_mechanical", patch: { cornerRadiusMm: 3 } }]);
  // Requirement, build volume and routing failures: search the neighbourhood of verified alternatives.
  if (hit("req.", "mech.build_volume", "pcb.", "elec.", "unrouted", "engine.infeasible_height")) {
    const used = new Set(d.components.map((c) => c.partId));
    for (const from of used) {
      const cat = d.parts[from]!.category;
      if (!["mcu-module", "switch", "encoder", "display", "sensor", "led", "buzzer"].includes(cat)) continue;
      for (const p of live.values()) if (p.category === cat && p.id !== from && p.status === "VERIFIED") out.push([{ op: "swap_part", fromPartId: from, toPartId: p.id }]);
    }
    out.push([{ op: "set_layout", style: d.board.layoutStyle === "wide" ? "compact" : "wide" }]);
    if (hit("req.") && m.tiltDeg > 0) out.push([{ op: "set_mechanical", patch: { tiltDeg: 0, style: "soft" } }]);
    if (hit("req.") && m.wallMm > m.process.minWallMm + 0.2) out.push([{ op: "set_mechanical", patch: { wallMm: m.process.minWallMm + 0.2 } }]);
    // Pairs, for limits no single change can reach.
    const singles = out.filter((o) => o.length === 1 && (o[0]!.op === "swap_part" || o[0]!.op === "set_layout"));
    for (let i = 0; i < singles.length; i++) for (let j = i + 1; j < singles.length; j++) {
      const a = singles[i]![0]!, b = singles[j]![0]!;
      if (a.op === "swap_part" && b.op === "swap_part" && a.fromPartId === b.fromPartId) continue;
      out.push([a, b]);
    }
  }
  return out;
}

/**
 * Bounded corrective proposals. Requirements and thresholds are never touched:
 * any move that would break a mandatory requirement is discarded, and if none
 * remain the failure is reported as needing a human decision.
 */
export function proposeRepairs(d: Design, failed: CheckOutcome[], live: Catalog, max = 3): { options: RepairOption[]; unrepairable: string[] } {
  const brokenBefore = new Map(requirementProblems(d).filter((p) => p.priority === "must").map((p) => [p.requirementId, p]));
  const seen = new Set<string>();
  const options: (RepairOption & { rank: number })[] = [];
  for (const ops of moves(d, failed, live).slice(0, 200)) {
    if (ops.some((o) => o.op === "set_requirement_value")) throw new Error("repair must not change requirements");
    const key = JSON.stringify(ops);
    if (seen.has(key)) continue;
    seen.add(key);
    const p = preview(d, ops, live);
    if (!p.design) continue;
    const broken = requirementProblems(p.design).filter((x) => x.priority === "must");
    if (broken.some((b) => !brokenBefore.has(b.requirementId))) continue;
    const fixesReq = [...brokenBefore.keys()].filter((id) => !broken.some((b) => b.requirementId === id));
    const nonReq = failed.filter((f) => !f.checkId.startsWith("req.")).map((f) => f.checkId);
    if (brokenBefore.size && !fixesReq.length && !nonReq.length) continue;
    const e = estimateMetrics(p.design), b = estimateMetrics(d);
    const change = diffDesigns(d, p.design).length;
    options.push({
      operations: ops, preview: p, addresses: [...fixesReq.map((id) => `req.${id}`), ...nonReq],
      summary: summarize(p.diff),
      rationale: `Keeps every mandatory requirement. Estimated cost ${e.unitCostUsd < b.unitCostUsd ? "−" : "+"}${rupees(Math.abs(e.unitCostUsd - b.unitCostUsd))}, width ${signed(e.widthMm - b.widthMm, "", " mm")}, depth ${signed(e.depthMm - b.depthMm, "", " mm")}. Affected parts are rebuilt and checked again.`,
      rank: broken.length * 1000 + ops.length * 50 + change + Math.max(0, e.unitCostUsd - b.unitCostUsd),
    });
  }
  options.sort((a, b) => a.rank - b.rank || (a.summary < b.summary ? -1 : 1));
  const chosen: RepairOption[] = options.slice(0, max).map(({ rank: _r, ...o }) => o);
  const covered = new Set(chosen.flatMap((o) => o.addresses));
  return { options: chosen, unrepairable: failed.filter((f) => !covered.has(f.checkId)).map((f) => `${f.title}: ${f.explanation}`) };
}
/** "Make it cheaper" or "make it smaller": an exhaustive look at verified swaps, so the answer is computed, not suggested by a model. */
export function improve(d: Design, goal: "cheaper" | "smaller", live: Catalog): Operation[] | null {
  const measure = (x: Design) => { const e = estimateMetrics(x); return goal === "cheaper" ? e.unitCostUsd : (e.widthMm * e.depthMm) / 100; };
  const before = new Set(requirementProblems(d).filter((p) => p.priority === "must").map((p) => p.requirementId));
  const seek = { checkId: "req.goal", measurements: [] } as unknown as CheckOutcome, seen = new Set<string>();
  let best: { ops: Operation[]; score: number } | null = null;
  for (const ops of moves(d, [seek], live).slice(0, 200)) {
    const key = JSON.stringify(ops);
    if (seen.has(key)) continue;
    seen.add(key);
    const p = preview(d, ops, live);
    if (!p.design || requirementProblems(p.design).some((x) => x.priority === "must" && !before.has(x.requirementId))) continue;
    // A second change has to earn its place.
    const score = measure(p.design) + (ops.length - 1) * (goal === "cheaper" ? 0.25 : 1);
    if (score < (best?.score ?? measure(d) - (goal === "cheaper" ? 0.1 : 1))) best = { ops, score };
  }
  return best?.ops ?? null;
}

const signed = (v: number, pre = "", post = "") => `${v < 0 ? "−" : "+"}${pre}${Math.abs(v).toFixed(1)}${post}`;
