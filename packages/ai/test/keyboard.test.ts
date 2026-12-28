import assert from "node:assert/strict";
import { test } from "node:test";
import { Design, keyboardLayout, KEYBOARD_LAYOUTS, Operation } from "@matterwright/ir";
import { compile, crossCheck, extract, extractOffline, interpretEdit, keyboardSize, parseAction, parseChange, SarvamGateway, type Extraction } from "../src/index.ts";
import { readFileSync } from "node:fs";

const env = { verdict: "supported" as const, reasons: [], alternative: null, decidedBy: [], deviceClass: null, probabilities: {}, battery: false };
const make = (t: string, answers: Record<string, string> = {}) => compile(t, extractOffline(t), env, answers);

test("a keyboard asked for in plain words becomes a ready layout", () => {
  for (const [t, keys, knobs] of [["a number pad", 20, 0], ["A numpad with a volume knob", 20, 1], ["a compact keyboard with a knob", 44, 1], ["a 40% keyboard", 44, 0], ["a 40 key keyboard", 40, 0]] as const) {
    const d = make(t).device;
    assert.equal(d?.deviceClass, "keyboard", t); assert.equal(d.buttons.length, keys, t); assert.equal(d.encoders, knobs, t);
    assert.equal(d.keyboard!.rows * d.keyboard!.cols, keys);
  }
  const small = make("a compact keyboard");
  assert.equal(small.device!.keyboard!.layers.length, 2);
  assert.match(small.view.assumptions.join(" "), /44 keys/); assert.match(small.view.assumptions.join(" "), /stabilisers/);
  assert.equal(small.view.requirements.find((r) => r.metric?.name === "button_count")?.metric?.value, 44);
});
test("words about keyboards that do not ask for one are left alone", () => {
  for (const t of ["a macro pad with 4 keys that sends keyboard shortcuts", "4 buttons, works as a USB keyboard", "a knob to put next to my keyboard", "two mechanical keyboard switches and a knob", "a mini keyboard with 6 keys"]) assert.notEqual(make(t).device?.deviceClass, "keyboard", t);
  assert.equal(make("a mini keyboard with 6 keys").device?.buttons.length, 6);
  assert.equal(make("a mini keyboard with 6 keys").device?.keyboard, undefined);
});
test("a size nobody can build yet is a question that says so, never a silent change", () => {
  for (const [t, why] of [["a keyboard", /did not say a size/], ["a 104 key keyboard", /60 is the most/], ["a full size keyboard", /60 keys is the most/], ["a keyboard with a number pad", /more than 60 keys/], ["a 17 key number pad", /17 keys.*has 20/], ["a 75% keyboard", /not one of the ready/], ["a 45 key keyboard", /45 keys/]] as const) {
    const c = make(t);
    assert.equal(c.device, null, t); assert.equal(c.questions[0]?.id, "keyboard_size", t); assert.match(c.questions[0]!.why, why, t);
    assert.deepEqual(c.questions[0]!.options.map((o) => o.value), KEYBOARD_LAYOUTS.map((l) => l.id));
  }
  assert.equal(make("a keyboard", { keyboard_size: "40" }).device?.buttons.length, 40);
});
test("a keyboard wider than a home printer needs a choice", () => {
  const t = "a 60% keyboard", c = make(t);
  assert.equal(c.device, null); assert.equal(c.questions[0]!.id, "keyboard_make");
  const nylon = make(t, { keyboard_make: "nylon" }).device!, small = make(t, { keyboard_make: "smaller" }).device!;
  assert.deepEqual([nylon.buttons.length, nylon.look.process], [60, "sls-pa12"]); assert.deepEqual([small.buttons.length, small.look.process], [44, undefined]);
});
test("screens and lights on a keyboard are named as left out", () => {
  const t = "a compact keyboard with a screen and three lights", c = make(t);
  assert.equal(c.device, null); assert.deepEqual(c.view.unsupported.map((u) => u.message), ["a display on a keyboard", "lights on a keyboard"]);
  const d = make(t, { unsupported: "continue" }).device!;
  assert.deepEqual([d.display, d.leds, d.buttons.length], [false, 0, 44]);
});
test("a buzzer or a light sensor on a keyboard is named as left out", () => {
  const t = "a number pad that beeps, with a light sensor", c = make(t);
  assert.equal(c.device, null); assert.deepEqual(c.view.unsupported.map((u) => u.message), ["a light sensor in a keyboard", "a buzzer in a keyboard"]);
  const d = make(t, { unsupported: "continue" }).device!;
  assert.deepEqual([d.lightSensor ?? false, d.buzzer ?? false, d.buttons.length], [false, false, 20]);
});
test("a stated size is read from digits or words, and a wrong count from the model cannot add keys", () => {
  assert.deepEqual(keyboardSize("a sixty percent keyboard", null), { kind: "layout", id: "60", assumed: "A 60% keyboard usually has 61 keys with some long ones. This one has 60 keys of one width." });
  assert.equal(keyboardSize("a compact keyboard, 50% cheaper than others", null).kind, "layout");
});

const gatewayWith = (reply: unknown) => {
  const seen: { system: string; user: string }[] = [];
  const g = new SarvamGateway({ apiKey: "test-only", hooks: { cacheGet: async () => undefined, cacheSet: async () => {}, record: async () => {}, remainingInr: async () => 100 } });
  g.structured = (async (o: { schema: { parse(v: unknown): unknown }; system: string; user: string }) => { seen.push(o); return o.schema.parse(reply); }) as typeof g.structured;
  return { g, seen };
};
const reply = (over: Partial<Extraction>): Extraction => ({ title: "Keyboard", summary: "A keyboard.", features: [], limits: [], controls: [], look: { style: null, color: null, quote: null }, priorities: { cost: 0, size: 0, simplicity: 0 }, quantity: null, unsupported: [], ...over });
test("the model's answer is checked against the words (mocked model)", async () => {
  const t = "I want a small keyboard with a volume knob";
  const { g, seen } = gatewayWith(reply({ features: [{ kind: "keyboard", count: null, optional: false, quote: "a small keyboard" }, { kind: "knob", count: 1, optional: false, quote: "a volume knob" }, { kind: "display", count: 1, optional: false, quote: "a small keyboard" }] }));
  const { extraction, method } = await extract(t, g, { orgId: "o" });
  assert.equal(method, "sarvam-105b"); assert.match(seen[0]!.system, /"keyboard" means/);
  assert.deepEqual(extraction.features.map((f) => f.kind).sort(), ["keyboard", "knob"]);
  const d = compile(t, extraction, env, {}).device!;
  assert.deepEqual([d.deviceClass, d.buttons.length, d.encoders], ["keyboard", 44, 1]);
  // "Keyboard shortcuts" is not a keyboard, even when the model says so; and a keyboard the model missed is put back.
  const u = "six buttons for keyboard shortcuts", wrong = await extract(u, gatewayWith(reply({ features: [{ kind: "keyboard", count: 6, optional: false, quote: "keyboard shortcuts" }] })).g, { orgId: "o" });
  assert.equal(wrong.extraction.features.some((f) => f.kind === "keyboard"), false);
  assert.ok(crossCheck("a number pad please", reply({})).extraction.features.some((f) => f.kind === "keyboard"));
});
test("keyboard edits become typed operations (mocked model)", async () => {
  assert.deepEqual(parseChange("set_action | SW12 layer 2 | F5"), { op: "set_action", target: "SW12", event: null, number: null, text: "F5", layer: 2 });
  assert.deepEqual(parseAction("shift"), { type: "modifier", mod: "shift" }); assert.deepEqual(parseAction("LAYER 1"), { type: "layer", layer: 1, mode: "hold" }); assert.deepEqual(parseAction("KP_7"), { type: "key", mods: [], key: "KP_7" });
  const d = Design.parse(JSON.parse(readFileSync(new URL("../../../workers/common/fixtures/desk-controller.design.json", import.meta.url), "utf8")));
  const { g } = gatewayWith({ intent: "change", changes: ["set_keyboard_layout | | 44", "set_keyboard_layout | | number pad", "set_action | SW3 layer 1 | CAPS_LOCK", "set_keyboard_layout | | 104"], answer: "" });
  const r = await interpretEdit("make it a keyboard", d, [], { failed: [], level: "DRAFT" }, g, { orgId: "o", projectId: "p" });
  assert.deepEqual(r.operations, [{ op: "set_keyboard_layout", layout: "44" }, { op: "set_keyboard_layout", layout: "numpad" }, { op: "set_binding", ref: "SW3", event: "press", layer: 1, action: { type: "key", mods: [], key: "CAPS_LOCK" } }]);
  assert.equal(r.problems.length, 1);
});
test("every ready layout is complete: all letters and digits can be typed, and each layer can be left again", () => {
  for (const l of KEYBOARD_LAYOUTS) {
    assert.equal(l.keys.length, l.rows * l.cols, l.id);
    const all = [...l.keys, ...l.layers.flatMap((x) => x.keys)].flatMap((k) => (k.action.type === "key" ? [k.action.key] : []));
    if (l.id === "numpad") for (const k of "0123456789") assert.ok(all.includes(`KP_${k}`), k);
    else for (const k of "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-=[]\\;'`,./") assert.ok(all.includes(k), `${l.id}: ${k}`);
    for (const x of l.layers) for (const k of x.keys) assert.notEqual(l.keys[k.key]!.action.type, "layer", `${l.id}: ${x.name} covers the key that holds it`);
    for (const k of l.keys) assert.ok(k.label.length <= 12);
    assert.ok(Operation.safeParse({ op: "set_keyboard_layout", layout: l.id }).success);
  }
  assert.equal(keyboardLayout("104"), undefined);
});
