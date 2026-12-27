import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { compile, extractOffline } from "@matterwright/ai";
import { applyOperations, generateCandidates, purchase } from "@matterwright/engine";
import type { CheckOutcome, Design, EvidenceRecord, NodeKind } from "@matterwright/ir";
import { checkConsistency, checkElectrical, checkRequirements, evaluateGate, mandatoryChecks, testPlan, recomputeUnitCost, type GateInput } from "../src/index.ts";
import { testCatalog } from "../../engine/test/catalog.ts";

const catalog = testCatalog();
const text = "A desk controller with four buttons, a knob and an OLED display under $35";
const env = { verdict: "supported" as const, reasons: [], alternative: null, decidedBy: [], deviceClass: null, probabilities: {}, battery: false };
const base = generateCandidates(compile(text, extractOffline(text), env, {}).device!, { text, language: "en-IN", english: text, channel: "text" }, catalog)[0]!.design!;
const copy = () => structuredClone(base);
const get = (list: CheckOutcome[], id: string) => list.find((c) => c.checkId === id)!;

test("verification shares no code with generation", () => {
  const dir = new URL("../src/", import.meta.url);
  for (const f of readdirSync(dir)) for (const [, from] of readFileSync(new URL(f, dir), "utf8").matchAll(/(?:from|import\()\s*"([^"]+)"/g)) assert.match(from!, /^(\.\/|@matterwright\/ir$)/, `${f} imports ${from}`);
});

describe("cost", () => {
  test("two separate calculations agree on every candidate", () => assert.ok(Math.abs(recomputeUnitCost(base).usd - base.manufacturing.costModel.unitUsd) < 0.06));
  test("a part sold from ten pieces is charged as ten", () => {
    const p = structuredClone(catalog.get("omron-b3f-4055")!); p.pricing = [{ ...p.pricing[0]!, unitPrice: 0.5, quantity: 10 }];
    assert.equal(purchase(p, 4)!.usd, 5);
    assert.equal(purchase(p, 12)!.usd, 6);
    p.pricing = []; assert.equal(purchase(p, 1), null);
  });
  test("a missing price means the limit is not confirmed", () => {
    const d = copy(); d.parts[d.components[1]!.partId]!.pricing = [];
    const r = d.requirements.find((q) => q.metric?.name === "unit_cost_usd")!;
    assert.notEqual(get(checkRequirements(d, null), `req.${r.id}`).result, "PASS");
  });
});

describe("seeded faults are found", () => {
  test("clean design passes", () => { const bad = checkElectrical(base).filter((c) => c.result !== "PASS"); assert.deepEqual(bad, []); });
  const seed = (name: string, check: string, f: (d: Design) => void) => test(name, () => { const d = copy(); f(d); assert.notEqual(get(checkElectrical(d), check).result, "PASS"); });
  seed("part without evidence", "elec.catalog", (d) => { Object.values(d.parts)[0]!.provenance = {}; });
  seed("part under review", "elec.catalog", (d) => { Object.values(d.parts)[0]!.status = "REVIEW_REQUIRED"; });
  seed("net with one end", "elec.netlist", (d) => { d.nets[0]!.pins = d.nets[0]!.pins.slice(0, 1); });
  seed("firmware pin moved", "elec.pin_map", (d) => { d.firmware.pins[0]!.gpio = d.firmware.pins[0]!.gpio === 22 ? 21 : 22; });
  seed("display that needs 5 V", "elec.supply_range", (d) => { const p = d.parts[d.components.find((c) => c.ref === "DS1")!.partId]!; p.electrical.supplyMinV = 4.5; });
  seed("wrong display address", "elec.i2c", (d) => { d.firmware.display!.address = 0x10; });
  seed("no pull-ups", "elec.i2c", (d) => { for (const n of d.nets) n.pins = n.pins.filter((p) => !["R1", "R2"].includes(p.ref)); for (const p of Object.values(d.parts)) delete p.electrical.hasI2cPullups; });
  seed("load above the regulator limit", "elec.power_budget", (d) => { d.parts[d.components.find((c) => c.ref === "DS1")!.partId]!.electrical.currentMaxMa = 5000; });
  test("missing geometry is NOT_RUN, never a pass", () => {
    const d = applyOperations(base, [], catalog);
    d.requirements.push({ ...d.requirements[0]!, id: "W1", statement: "At most 200 mm wide", metric: { name: "width_mm", op: "<=", value: 200, unit: "mm" }, acceptance: ["req.W1"] } as Design["requirements"][number]);
    assert.equal(get(checkRequirements(d, null), "req.W1").result, "NOT_RUN");
    assert.equal(get(checkRequirements(d, { widthMm: 201, depthMm: 1, heightMm: 1 }), "req.W1").result, "FAIL");
  });
  test("a schematic that swaps two nets is caught", () => {
    const [a, b] = [base.nets.find((n) => n.name === "I2C_SDA")!, base.nets.find((n) => n.name === "I2C_SCL")!];
    const netlist = `(export (components ${base.components.map((c) => `(comp (ref "${c.ref}"))`).join("")}) (nets ${base.nets.map((n) => { const s = n === a ? b : n === b ? a : n; return `(net (name "/${n.name}") ${s.pins.map((p) => `(node (ref "${p.ref}") (pin "${p.pin}"))`).join("")})`; }).join("")}))`;
    assert.equal(get(checkConsistency(base, { netlist }), "x.netlist").result, "FAIL");
    assert.equal(get(checkConsistency(base, { netlist: "(export (nets" }), "x.netlist").result, "FAIL");
    assert.equal(get(checkConsistency(base, {}), "x.netlist").result, "NOT_RUN");
  });
});

describe("release gate", () => {
  const keys = Object.fromEntries(mandatoryChecks(base).map((m) => [m.node, `k-${m.node}`])) as Partial<Record<NodeKind, string>>;
  const rec = (id: string, node: NodeKind, over: Partial<EvidenceRecord> = {}): EvidenceRecord => ({ checkId: id, title: id, result: "PASS", method: "static-analysis", measurements: [], explanation: "", findings: [], assumptions: [], limitations: [], evidenceFiles: [], id, revisionId: "r", revisionHash: "h", inputKey: keys[node]!, tool: { name: "t", version: "1" }, requirementIds: [], artifactHashes: [], origin: "live", createdAt: "2026-01-01T00:00:00Z", ...over });
  const full = (over: Partial<EvidenceRecord> = {}, only?: string) => mandatoryChecks(base).map((m) => rec(m.checkId, m.node, !only || only === m.checkId ? over : {}));
  const gate = (o: Partial<GateInput> = {}) => evaluateGate({ design: base, revisionHash: "h", evidence: full(), currentKeys: keys, incomplete: [], approvals: [], physical: { requiredProcedures: [{ id: "p", title: "Probe" }], results: [] }, ...o });
  const yes = { level: "PROTOTYPE_APPROVED" as const, revisionHash: "h", reviewer: "Ann", byHuman: true };
  test("complete current evidence reaches design checked and stops for a person", () => { const g = gate(); assert.equal(g.level, "DESIGN_CHECKED"); assert.equal(g.blockers[0]!.code, "approval"); });
  for (const [name, over, code] of [["stale", { inputKey: "old" }, "stale"], ["synthetic", { origin: "synthetic" }, "synthetic"], ["other revision", { revisionHash: "x" }, "missing"], ["not run", { result: "NOT_RUN" }, "not_run"], ["unsupported", { result: "UNSUPPORTED" }, "unsupported"], ["failed", { result: "FAIL" }, "fail"], ["needs review", { result: "REVIEW_REQUIRED" }, "review_required"]] as const)
    test(`one ${name} result blocks`, () => { const g = gate({ evidence: full(over as Partial<EvidenceRecord>, "pcb.drc"), approvals: [yes] }); assert.equal(g.level, "DRAFT"); assert.deepEqual(g.blockers.map((b) => b.code), [code]); });
  test("every mandatory check matters", () => { for (const m of mandatoryChecks(base)) assert.equal(gate({ evidence: full().filter((e) => e.checkId !== m.checkId) }).level, "DRAFT", m.checkId); });
  test("a failure nobody listed still blocks", () => assert.equal(gate({ evidence: [...full(), rec("extra.check", "verify.drc", { result: "FAIL" })] }).level, "DRAFT"));
  test("approval by software or for another revision is ignored", () => { assert.equal(gate({ approvals: [{ ...yes, byHuman: false }] }).level, "DESIGN_CHECKED"); assert.equal(gate({ approvals: [{ ...yes, revisionHash: "x" }] }).level, "DESIGN_CHECKED"); });
  const phys = (r: Partial<GateInput["physical"]["results"][number]>) => gate({ approvals: [yes], physical: { requiredProcedures: [{ id: "p", title: "Probe" }], results: [{ prototypeId: "u1", procedureId: "p", origin: "physical", pass: true, revisionHash: "h", exclusionReason: null, ...r }] } }).level;
  test("one prototype has to pass every step, and a failure on another one still blocks", () => {
    const r = (prototypeId: string, procedureId: string, pass = true) => ({ prototypeId, procedureId, origin: "physical" as const, pass, revisionHash: "h", exclusionReason: null });
    const level = (...results: ReturnType<typeof r>[]) => gate({ approvals: [yes], physical: { requiredProcedures: [{ id: "p", title: "P" }, { id: "q", title: "Q" }], results } }).level;
    assert.equal(level(r("u1", "p"), r("u2", "q")), "PROTOTYPE_APPROVED");
    assert.equal(level(r("u1", "p"), r("u1", "q")), "PHYSICALLY_TESTED");
    assert.equal(level(r("u1", "p"), r("u1", "q"), r("u2", "p", false)), "PROTOTYPE_APPROVED");
    assert.equal(level(r("u1", "p", false), r("u1", "p"), r("u1", "q")), "PHYSICALLY_TESTED");
  });
  test("only a passing physical result on this revision counts, and production stays closed", () => {
    assert.equal(phys({}), "PHYSICALLY_TESTED");
    for (const r of [{ origin: "synthetic" as const }, { pass: false }, { revisionHash: "x" }, { exclusionReason: "expired" }]) assert.equal(phys(r), "PROTOTYPE_APPROVED");
  });
});

test("bench procedures keep independent width, depth, height and current limits", () => {
  const d = copy();
  for (const [index, name] of (["width_mm", "depth_mm", "height_mm", "current_ma"] as const).entries()) {
    d.requirements.push({ ...d.requirements[0]!, id: "R" + (100 + index), priority: "must", metric: { name, value: 80 + index, op: index === 1 ? ">=" : "<=", unit: index === 3 ? "mA" : "mm" } });
  }
  const plan = testPlan(d);
  assert.equal(plan.find(p => p.id === "size-width-R100")?.measurement?.max, 80);
  assert.equal(plan.find(p => p.id === "size-depth-R101")?.measurement?.min, 81);
  assert.equal(plan.find(p => p.id === "size-height-R102")?.measurement?.max, 82);
  assert.equal(plan.find(p => p.id === "usb-current")?.measurement?.max, 83);
});
