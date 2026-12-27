import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { compile, extractOffline } from "@matterwright/ai";
import { affectedNodes, hashOf, type CheckOutcome, type Design } from "@matterwright/ir";
import { applyOperations, estimateMetrics, extract, generateCandidates, improve, layout, LAYOUT, overlaps, placedRect, preview, proposeRepairs, requirementProblems, rotate, shortTitle, summarize, type DeviceSpec } from "../src/index.ts";
import { testCatalog } from "./catalog.ts";

const catalog = testCatalog();
const BRIEF = "I want a small USB-powered desk controller with four customizable buttons, a rotary knob and an OLED display. It should fit on my desk, have a minimalist enclosure and cost under $35.";
const env = { verdict: "supported" as const, reasons: [], alternative: null, decidedBy: [], deviceClass: null, probabilities: {}, battery: false };
const specFor = (text: string): DeviceSpec => { const c = compile(text, extractOffline(text), env, {}); assert.ok(c.device, JSON.stringify(c.questions)); return c.device; };
const intent = (t: string) => ({ text: t, language: "en-IN", english: t, channel: "text" as const });
const design = (t = BRIEF): Design => { const c = generateCandidates(specFor(t), intent(t), catalog)[0]!; assert.ok(c.design); return c.design; };

test("rotation follows KiCad: counter-clockwise on a y-down screen", () => {
  const r = (x: number, y: number, d: number) => { const p = rotate(x, y, d); return [p.x + 0, p.y + 0]; };
  assert.deepEqual(r(0, -1, 90), [-1, 0]);
  assert.deepEqual(r(1, 0, 90), [0, -1]);
  assert.deepEqual(r(1, 0, 180), [-1, 0]);
});

describe("candidates", () => {
  const list = generateCandidates(specFor(BRIEF), intent(BRIEF), catalog);
  test("several distinct, feasible options with one recommendation", () => {
    assert.ok(list.filter((c) => c.view.feasible).length >= 2);
    assert.equal(list.filter((c) => c.view.recommended).length, 1);
    assert.equal(new Set(list.map((c) => JSON.stringify(c.choices))).size, list.length);
    assert.ok(list.every((c) => !c.view.feasible || c.view.metrics.unitCostUsd <= 35));
  });
  test("each option shows every control inside its own case", () => {
    for (const { view: v, design: d } of list) {
      const f = v.face!, n = (k: string) => f.controls.filter((c) => c.kind === k).length;
      assert.equal(n("button") + n("key"), d!.components.filter((c) => /^SW/.test(c.ref)).length);
      assert.equal(n("knob"), 1); assert.equal(n("screen"), 1);
      for (const c of f.controls) assert.ok(Math.abs(c.x) + c.w / 2 <= f.w / 2 && Math.abs(c.y) + c.h / 2 <= f.h / 2, `${v.name} ${c.kind}`);
    }
  });
  test("same request, same bytes", () => assert.equal(hashOf(generateCandidates(specFor(BRIEF), intent(BRIEF), catalog).map((c) => c.design)), hashOf(list.map((c) => c.design))));
  test("an impossible budget yields no feasible option and says why", () => {
    const t = "A desk controller with four buttons, a knob and an OLED display under $5.";
    const c = generateCandidates(specFor(t), intent(t), catalog);
    assert.ok(c.length && c.every((x) => !x.view.feasible));
    assert.match(c[0]!.view.problems.join(), /limit ₹440/);
  });
  test("unverified parts never reach a candidate", () => {
    const cat = testCatalog();
    cat.get("oled-096-i2c")!.status = "REVIEW_REQUIRED"; cat.get("oled-13")!.provenance = {};
    const c = generateCandidates(specFor(BRIEF), intent(BRIEF), cat);
    assert.ok(c.every((x) => !x.view.feasible));
    assert.match(c[0]!.view.problems.join(), /not verified/);
  });
  test("the smart LED is ruled out by its logic level", () => {
    const t = "A USB desk accessory with three lights.";
    for (const c of generateCandidates(specFor(t), intent(t), catalog)) assert.notEqual(c.choices.ledPart, "ws2812b");
  });
});

describe("placement", () => {
  for (const [name, text] of Object.entries({ controller: BRIEF, climate: "A USB display for temperature and humidity.", lights: "A USB desk accessory with six lights.", big: "A USB macro pad with twelve buttons and two knobs and an OLED display." })) {
    test(`${name}: nothing overlaps, everything is on the board, USB reaches the edge`, () => {
      const built = generateCandidates(specFor(text), intent(text), catalog).flatMap((c) => (c.design ? [c.design] : []));
      assert.ok(built.length, "at least one candidate was laid out");
      for (const d of built) {
        const rects = d.board.placements.map((p) => ({ ref: p.ref, r: placedRect(d.parts[d.components.find((c) => c.ref === p.ref)!.partId]!.mechanical!.courtyard, p) }));
        assert.equal(rects.length, d.components.length);
        for (let i = 0; i < rects.length; i++) {
          for (let k = i + 1; k < rects.length; k++) assert.ok(!overlaps(rects[i]!.r, rects[k]!.r), `${rects[i]!.ref} overlaps ${rects[k]!.ref}`);
          for (const h of d.board.mountingHoles) assert.ok(!overlaps(rects[i]!.r, { x: h.x, y: h.y, w: LAYOUT.holeKeepout, h: LAYOUT.holeKeepout }), `${rects[i]!.ref} covers a screw`);
          const { r } = rects[i]!;
          if (rects[i]!.ref !== "U1") assert.ok(r.x - r.w / 2 >= 0 && r.y - r.h / 2 >= 0 && r.x + r.w / 2 <= d.board.widthMm && r.y + r.h / 2 <= d.board.heightMm, `${rects[i]!.ref} is off the board`);
        }
        const u = d.board.placements.find((p) => p.ref === "U1")!;
        const body = placedRect(d.parts[d.components[0]!.partId]!.mechanical!.body, u);
        assert.ok(Math.abs(body.y - body.h / 2) < 0.02, "controller edge is at the rear edge");
      }
    });
  }
  test("compact is never larger than wide", () => {
    const parts = ["SW1", "SW2", "SW3", "SW4", "SW5", "SW6"].map((ref) => ({ ref, part: catalog.get("omron-b3f-4055")! }));
    const run = (style: "wide" | "compact") => layout({ mcu: { ref: "U1", part: catalog.get("seeed-xiao-rp2040")! }, buttons: parts, encoders: [], display: null, small: [], passives: [], style });
    const c = run("compact"), w = run("wide");
    assert.ok(c.widthMm * c.heightMm <= w.widthMm * w.heightMm);
  });
});

describe("edits", () => {
  const d = design();
  test("inputs recovered from the IR rebuild the same IR", () => assert.equal(hashOf(applyOperations(d, [], catalog)), hashOf(d)));
  test("the base design is never mutated", () => { const h = hashOf(d); preview(d, [{ op: "set_button_count", value: 6 }], catalog); assert.equal(hashOf(d), h); });
  test("colour touches no engineering work", () => {
    const p = preview(d, [{ op: "set_mechanical", patch: { color: { body: "#000000", base: "#111111", accent: "#222222" } } }], catalog);
    // Only the package, which embeds the design, and requirement checks that read the mechanical section.
    for (const k of ["eda.pcb", "cad.enclosure", "fw.build", "verify.drc", "verify.geometry", "verify.firmware"] as const) assert.ok(p.impact.reuse.includes(k), k);
  });
  test("ribbed sides show extra material before acceptance and reject conflicting thickness requests", () => {
    const thin = applyOperations(d, [{ op: "set_mechanical", patch: { wallMm: 1.6 } }], catalog);
    const p = preview(thin, [{ op: "set_mechanical", patch: { style: "ribbed" } }], catalog);
    assert.equal(p.design?.mechanical.wallMm, 2.4);
    assert.ok(p.diff.some((v) => v.path === "mechanical.wallMm"));
    assert.ok(p.deltas.unitCostUsd[1] > p.deltas.unitCostUsd[0]);
    assert.ok(p.impact.rebuild.includes("verify.geometry") && p.impact.reuse.includes("fw.build"));
    const conflict = preview(thin, [{ op: "set_mechanical", patch: { style: "ribbed", wallMm: 1.6 } }], catalog);
    assert.equal(conflict.feasible, false);
    assert.match(conflict.problems[0]!, /2\.4 mm/);
  });
  test("a wall change rebuilds the enclosure but not the electronics or firmware", () => {
    const p = preview(d, [{ op: "set_mechanical", patch: { wallMm: 3 } }], catalog);
    assert.ok(p.impact.rebuild.includes("cad.enclosure") && p.impact.rebuild.includes("verify.geometry"));
    assert.ok(["eda.schematic", "eda.pcb", "fw.build", "verify.erc"].every((k) => p.impact.reuse.includes(k as never)));
  });
  test("a key binding rebuilds only firmware work", () => {
    const p = preview(d, [{ op: "set_binding", ref: "SW1", event: "press", action: { type: "key", mods: ["ctrl"], key: "K" } }], catalog);
    assert.ok(p.impact.rebuild.includes("fw.build") && p.impact.rebuild.includes("verify.firmware"));
    assert.ok(["eda.pcb", "cad.enclosure"].every((k) => p.impact.reuse.includes(k as never)));
  });
  test("adding a button changes everything that depends on it and updates the requirement visibly", () => {
    const p = preview(d, [{ op: "set_button_count", value: 5 }], catalog);
    assert.ok(p.feasible);
    assert.ok(["eda.schematic", "eda.pcb", "cad.enclosure", "fw.build"].every((k) => p.impact.rebuild.includes(k as never)));
    assert.equal(p.requirementEffects.length, 1);
    assert.equal(p.requirementEffects[0]!.after, "5 buttons");
  });
  test("running out of pins is refused with the reason", () => {
    const base = applyOperations(d, [{ op: "swap_part", fromPartId: d.components[0]!.partId, toPartId: d.components[0]!.partId }], catalog);
    const x = d.components[0]!.partId === "seeed-xiao-rp2040" ? base : applyOperations(base, [{ op: "swap_part", fromPartId: "raspberry-pi-pico", toPartId: "seeed-xiao-rp2040" }], catalog);
    const p = preview(x, [{ op: "set_button_count", value: 12 }], catalog);
    assert.equal(p.feasible, false);
    assert.match(p.problems.join(), /pins short/);
  });
  test("parts of different kinds cannot be swapped", () => assert.match(preview(d, [{ op: "swap_part", fromPartId: d.components.find((c) => c.ref === "DS1")!.partId, toPartId: "keycap-1u" }], catalog).problems.join(), /different jobs/));
  test("cheaper and smaller are searched for, keep every requirement, and stop when nothing is left", () => {
    for (const goal of ["cheaper", "smaller"] as const) {
      let x = d; const of = (v: Design) => { const e = estimateMetrics(v); return goal === "cheaper" ? e.unitCostUsd : e.widthMm * e.depthMm; };
      for (let i = 0; i < 6; i++) { const ops = improve(x, goal, catalog); if (!ops) break; const next = applyOperations(x, ops, catalog); assert.ok(of(next) < of(x)); assert.equal(requirementProblems(next).filter((p) => p.priority === "must").length, 0); x = next; assert.ok(i < 5, "never settles"); }
      assert.equal(improve(x, goal, catalog), null);
    }
  });
  test("extract keeps bindings and labels", () => { const e = extract(applyOperations(d, [{ op: "set_label", ref: "SW2", label: "Talk" }], catalog)); assert.equal(e.spec.buttons[1]!.label, "Talk"); });
  test("affected nodes include everything downstream", () => { const e = applyOperations(d, [{ op: "set_layout", style: d.board.layoutStyle === "wide" ? "compact" : "wide" }], catalog); const a = affectedNodes(d, e); assert.ok([...a.direct, ...a.downstream].includes("package")); });
});

describe("repair", () => {
  const fail = (checkId: string, m: Partial<CheckOutcome> = {}): CheckOutcome => ({ checkId, title: checkId, result: "FAIL", method: "geometry-kernel", measurements: [], explanation: "x", findings: [], assumptions: [], limitations: [], evidenceFiles: [], ...m });
  test("a thin wall gets a thicker one", () => {
    const thin = applyOperations(design(), [{ op: "set_mechanical", patch: { wallMm: 1.2 } }], catalog);
    const r = proposeRepairs(thin, [fail("mech.min_wall", { measurements: [{ name: "wall", value: 1.2, unit: "mm", op: ">=", threshold: 1.6 }] })], catalog);
    assert.ok(r.options.length);
    for (const o of r.options) { const m = o.preview.design!.mechanical; assert.ok(m.wallMm >= m.process.minWallMm, "the proposal would pass the check it addresses"); }
    assert.ok(r.options.some((o) => o.preview.design!.mechanical.wallMm >= 1.6));
  });
  test("a wall the CAD engine refuses is repaired like one the checks refuse", () => {
    const r = proposeRepairs(applyOperations(design(), [{ op: "set_mechanical", patch: { wallMm: 1.2 } }], catalog), [fail("engine.wall_too_thin")], catalog);
    assert.ok(r.options.length && r.options.every((o) => o.preview.design!.mechanical.wallMm >= o.preview.design!.mechanical.process.minWallMm));
  });
  test("a cost failure is repaired by verified swaps, never by moving the limit", () => {
    const base = applyOperations(design(), [{ op: "set_display", partId: "oled-13" }], catalog);
    const cost = base.requirements.find((r) => r.metric?.name === "unit_cost_usd")!;
    const tight = applyOperations(base, [{ op: "set_requirement_value", requirementId: cost.id, value: 28 }], catalog);
    assert.ok(requirementProblems(tight).length);
    const r = proposeRepairs(tight, [fail(`req.${cost.id}`)], catalog);
    assert.ok(r.options.length);
    for (const o of r.options) {
      assert.ok(!o.operations.some((x) => x.op === "set_requirement_value"));
      assert.equal(o.preview.design!.requirements.find((q) => q.id === cost.id)!.metric!.value, 28);
      assert.equal(requirementProblems(o.preview.design!).filter((p) => p.requirementId === cost.id).length, 0);
    }
  });
  test("what cannot be repaired is escalated", () => { const r = proposeRepairs(design(), [fail("fw.boot")], catalog); assert.equal(r.options.length, 0); assert.equal(r.unrepairable.length, 1); });
});
test("the title on the device ends at a whole word", () => {
  for (const [name, want] of [["Room climate display", "Room climate"], ["USB desk controller", "USB desk"], ["Macro pad", "Macro pad"], ["Extraordinarilylong", "Extraordinarilyl"], ["Sixteen letters!", "Sixteen letters!"]] as const) assert.equal(shortTitle(name), want);
});

describe("direct editing", () => {
  const d = design();
  const sw = d.board.placements.find((p) => p.ref === "SW1")!;
  const panel = { widthMm: d.board.widthMm + 8, heightMm: d.board.heightMm + 4, moves: [{ ref: sw.ref, x: sw.x, y: sw.y + 0.5 }] };
  test("a custom board moves the screws, keeps USB at the rear and survives later edits", () => {
    const p = preview(d, [{ op: "set_panel", panel }], catalog);
    assert.ok(p.design, p.problems.join(", "));
    const next = p.design;
    assert.equal(next.board.placements.find((x) => x.ref === sw.ref)?.y, sw.y + 0.5);
    assert.equal(next.board.mountingHoles[3]!.x, d.board.mountingHoles[3]!.x + 8);
    assert.equal(next.board.mountingHoles[3]!.y, d.board.mountingHoles[3]!.y + 4);
    assert.deepEqual(next.board.placements.find((x) => x.ref === "U1"), d.board.placements.find((x) => x.ref === "U1"));
    for (const kind of ["eda.pcb", "verify.drc", "cad.enclosure", "verify.geometry", "verify.consistency", "package"] as const) assert.ok(p.impact.rebuild.includes(kind), kind);
    const again = applyOperations(next, [{ op: "set_mechanical", patch: { finish: "satin" } }], catalog);
    assert.deepEqual(again.board, next.board);
    assert.deepEqual(applyOperations(again, [{ op: "set_panel", panel: null }], catalog).board, d.board);
  });
  test("the change headline keeps the action and leaves coordinates in the details", () => {
    const p = preview(d, [{ op: "set_panel", panel }, { op: "set_decal", decal: { x: 12, y: 10, widthMm: 8, heightMm: 4, ink: "black", rows: ["1111"] } },
      { op: "set_mechanical", patch: { cornerRadiusMm: d.mechanical.cornerRadiusMm + 1 } }], catalog);
    assert.equal(summarize(p.diff), "Resize the case and board, move a button, add a lid print and round the corners");
    assert.ok(p.diff.some((change) => change.path === "board.placements.SW1" && change.after.includes(String(sw.y + 0.5))));
    assert.equal(summarize(preview(p.design!, [{ op: "set_panel", panel: null }], catalog).diff), "Resize the case and board and restore automatic placement");
  });
  test("off-board, overlapping, missing and duplicate placements are refused before routing", () => {
    const other = d.board.placements.find((p) => p.ref === "SW2")!;
    for (const moves of [[{ ref: sw.ref, x: 0, y: 0 }], [{ ref: sw.ref, x: other.x, y: other.y }], [{ ref: "SW99", x: 40, y: 35 }], [...panel.moves, ...panel.moves]]) {
      const p = preview(d, [{ op: "set_panel", panel: { ...panel, moves } }], catalog);
      assert.equal(p.feasible, false); assert.equal(p.design, null);
    }
  });
  test("a print cannot cover a button and does not change CAD or circuitry", () => {
    const decal = { x: 12, y: 10, widthMm: 8, heightMm: 4, ink: "black" as const, rows: ["1001", "1111"] };
    const p = preview(d, [{ op: "set_decal", decal }], catalog);
    assert.ok(p.design, p.problems.join(", "));
    assert.ok(p.impact.rebuild.includes("package"));
    for (const kind of ["cad.enclosure", "verify.geometry", "eda.pcb", "fw.build"] as const) assert.ok(p.impact.reuse.includes(kind));
    assert.equal(preview(d, [{ op: "set_decal", decal: { ...decal, x: sw.x, y: sw.y } }], catalog).feasible, false);
    assert.equal(hashOf(applyOperations(p.design, [{ op: "set_decal", decal: null }], catalog)), hashOf(d));
  });
});
