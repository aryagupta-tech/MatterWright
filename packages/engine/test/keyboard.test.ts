import assert from "node:assert/strict";
import { test } from "node:test";
import { boardOptions, compile, extractOffline } from "@matterwright/ai";
import { loadCatalog } from "@matterwright/catalog";
import { Design, hashOf, HOME_PRINT_COLS, KEYBOARD_LAYOUTS, planCase } from "@matterwright/ir";
import { applyOperations, extract, generateCandidates, Infeasible, LAYOUT, overlaps, placedRect, synthesize, type DeviceSpec } from "../src/index.ts";

// Real catalog: these layouts depend on real switch, diode and controller dimensions.
const catalog = loadCatalog();
const env = { verdict: "supported" as const, reasons: [], alternative: null, decidedBy: [], deviceClass: null, probabilities: {}, battery: false };
const intent = (t: string) => ({ text: t, language: "en-IN", english: t, channel: "text" as const });
const options = (t: string, answers: Record<string, string> = {}) => { const c = compile(t, extractOffline(t), env, answers, boardOptions(catalog.values())); assert.ok(c.device, t); return generateCandidates(c.device as DeviceSpec, intent(t), catalog); };
const ASKS: [string, Record<string, string>][] = [["a number pad", {}], ["a number pad with a knob", {}], ["a keyboard with 40 keys and two knobs", {}], ["a compact keyboard with a knob", {}], ["a 48 key keyboard with a knob", { keyboard_make: "nylon" }], ["a 60% keyboard with two knobs", { keyboard_make: "nylon" }]];

test("every keyboard option places all parts without overlaps, inside the board, on the 19.05 mm grid", () => {
  for (const [t, a] of ASKS) {
    const built = options(t, a).filter((c) => c.view.feasible).map((c) => c.design!);
    assert.ok(built.length >= 1, t);
    for (const d of built) {
      Design.parse(d);
      // The catalog's courtyard for a switch leaves room for a lone cap, which is wider than the key grid. Here the housing counts; KiCad checks its own courtyard.
      const rects = d.board.placements.map((p) => { const part = d.parts[d.components.find((c) => c.ref === p.ref)!.partId]!; return { ref: p.ref, r: placedRect(part.category === "switch" ? part.mechanical!.body : part.mechanical!.courtyard, p) }; });
      assert.equal(rects.length, d.components.length);
      for (let i = 0; i < rects.length; i++) {
        for (let k = i + 1; k < rects.length; k++) assert.ok(!overlaps(rects[i]!.r, rects[k]!.r), `${t}: ${rects[i]!.ref} overlaps ${rects[k]!.ref}`);
        for (const h of d.board.mountingHoles) assert.ok(!overlaps(rects[i]!.r, { x: h.x, y: h.y, w: LAYOUT.holeKeepout, h: LAYOUT.holeKeepout }), `${t}: ${rects[i]!.ref} covers a screw`);
      }
      const at = new Map(d.board.placements.map((p) => [p.ref, p])), g = d.board.keyGrid!, first = at.get(g.keys[0]!.ref)!;
      for (const k of g.keys) { const p = at.get(k.ref)!; assert.ok(Math.abs(p.x - first.x - k.x * 19.05) < 0.02 && Math.abs(p.y - first.y - k.y * 19.05) < 0.02, k.ref); }
    }
  }
});
test("each key has its own diode and its own crossing, and no controller pin is used twice", () => {
  for (const [t, a] of ASKS) {
    const d = options(t, a)[0]!.design!, m = d.firmware.matrix!;
    assert.equal(new Set(m.keys.map((k) => k.diode)).size, m.keys.length);
    assert.equal(new Set(m.keys.map((k) => `${k.row}:${k.col}`)).size, m.keys.length);
    assert.equal(new Set(d.firmware.pins.map((p) => p.gpio)).size, d.firmware.pins.length);
    for (const n of d.nets) assert.ok(n.pins.length > 1, `${t}: ${n.name} has one end`);
  }
});
test("the small controller has no ground net to leave unfinished", () => {
  const xiao = options("a number pad with a Seeed XIAO RP2040")[0]!.design!;
  assert.equal(xiao.nets.some((n) => n.name === "GND"), false);
});
test("same sentence, same bytes; and a keyboard survives being taken apart and put back", () => {
  const [a, b] = [options("a compact keyboard with a knob")[0]!.design!, options("a compact keyboard with a knob")[0]!.design!];
  assert.equal(hashOf(a), hashOf(b));
  assert.equal(hashOf(synthesize(extract(a), catalog)), hashOf(a));
});
test("a case wider than the printer is refused with the reason, and accepted for a process that can make it", () => {
  for (const l of KEYBOARD_LAYOUTS) {
    const base = options("a number pad on a Raspberry Pi Pico")[0]!.design!;
    const change = () => applyOperations(base, [{ op: "set_keyboard_layout", layout: l.id }], catalog);
    if (l.cols > HOME_PRINT_COLS) {
      assert.throws(change, (e) => e instanceof Infeasible && /home printer takes 220 mm/.test(e.message + JSON.stringify(e)), l.id);
      const wide = applyOperations(base, [{ op: "set_keyboard_layout", layout: l.id }, { op: "set_mechanical", patch: { processId: "sls-pa12" } }], catalog);
      assert.ok(planCase(wide).widthMm > 220 && planCase(wide).widthMm < 300);
    } else assert.ok(planCase(change()).widthMm <= 220, l.id);
  }
});
test("the plate stands on legs near every key, clear of switches, diodes and screws", () => {
  for (const [t, a] of ASKS) {
    const d = options(t, a)[0]!.design!, p = d.mechanical.keyPlate!, g = d.board.keyGrid!;
    for (const k of g.keys) {
      const x = g.origin.x + (k.x + k.w / 2) * g.unitMm, y = g.origin.y + (k.y + 0.5) * g.unitMm;
      assert.ok(Math.min(...p.supports.map((s) => Math.hypot(s.x - x, s.y - y))) < 15, `${t}: ${k.ref}`);
    }
    for (const s of p.supports) for (const c of d.components) {
      const part = d.parts[c.partId]!; if (!["diode", "mcu-module", "encoder"].includes(part.category)) continue;
      const r = placedRect(part.mechanical!.body, d.board.placements.find((q) => q.ref === c.ref)!);
      assert.ok(!overlaps({ x: s.x, y: s.y, w: p.legDiameterMm, h: p.legDiameterMm }, r), `${t}: a leg stands on ${c.ref}`);
    }
  }
});
test("keys can be changed on each layer, and a layer that does not exist is refused", () => {
  const d = options("a compact keyboard")[0]!.design!, f5 = { type: "key" as const, mods: [], key: "F5" };
  const e = applyOperations(d, [{ op: "set_binding", ref: "SW3", event: "press", layer: 1, action: f5 }, { op: "set_binding", ref: "SW1", event: "press", action: f5 }], catalog);
  assert.deepEqual(e.firmware.layers![0]!.bindings.find((b) => b.ref === "SW3")!.action, f5);
  assert.deepEqual(e.firmware.bindings.find((b) => b.ref === "SW1")!.action, f5);
  assert.deepEqual(e.firmware.layers![1], d.firmware.layers![1]);
  assert.throws(() => applyOperations(d, [{ op: "set_binding", ref: "SW3", event: "press", layer: 3, action: f5 }], catalog), Infeasible);
  assert.throws(() => applyOperations(d, [{ op: "set_button_count", value: 8 }], catalog), Infeasible);
});

test("a wider layout cannot silently switch a named controller or reuse too few pins", () => {
  const base = options("A number pad on a Waveshare RP2040-Zero")[0]!.design!;
  assert.equal(base.firmware.sdkBoard, "waveshare_rp2040_zero");
  assert.throws(() => applyOperations(base, [{ op: "set_keyboard_layout", layout: "48" }, { op: "set_mechanical", patch: { processId: "sls-pa12" } }], catalog), /1 pin short/);
});
test("when a named board cannot do it, the answer names one that can", () => {
  const [none] = options("a 60% keyboard on a Waveshare RP2040-Zero", { keyboard_make: "nylon" });
  assert.equal(none!.view.feasible, false);
  assert.match(none!.view.problems.join(" "), /pins? short.*fits on the .*Change the request to use that board/);
});
