import assert from "node:assert/strict";
import { test } from "node:test";
import { boardOptions, compile, extractOffline, missingFeatures } from "@matterwright/ai";
import { loadCatalog } from "@matterwright/catalog";
import { generateCandidates, type DeviceSpec } from "../src/index.ts";

const catalog = loadCatalog();
const env = { verdict: "supported" as const, reasons: [], alternative: null, decidedBy: [], deviceClass: null, probabilities: {}, battery: false };
const read = (t: string, answers: Record<string, string> = {}, missing = missingFeatures(catalog.values())) => compile(t, extractOffline(t), env, answers, boardOptions(catalog.values()), missing);

test("a brief that is accepted always leads to a design", () => {
  for (const t of ["3 buttons and a buzzer", "a light sensor and 2 lights", "a knob on a KB2040 that beeps", "4 buttons, a knob and a small screen on a Waveshare RP2040-Zero", "a temperature display with an ambient light sensor", "a number pad with a SparkFun Pro Micro", "6 buttons, 2 knobs and USB-C"]) {
    const c = read(t, { unsupported: "continue" });
    assert.ok(c.device, t);
    assert.ok(generateCandidates(c.device as DeviceSpec, { text: t, language: "en-IN", english: t, channel: "text" }, catalog).some((k) => k.design), t);
  }
});

test("a feature without a verified part is named and asked about, never dropped in silence", () => {
  const none = new Map([["buzzer", "a buzzer"], ["brightness", "a light sensor"]] as const);
  for (const [t, need] of [["3 buttons and a buzzer", "a buzzer"], ["2 lights and an ambient light sensor", "a light sensor"]] as const) {
    const c = read(t, {}, none);
    assert.equal(c.device, null, t);
    assert.match(c.questions.find((q) => q.id === "unsupported")!.question, new RegExp(need), t);
    assert.ok(c.view.unsupported.some((u) => u.message === need), t);
    assert.ok(read(t, { unsupported: "continue" }, none).device, t);
  }
  const alone = read("a buzzer", {}, none);
  assert.equal(alone.device, null); assert.ok(alone.view.unsupported.some((u) => u.message === "a buzzer"));
  assert.equal(missingFeatures([]).size, 2);
});
