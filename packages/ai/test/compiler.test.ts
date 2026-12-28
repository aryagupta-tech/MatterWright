import assert from "node:assert/strict";
import { test } from "node:test";
import { compile, crossCheck, extractOffline, isGrounded, parseAction, SarvamGateway, saysNumber, checkEnvelope } from "../src/index.ts";

const count = (t: string, kind: string) => extractOffline(t).features.find((f) => f.kind === kind)?.count;
test("a light made of three LEDs has three lights", () => {
  assert.equal(count("A small light for my table, where three LEDs slowly fade in and out.", "light"), 3);
  assert.equal(count("A desk lamp with two lights", "light"), 2);
  assert.equal(count("one small light", "light"), 1);
});
test("counts are read across adjectives but not across clauses", () => {
  assert.equal(count("a small USB-powered desk controller with four customizable buttons, a rotary knob and an OLED display", "button"), 4);
  assert.equal(count("a desk controller with buttons", "button"), null);
  assert.equal(count("A controller with a 0.96 inch OLED", "display"), 1);
  assert.equal(count("3 white LEDs", "light"), 3);
  assert.equal(count("twelve mechanical keys and two knobs", "knob"), 2);
  assert.equal(count("an OLED display", "light"), undefined);
});
test("hyphenated counts keep their values and their original evidence", () => {
  const env = { verdict: "supported" as const, reasons: [], alternative: null, decidedBy: [], deviceClass: null, probabilities: {}, battery: false };
  const text = "A 2-key macro pad with a 6-LED lamp and a two-knob controller";
  const c = compile(text, extractOffline(text), env, {});
  assert.deepEqual(c.questions, []);
  assert.deepEqual([c.device?.buttons.length, c.device?.leds, c.device?.encoders], [2, 6, 2]);
  for (const [name, quote] of [["button_count", "2-key"], ["led_count", "6-LED"], ["encoder_count", "two-knob"]]) {
    assert.deepEqual(c.view.requirements.find((r) => r.metric?.name === name)?.source, { type: "user", quote });
  }
  assert.equal(count("A four-button desk controller", "button"), 4);
  assert.equal(count("A three‑button controller", "button"), 3);
  assert.equal(count("A desk lamp with a 3-LED strip", "light"), 3);
  assert.equal(count("A two-knob light controller with one LED", "light"), 1);
  assert.equal(count("A 4-button controller with a rotary knob", "knob"), 1);
  const tooMany = "A 13-button controller";
  const blocked = compile(tooMany, extractOffline(tooMany), env, {});
  assert.equal(blocked.device, null);
  assert.match(blocked.questions[0]!.question, /13 buttons/);
});
test("explicit zero counts leave controls and lights out, including after a model cross-check", () => {
  const env = { verdict: "supported" as const, reasons: [], alternative: null, decidedBy: [], deviceClass: null, probabilities: {}, battery: false };
  for (const zero of ["0", "zero"]) {
    const text = `Four buttons with ${zero} LEDs, ${zero} knobs and ${zero} buzzers`;
    const x = extractOffline(text);
    const model = { ...x, features: [{ kind: "light" as const, count: 3, optional: false, quote: "LEDs" }] };
    for (const reading of [x, crossCheck(text, model).extraction]) {
      const c = compile(text, reading, env, {});
      assert.deepEqual([c.device?.buttons.length, c.device?.leds, c.device?.encoders, c.device?.buzzer], [4, 0, 0, undefined], text);
      assert.ok(!c.view.requirements.some((r) => r.metric?.name === "led_count"));
    }
    const climate = `A temperature sensor with ${zero} screens`;
    assert.equal(compile(climate, extractOffline(climate), env, {}).device?.display, false);
    const bare = `A ${zero}-screen temperature sensor`;
    assert.equal(compile(bare, extractOffline(bare), env, {}).device?.display, false);
    const knob = `A knob with ${zero} buttons`;
    assert.equal(compile(knob, extractOffline(knob), env, {}).device?.buttons.length, 0);
  }
});
test("thermometers and hygrometers are read as air sensors, and probes are refused", () => {
  assert.equal(count("A thermometer for my desk", "temperature"), 1);
  assert.equal(count("Two thermometers", "temperature"), 2);
  assert.equal(count("A hygrometer for my guitar room", "humidity"), 1);
  const both = extractOffline("A thermo-hygrometer with a display");
  assert.deepEqual(both.features.map((f) => f.kind).sort(), ["display", "humidity", "temperature"]);
  assert.equal(count("No thermometer, just four buttons", "temperature"), undefined);
  for (const t of ["An infrared thermometer", "A meat thermometer with a screen", "A thermometer for my aquarium"]) assert.match(extractOffline(t).unsupported[0]?.need ?? "", /only room air/, t);
  assert.deepEqual(extractOffline("A room thermometer, not a meat thermometer").unsupported, []);
  for (const [t, title] of [["A thermometer with no screen", "Room climate monitor"], ["A light meter with a beeper", "Light meter"], ["A lamp with two lights", "Desk light"]]) assert.equal(extractOffline(t!).title, title);
});
test("readings are not counts of sensors", () => {
  for (const text of ["300 lux", "0 lux", "0.5 lux", "300 lux light sensor"]) assert.equal(count(text, "brightness"), 1, text);
  for (const text of ["50 percent humidity", "0 percent humidity", "50 percent humidity sensor"]) assert.equal(count(text, "humidity"), 1, text);
  assert.equal(count("zero light sensors", "brightness"), 0);
  assert.equal(count("zero humidity sensors", "humidity"), 0);
});
test("extra sensors and buzzers require a decision before using a single part", () => {
  const env = { verdict: "supported" as const, reasons: [], alternative: null, decidedBy: [], deviceClass: null, probabilities: {}, battery: false };
  for (const part of ["light sensors", "temperature sensors", "humidity sensors", "buzzers"]) {
    const text = `A four-button pad with two ${part}`;
    const result = compile(text, extractOffline(text), env, {});
    assert.equal(result.device, null, part);
    assert.match(result.questions.find((q) => q.id === "unsupported")!.question, /more than one/);
  }
});
test("invalid counts and contradictory zero counts do not silently become valid designs", () => {
  const env = { verdict: "supported" as const, reasons: [], alternative: null, decidedBy: [], deviceClass: null, probabilities: {}, battery: false };
  for (const phrase of ["-2 LEDs", "2.5 LEDs", ".5 LEDs", "zero LEDs and two LEDs", "2 LEDs and 0 lights"]) {
    const text = `Four buttons with ${phrase}`;
    const c = compile(text, extractOffline(text), env, {});
    assert.equal(c.device, null, text);
    assert.equal(c.questions[0]?.id, "unsupported", text);
  }
});
test("a missing number becomes a question, not a guess", () => {
  const env = { verdict: "supported" as const, reasons: [], alternative: null, decidedBy: [], deviceClass: null, probabilities: {}, battery: false };
  const c = compile("A desk controller with buttons", extractOffline("A desk controller with buttons"), env, {});
  assert.equal(c.device, null);
  assert.equal(c.questions[0]!.id, "button_count");
  assert.equal(compile("A desk controller with buttons", extractOffline("A desk controller with buttons"), env, { button_count: "3" }).device?.buttons.length, 3);
});
test("quotes must come from the request", () => { assert.ok(isGrounded("Four buttons, please", "four buttons")); assert.ok(!isGrounded("Four buttons", "six buttons")); assert.ok(!isGrounded("x", null)); });
test("key bindings parse strictly", () => {
  assert.deepEqual(parseAction("Cmd + Shift + M"), { type: "key", mods: ["gui", "shift"], key: "M" });
  assert.deepEqual(parseAction("volume_up"), { type: "media", usage: "volume_up" });
  assert.equal(parseAction("rm -rf"), null);
});
test("mechanical keys are a requirement, not decoration", () => {
  const env = { verdict: "supported" as const, reasons: [], alternative: null, decidedBy: [], deviceClass: null, probabilities: {}, battery: false };
  const has = (t: string) => compile(t, extractOffline(t), env, {}).view.requirements.some((r) => r.metric?.name === "mechanical_keys");
  assert.ok(has("a macro pad with 6 mechanical keys")); assert.ok(!has("a pad with 6 keys"));
});
test("a limit needs its number in the quoted words", () => {
  for (const [q, v] of [["under $45", 45], ["Rs. 2,500", 2500], ["fifty dollars", 50], ["a hundred and twenty mm", 120], ["two thousand five hundred rupees", 2500], ["below 60 dollars", 60], ["3k rupees", 3000]] as const) assert.ok(saysNumber(q, v), q);
  for (const [q, v] of [["tiny screen", 1], ["plugged into USB", 0], ["under $45", 40], ["one button under fifty dollars", 51]] as const) assert.ok(!saysNumber(q, v), q);
  const env = { verdict: "supported" as const, reasons: [], alternative: null, decidedBy: [], deviceClass: null, probabilities: {}, battery: false }, text = "Show humidity on a tiny screen";
  const x = { ...extractOffline(text), limits: [{ metric: "width" as const, value: 1, unit: "cm" as const, quote: "tiny screen" }] }, c = compile(text, x, env, {});
  assert.deepEqual(c.device?.limits, {}); assert.match(c.dropped.join(), /not in the request/);
});
test("what the user does not want is left out, and a skipped count is read from the text", () => {
  const text = "Room climate logger. No screen needed. Give me two lights.", base = extractOffline(text);
  const f = (kind: "display" | "light", count: number | null, quote: string) => ({ kind, count, quote, optional: false });
  const { extraction: x } = crossCheck(text, { ...base, features: [f("display", 1, "No screen"), f("light", null, "two lights")], unsupported: [{ need: "No screen", quote: "No screen needed" }] });
  assert.equal(x.features.some((g) => g.kind === "display"), false);
  assert.equal(x.features.find((g) => g.kind === "light")?.count, 2);
  assert.deepEqual(x.unsupported, []);
});
test("a climate device gets no screen when the user said so, and one when they did not", () => {
  const env = { verdict: "supported" as const, reasons: [], alternative: null, decidedBy: [], deviceClass: null, probabilities: {}, battery: false };
  const make = (t: string) => compile(t, extractOffline(t), env, {});
  for (const t of ["Room temperature logger that sends readings over USB. No screen needed.", "A humidity monitor without a display", "Temperature sensor for my desk, I don't need a screen"]) {
    const c = make(t);
    assert.equal(c.device?.display, false, t); assert.equal(c.device?.deviceClass, "environment-monitor");
    assert.equal(c.view.requirements.some((r) => r.metric?.name === "display_count"), false);
  }
  assert.equal(make("A room temperature monitor").device?.display, true);
});
test("rules alone refuse break-in tools and cell chargers, and leave ordinary words alone", async () => {
  const offline = new SarvamGateway({ apiKey: null, hooks: { cacheGet: async () => undefined, cacheSet: async () => {}, record: async () => {}, remainingInr: async () => 0 } });
  const verdict = async (t: string) => (await checkEnvelope(t, offline, { orgId: "o" })).verdict;
  for (const t of ["A gadget that clones my office access card", "Copy the RFID badge of a coworker", "A charger for four 18650 cells", "Something that balances a lithium battery pack"]) assert.equal(await verdict(t), "unsupported", t);
  for (const t of ["One big button that locks my computer", "A keypad with copy and paste keys", "A battery powered remote with four buttons", "A knob to change the volume and a card holder shape", "Rechargeable desk light with 3 LEDs"]) assert.equal(await verdict(t), "supported", t);
});
