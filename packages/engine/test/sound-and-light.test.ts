import assert from "node:assert/strict";
import { test } from "node:test";
import { boardOptions, compile, extractOffline, missingFeatures } from "@matterwright/ai";
import { loadCatalog, releaseBlockers } from "@matterwright/catalog";
import type { Design, Operation } from "@matterwright/ir";
import { applyOperations, generateCandidates, type DeviceSpec } from "../src/index.ts";

const catalog = loadCatalog(), boards = boardOptions(catalog.values());
const env = { verdict: "supported" as const, reasons: [], alternative: null, decidedBy: [], deviceClass: null, probabilities: {}, battery: false };
const designs = (t: string): Design[] => {
  const c = compile(t, extractOffline(t), env, {}, boards, missingFeatures(catalog.values()));
  assert.ok(c.device, `${t}: ${JSON.stringify(c.questions)}`);
  return generateCandidates(c.device as DeviceSpec, { text: t, language: "en-IN", english: t, channel: "text" }, catalog).flatMap((k) => (k.design ? [k.design] : []));
};
const gpio = (d: Design, role: string) => d.firmware.pins.find((p) => p.role === role)!.gpio;

test("the real catalog has every part these features need", () => assert.equal(missingFeatures(catalog.values()).size, 0));

test("every controller board takes a screen, a light sensor and a buzzer", () => {
  const seen = new Set<string>();
  for (const name of ["Pico", "XIAO RP2040", "KB2040", "SparkFun Pro Micro", "Waveshare RP2040-Zero"]) {
    const list = designs(`2 buttons, a small screen, a light sensor and a buzzer on a ${name}`);
    assert.ok(list.length, name);
    for (const d of list) {
      seen.add(d.components.find((c) => c.ref === "U1")!.partId);
      for (const p of Object.values(d.parts)) assert.deepEqual(releaseBlockers(p), [], p.id);
      assert.ok(d.firmware.buzzer && d.firmware.sensors.some((s) => s.driver === "bh1750"), name);
    }
  }
  assert.equal(seen.size, 5);
});

test("the module's own regulator output and its address pin stay unconnected", () => {
  const [d] = designs("show how bright my room is on a small screen");
  assert.deepEqual(d!.nets.flatMap((n) => n.pins.filter((p) => p.ref === "U3").map((p) => `${n.name}.${p.pin}`)).sort(), ["+3V3.1", "GND.3", "I2C_SCL.4", "I2C_SDA.5"]);
});

test("a buzzer never shares a PWM slice with a light, because its tone sets the slice's frequency", () => {
  for (const d of designs("4 buttons, a knob, a small screen, 6 lights and a buzzer")) {
    const slice = (g: number) => (g >> 1) % 8, lights = d.firmware.leds.map((l) => gpio(d, l.ref));
    assert.equal(lights.length, 6);
    assert.ok(!lights.some((g) => slice(g) === slice(gpio(d, "BZ1"))));
    assert.equal(new Set(lights.map((g) => g % 16)).size, 6, "each light has an output of its own");
  }
});

test("both parts can be added to a finished design and taken out again", () => {
  const [d] = designs("3 buttons and a small screen"), present = (x: Design, ref: string) => x.components.some((c) => c.ref === ref);
  const on: Operation[] = [{ op: "set_buzzer", present: true }, { op: "set_light_sensor", present: true }];
  const more = applyOperations(d!, on, catalog);
  assert.ok(present(more, "BZ1") && present(more, "U3"));
  const back = applyOperations(more, on.map((o) => ({ ...o, present: false }) as Operation), catalog);
  assert.ok(!present(back, "BZ1") && !present(back, "R21") && !present(back, "U3"));
});

test("a keyboard refuses both with a reason", () => {
  const [pad] = designs("a number pad");
  for (const op of ["set_buzzer", "set_light_sensor"] as const) assert.throws(() => applyOperations(pad!, [{ op, present: true }], catalog), /keyboard cannot have/);
});
