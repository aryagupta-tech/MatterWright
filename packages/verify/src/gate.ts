import { isKeyboard } from "./keyboard.ts";
import { requiresI2c } from "./electrical.ts";
import { measures, type Design, type EvidenceRecord, type GateView, type NodeKind, type ReleaseLevel, type Requirement } from "@matterwright/ir";

/** Check IDs that must pass before a design counts as design-checked. Derived from the IR alone. */
export function mandatoryChecks(d: Design): { checkId: string; node: NodeKind; title: string }[] {
  const c = (node: NodeKind, ...ids: [string, string][]) => ids.map(([checkId, title]) => ({ checkId, node, title }));
  const cat = (k: string) => d.components.some((x) => d.parts[x.partId]?.category === k);
  const i2c = requiresI2c(d);
  const sensors = d.components.map((x) => d.parts[x.partId]!).filter((p) => p?.category === "sensor"), light = sensors.filter((p) => measures(p, "light"));
  return [
    ...d.requirements.filter((r) => r.priority === "must" && r.metric).flatMap((r) => c("verify.requirements", [`req.${r.id}`, r.statement])),
    ...c("verify.electrical", ["elec.catalog", "Every part is verified against its source"], ["elec.netlist", "Connections are complete"], ["elec.pin_map", "Firmware pins match the wiring"], ["elec.supply_range", "Supply voltages"], ["elec.power_budget", "Power budget"], ["elec.logic_levels", "Logic levels"]),
    ...(i2c ? c("verify.electrical", ["elec.i2c", "I2C bus"]) : []),
    ...c("verify.erc", ["sch.erc", "Electrical rule check"]),
    ...c("verify.drc", ["pcb.drc", "PCB design rules"], ["pcb.unconnected", "No unrouted connections"], ["pcb.parity", "Board matches schematic"]),
    ...c("verify.netlist", ["pcb.copper_connectivity", "Copper connects every net"], ["pcb.shorts", "No shorts between nets"], ["pcb.components", "Every part is on the board"]),
    ...c("verify.geometry", ["mech.solid_valid", "Valid solids"], ["mech.mesh", "Watertight meshes"], ["mech.interference", "No collisions"], ["mech.clearance", "Clearances"], ["mech.openings", "Openings line up"], ["mech.min_wall", "Wall thickness"], ["mech.build_volume", "Fits the printer"], ["mech.assembly_access", "Can be assembled"]),
    ...c("verify.firmware", ["fw.boot", "Firmware boots"], ["fw.pin_map", "Binary uses the right pins"]),
    ...(cat("switch") ? c("verify.firmware", ["fw.buttons", "Buttons do what they should"]) : []),
    ...(cat("encoder") ? c("verify.firmware", ["fw.encoder", "Knob does what it should"]) : []),
    ...(cat("display") ? c("verify.firmware", ["fw.display", "Display draws"]) : []),
    // Anything that is not known to be a light sensor stays under the general sensor check.
    ...(sensors.length > light.length ? c("verify.firmware", ["fw.sensor", "Sensor values are read correctly"]) : []),
    ...(light.length ? c("verify.firmware", ["fw.light_sensor", "Brightness is read correctly"]) : []),
    ...(cat("buzzer") ? [...c("verify.firmware", ["fw.buzzer", "Buzzer beeps when it should"]), ...c("verify.electrical", ["elec.buzzer", "Buzzer is within its limits"])] : []),
    ...(cat("led") ? c("verify.firmware", ["fw.leds", "Lights respond"]) : []),
    ...(i2c ? c("sim.electrical", ["sim.i2c_rise", "I2C rise time"]) : []),
    ...(cat("led") ? c("sim.electrical", ["sim.led_current", "Light current"]) : []),
    ...(cat("switch") ? c("sim.electrical", ["sim.button_settle", "Button settling"]) : []),
    ...(isKeyboard(d) ? [
      ...c("verify.electrical", ["elec.matrix", "Key matrix"]),
      ...c("sim.electrical", ["sim.matrix_scan", "Key matrix scan"]),
      ...c("verify.firmware", ["fw.matrix", "Many keys at once and layers"]),
      ...c("verify.geometry", ["mech.key_plate", "Switches fit the key plate"], ["mech.key_support", "Keys are held up"]),
      ...c("verify.consistency", ["x.key_spacing", "Key spacing"]),
    ] : []),
    ...c("verify.consistency", ["x.netlist", "Schematic matches the design"], ["x.placement", "Placement file is complete"], ["x.firmware_config", "Firmware configuration is complete"], ["x.enclosure", "Enclosure model is complete"]),
  ];
}

export interface GateInput {
  design: Design;
  revisionHash: string;
  evidence: EvidenceRecord[];
  /** Current input key per verification node; evidence with any other key is stale. */
  currentKeys: Partial<Record<NodeKind, string>>;
  /** Generation nodes that did not finish. */
  incomplete: { kind: NodeKind; title: string; reason: string }[];
  approvals: { level: ReleaseLevel; revisionHash: string; reviewer: string; byHuman: boolean }[];
  /** Results of the physical test plan for this exact revision. */
  physical: { requiredProcedures: { id: string; title: string }[]; results: { prototypeId: string; procedureId: string; origin: "physical" | "synthetic"; pass: boolean; revisionHash: string; exclusionReason: string | null }[] };
}

/** Pure decision over the exact revision and its evidence. It cannot be told to pass. */
export function evaluateGate(g: GateInput): GateView {
  const blockers: GateView["blockers"] = [];
  for (const n of g.incomplete) blockers.push({ code: "incomplete", message: `${n.title}: ${n.reason}` });
  const mandatory = mandatoryChecks(g.design);
  const reqOf = (id: string): Pick<Requirement, "id"> | undefined => (id.startsWith("req.") ? { id: id.slice(4) } : undefined);
  const usable = (checkId: string, node: NodeKind) => g.evidence.filter((e) => e.checkId === checkId && e.revisionHash === g.revisionHash).map((e) => ({ e, stale: e.inputKey !== g.currentKeys[node] }));
  // Checks behind an unfinished step are covered by that step's own blocker.
  const unfinished = new Set(g.incomplete.map((n) => n.kind));
  for (const m of mandatory) {
    if (unfinished.has(m.node)) continue;
    const all = usable(m.checkId, m.node);
    const where = { checkId: m.checkId, ...(reqOf(m.checkId) ? { requirementId: reqOf(m.checkId)!.id } : {}) };
    const live = all.filter((x) => !x.stale && x.e.origin === "live");
    if (!live.length) {
      if (all.some((x) => x.e.origin === "synthetic")) blockers.push({ code: "synthetic", message: `${m.title}: only synthetic data exists, which never counts`, ...where });
      else if (all.some((x) => x.stale)) blockers.push({ code: "stale", message: `${m.title}: the result is for an older version of the design`, ...where });
      else blockers.push({ code: "missing", message: `${m.title}: not checked yet`, ...where });
      continue;
    }
    const last = live.sort((a, b) => (a.e.createdAt < b.e.createdAt ? 1 : -1))[0]!.e;
    if (last.result !== "PASS") blockers.push({ code: last.result.toLowerCase(), message: `${m.title}: ${{ FAIL: "failed", NOT_RUN: "did not run", UNSUPPORTED: "cannot be checked with the current tools", REVIEW_REQUIRED: "needs a person to review" }[last.result]}. ${last.explanation}`, ...where });
  }
  // A failure anywhere blocks, even in a check nobody listed as mandatory.
  const listed = new Set(mandatory.map((m) => m.checkId));
  for (const e of g.evidence) if (!listed.has(e.checkId) && e.result === "FAIL" && e.origin === "live" && e.revisionHash === g.revisionHash && !(e.checkId.startsWith("req.") && g.design.requirements.some((r) => `req.${r.id}` === e.checkId && r.priority !== "must"))) blockers.push({ code: "fail", message: `${e.title}: failed. ${e.explanation}`, checkId: e.checkId });
  if (blockers.length) return { level: "DRAFT", next: "DESIGN_CHECKED", blockers };

  const approved = (level: ReleaseLevel) => g.approvals.some((a) => a.level === level && a.revisionHash === g.revisionHash && a.byHuman);
  if (!approved("PROTOTYPE_APPROVED")) return { level: "DESIGN_CHECKED", next: "PROTOTYPE_APPROVED", blockers: [{ code: "approval", message: "A qualified reviewer has not approved building a prototype of this exact revision" }] };

  const phys: GateView["blockers"] = [];
  for (const p of g.physical.requiredProcedures) {
    const rs = g.physical.results.filter((r) => r.procedureId === p.id && r.revisionHash === g.revisionHash);
    const real = rs.filter((r) => r.origin === "physical" && !!r.prototypeId && !r.exclusionReason);
    if (!real.length) phys.push({ code: rs.some((r) => r.origin === "synthetic") ? "synthetic" : "missing", message: rs.some((r) => r.origin === "synthetic") ? `${p.title}: only simulated data was recorded, which cannot stand in for a physical test` : `${p.title}: not measured on a physical prototype` });
    else if (!real.at(-1)!.pass) phys.push({ code: "fail", message: `${p.title}: failed on the physical prototype` });
  }
  // One device has to pass everything. Passes spread over several devices do not add up to a tested one.
  const units = new Set(g.physical.results.map((r) => r.prototypeId));
  const last = (unit: string, procedure: string) => g.physical.results.filter((r) => r.prototypeId === unit && r.procedureId === procedure && r.revisionHash === g.revisionHash && r.origin === "physical" && !!r.prototypeId && !r.exclusionReason).at(-1);
  const failed = g.physical.requiredProcedures.filter((p) => [...units].some((u) => last(u, p.id)?.pass === false));
  if (!phys.length && failed.length) phys.push({ code: "fail", message: `${failed[0]!.title}: failed on one of the prototypes of this version` });
  if (!phys.length && ![...units].some((u) => g.physical.requiredProcedures.every((p) => last(u, p.id)?.pass))) phys.push({ code: "missing", message: "No single prototype has passed every step of the test plan" });
  if (!g.physical.requiredProcedures.length) phys.push({ code: "missing", message: "There is no physical test plan for this revision" });
  if (phys.length) return { level: "PROTOTYPE_APPROVED", next: "PHYSICALLY_TESTED", blockers: phys };
  return { level: "PHYSICALLY_TESTED", next: "PRODUCTION_RELEASED", blockers: [{ code: "unsupported", message: "Production release needs manufacturing, safety and regulatory approvals that this platform does not provide yet" }] };
}
