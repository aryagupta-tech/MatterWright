import assert from "node:assert/strict";
import { test } from "node:test";
import { compile, extractOffline } from "@matterwright/ai";
import { loadCatalog } from "@matterwright/catalog";
import { generateCandidates } from "@matterwright/engine";
import type { Design } from "@matterwright/ir";
import { checkElectrical, checkKeySpacing, checkMatrix, mandatoryChecks, testPlan } from "../src/index.ts";

const text = "a number pad with a knob", env = { verdict: "supported" as const, reasons: [], alternative: null, decidedBy: [], deviceClass: null, probabilities: {}, battery: false };
const base = generateCandidates(compile(text, extractOffline(text), env, {}).device!, { text, language: "en-IN", english: text, channel: "text" }, loadCatalog())[0]!.design!;
/** A placement file as KiCad writes it, made from the design so that a test can move one key. */
const placement = (d: Design, move: Record<string, [number, number]> = {}) => ["Ref,Val,Package,PosX,PosY,Rot,Side", ...d.board.placements.map((p) => { const [dx, dy] = move[p.ref] ?? [0, 0]; return `"${p.ref}","x","y",${(p.x + dx).toFixed(6)},${(-(p.y + dy)).toFixed(6)},${p.rotation.toFixed(6)},top`; })].join("\n");

test("a sound matrix passes", () => {
  assert.equal(checkMatrix(base).result, "PASS");
  assert.deepEqual(checkElectrical(base).filter((c) => c.result !== "PASS"), []);
});
const fault = (name: string, says: RegExp, f: (d: Design) => void) => test(name, () => {
  const d = structuredClone(base); f(d); const r = checkMatrix(d);
  assert.equal(r.result, "FAIL"); assert.match(r.findings.map((x) => x.message).join(" "), says);
});
const net = (d: Design, n: string) => d.nets.find((x) => x.name === n)!;
fault("a reversed diode", /wrong way round/, (d) => { for (const n of d.nets) for (const p of n.pins) if (p.ref === "D7") p.pin = p.pin === "1" ? "2" : "1"; });
fault("a key wired past its diode", /without a diode|not wired|exactly one diode/, (d) => { const row = d.nets.find((n) => /^ROW/.test(n.name) && n.pins.some((p) => p.ref === "D3"))!; const inner = net(d, "SW3_D"); row.pins.push(...inner.pins.filter((p) => p.ref === "SW3")); d.nets = d.nets.filter((n) => n !== inner); });
fault("two keys on one diode", /exactly one diode|share the diode|not wired/, (d) => { const a = net(d, "SW1_D"), b = net(d, "SW2_D"); a.pins.push(...b.pins.filter((p) => p.ref === "SW2")); d.nets = d.nets.filter((n) => n !== b); });
fault("two keys at one crossing", /between the same two lines/, (d) => { const c1 = net(d, "COL1"), c2 = net(d, "COL2"), i = c2.pins.findIndex((p) => p.ref === "SW2"); c1.pins.push(...c2.pins.splice(i, 1)); });
fault("two columns swapped in the firmware only", /The firmware expects/, (d) => { const m = d.firmware.matrix!; [m.cols[0], m.cols[1]] = [m.cols[1]!, m.cols[0]!]; });
fault("the scan direction turned round in the firmware only", /wrong way round/, (d) => { d.firmware.matrix!.diodes = "row2col"; });
fault("a key the firmware forgot", /does not know it/, (d) => { d.firmware.matrix!.keys.pop(); });

test("key spacing is measured on the placement file", () => {
  assert.equal(checkKeySpacing(base, placement(base)).result, "PASS");
  assert.equal(checkKeySpacing(base, placement(base, { SW6: [0.3, 0] })).result, "FAIL");
  assert.equal(checkKeySpacing(base, placement(base).split("\n").filter((l) => !l.startsWith('"SW6"')).join("\n")).result, "FAIL");
  assert.equal(checkKeySpacing(base, undefined).result, "NOT_RUN");
});
test("the release gate of a keyboard needs every matrix and plate check", () => {
  const ids = mandatoryChecks(base).map((m) => m.checkId);
  for (const id of ["elec.matrix", "sim.matrix_scan", "fw.matrix", "mech.key_plate", "mech.key_support", "x.key_spacing"]) assert.ok(ids.includes(id), id);
  assert.ok(testPlan(base).some((p) => p.id === "many-keys"));
});

test("every keyboard offered on every board passes the electrical checks before it is built", () => {
  const catalog = loadCatalog(), boards = [...catalog.values()].filter((p) => p.category === "mcu-module").map((p) => p.id);
  let plain = 0;
  for (const t of ["a number pad", "a number pad with a knob", "a 40 key keyboard", "a 44 key keyboard with a knob"]) for (const b of boards) {
    const device = compile(t, extractOffline(t), env, {}).device!;
    for (const c of generateCandidates({ ...device, boards: [b] }, { text: t, language: "en-IN", english: t, channel: "text" }, catalog)) if (c.view.feasible) {
      assert.deepEqual(checkElectrical(c.design!).filter((x) => x.result !== "PASS").map((x) => x.explanation), [], `${t} on ${b}`);
      if (!c.design!.nets.some((n) => n.name === "GND")) plain++;
    }
  }
  assert.ok(plain > 0, "at least one board has nothing to connect to ground");
});
test("a ground pin left open is still a fault as soon as anything but keys is on the board", () => {
  const d = structuredClone(base);
  d.nets = d.nets.filter((n) => n.name !== "GND");
  assert.equal(checkElectrical(d).find((c) => c.checkId === "elec.netlist")!.result, "FAIL");
});
