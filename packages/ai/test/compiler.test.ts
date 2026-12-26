import assert from "node:assert/strict";
import { test } from "node:test";
import { compile, extractOffline, isGrounded, parseAction, saysNumber } from "../src/index.ts";

const count = (t: string, kind: string) => extractOffline(t).features.find((f) => f.kind === kind)?.count;
test("counts are read across adjectives but not across clauses", () => {
  assert.equal(count("a small USB-powered desk controller with four customizable buttons, a rotary knob and an OLED display", "button"), 4);
  assert.equal(count("a desk controller with buttons", "button"), null);
  assert.equal(count("3 white LEDs", "light"), 3);
  assert.equal(count("twelve mechanical keys and two knobs", "knob"), 2);
  assert.equal(count("an OLED display", "light"), undefined);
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
