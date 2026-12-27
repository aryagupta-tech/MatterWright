import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { loadCatalog } from "@matterwright/catalog";
import { Design, hashOf } from "@matterwright/ir";
import { DEFAULT_ENCODER, DEFAULT_MECHANICAL, extract, synthesize, type DesignInputs } from "../src/synthesize.ts";

/**
 * Hashes recorded before other boards, the light sensor and the buzzer existed.
 * A saved project is found by this hash, so the same inputs must keep giving it.
 */
const RECORDED: Record<string, string> = {
  "raspberry-pi-pico, every part": "ac3c7e75b38c5021aa54895c7848612bbe7eb6948bf3482dfed69af591410fbe",
  "raspberry-pi-pico, buttons and knob": "6697152cf9370d2ec9da9312ba283a27050f74c52be03e671c32ac9ebd8b023b",
  "seeed-xiao-rp2040, buttons and knob": "edb27aa5b5dd5b04fa40a5293ff05c81f34823b167be6e721e65847af35d12dc",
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
    const design = synthesize(inputs(mcu, all), catalog);
    assert.equal(hashOf(design), RECORDED[name]);
    assert.equal(hashOf(synthesize(extract(design), catalog)), RECORDED[name], "an edit starts from the same design");
  });
}

test("a design saved before still loads and keeps its hash", () => {
  const saved = JSON.parse(readFileSync(new URL("../../../workers/common/fixtures/desk-controller.design.json", import.meta.url), "utf8"));
  assert.equal(hashOf(Design.parse(saved)), "c35482639a5ad0789bb63248301e063002b31b5606f3ccdf223736300c68b194");
});
