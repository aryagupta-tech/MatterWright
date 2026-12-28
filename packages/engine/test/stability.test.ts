import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { loadCatalog } from "@matterwright/catalog";
import { Design, hashOf } from "@matterwright/ir";
import { DEFAULT_ENCODER, DEFAULT_MECHANICAL, extract, synthesize, type DesignInputs } from "../src/synthesize.ts";

/**
 * Hashes from bdc5454 with the catalog at that revision.
 * A saved project is found by this hash, so the same inputs must keep giving it.
 */
const RECORDED: Record<string, string> = {
  "raspberry-pi-pico, every part": "d61a1a3860ab506ca05efcf8d3e33a9ab27ffa2d78d978add55b8adad6e45931",
  "raspberry-pi-pico, buttons and knob": "2f676d6d592824f6f0a711820543b74837f5fdec9754817abd77aeae456614e8",
  "seeed-xiao-rp2040, buttons and knob": "d7fc106d5c482486b9b8e79b0d427843a95c9fc5fd4507f7a158c1f14299f3a9",
};

const inputs = (mcu: string, all: boolean): DesignInputs => ({
  spec: {
    title: "Desk pad", summary: "Test", deviceClass: "desk-controller", encoders: 1, display: all, leds: all ? 1 : 0, envSensor: all, quantity: 1,
    buttons: [{ label: "Mute", action: { type: "media", usage: "mute" } }, { label: "Undo", action: { type: "key", mods: ["ctrl"], key: "Z" } }],
  },
  requirements: [], intent: { text: "test", language: "en", english: "test", channel: "api" }, candidateId: "c1",
  choices: { mcu, switchPart: "cherry-mx2a-red", encoderPart: "alps-ec11e15244g1", displayPart: all ? "oled-adafruit-326" : null, sensorPart: all ? "sensirion-sht40" : null, ledPart: all ? "led-green-5mm" : null, layout: "compact" },
  mechanical: DEFAULT_MECHANICAL, encoderBindings: [DEFAULT_ENCODER], ledModes: [], displayTitle: "Desk pad",
});

for (const mcu of ["raspberry-pi-pico", "seeed-xiao-rp2040"]) for (const all of mcu.startsWith("rasp") ? [true, false] : [false]) {
  const name = `${mcu}, ${all ? "every part" : "buttons and knob"}`;
  test(`the design hash has not moved: ${name}`, () => {
    const catalog = loadCatalog();
    // Reconstruct the frozen MX entry from that release. Only new designs
    // include its later contact-resistance and plate-cutout evidence.
    const mx = catalog.get("cherry-mx2a-red")!;
    delete mx.electrical.contactResistanceOhm;
    delete mx.mechanical!.plateCutout;
    delete mx.provenance["electrical.contactResistanceOhm"];
    delete mx.provenance["mechanical.plateCutout"];
    const design = synthesize(inputs(mcu, all), catalog);
    assert.equal(hashOf(design), RECORDED[name]);
    assert.equal(hashOf(synthesize(extract(design), catalog)), RECORDED[name], "an edit starts from the same design");
  });
}

test("a design saved before still loads and keeps its hash", () => {
  const saved = JSON.parse(readFileSync(new URL("../../../workers/common/fixtures/desk-controller.design.json", import.meta.url), "utf8"));
  assert.equal(hashOf(Design.parse(saved)), "c35482639a5ad0789bb63248301e063002b31b5606f3ccdf223736300c68b194");
});
