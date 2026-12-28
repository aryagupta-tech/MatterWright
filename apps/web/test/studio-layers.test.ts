import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createDevice } from "@matterwright/emulator";
import type { Firmware, Operation } from "@matterwright/ir";
import { activeOverride, binding, updateLayers, type LayerState } from "../src/lib/keyBindings.ts";

const fixture = (ext: string) => readFileSync(new URL(`../../../packages/emulator/test/fixtures/keyboard-pico.${ext}`, import.meta.url));
const fw = JSON.parse(fixture("firmware.json").toString()) as Firmware;
const key = (key: string) => ({ type: "key" as const, key, mods: [] });

test("editing Numbers does not replace or hide a Main shortcut on the same switch", () => {
  const draft: Operation[] = [{ op: "set_binding", ref: "SW2", event: "press", action: key("9"), layer: 1 }];
  assert.deepEqual(binding(fw, draft, "SW2", "press"), key("Q"));
  draft.push({ op: "set_binding", ref: "SW2", event: "press", action: key("A") });
  assert.deepEqual(binding(fw, draft, "SW2", "press"), key("A"));
  assert.deepEqual(binding(fw, draft, "SW2", "press", 1), key("9"));
  assert.deepEqual(binding(fw, draft, "SW2", "press", 2), key("F1"));
  const disabled = structuredClone(fw);
  disabled.layers![1]!.bindings.push({ ref: "SW1", action: { type: "none" } });
  assert.deepEqual(activeOverride(disabled, new Set([1, 2]), "SW1"), { type: "none" });
});

test("the studio follows the compiled keyboard when both layer keys are held", () => {
  const device = createDevice({ uf2: fixture("uf2"), firmware: fw });
  let state: LayerState = new Map(), sent: string[] = [];
  device.on("log", ({ fields }) => { state = updateLayers(state, fields); });
  device.on("hid", ({ keys }) => { sent = keys; });
  assert.ok(device.runUntil(() => device.usb !== null, 1500));
  device.step(300);
  const press = (ref: string) => { device.press(ref); device.step(40); };
  const release = (ref: string) => { device.release(ref); device.step(40); };
  const check = (ref: string, expected: string) => {
    assert.deepEqual(activeOverride(fw, new Set(state.values()), ref), key(expected));
    press(ref);
    assert.deepEqual(sent, [expected]);
    release(ref);
  };
  press("SW37"); // Numbers
  check("SW2", "1");
  press("SW41"); // Function
  check("SW2", "F1");
  check("SW1", "`"); // Function has no override, Numbers still applies.
  release("SW41");
  check("SW2", "1");
  release("SW37");
  assert.equal(state.size, 0);
});

test("a toggle stays on after release, independently of any key holding the same layer", () => {
  const toggle = { ev: "press", ref: "SW7", act: "layer_toggle:1" };
  let state = updateLayers(new Map(), toggle);
  state = updateLayers(state, { ev: "release", ref: "SW7" });
  assert.deepEqual([...state.values()], [1]);
  state = updateLayers(state, { ev: "press", ref: "SW8", act: "layer_hold:1" });
  state = updateLayers(state, toggle);
  assert.deepEqual([...state.values()], [1]);
  state = updateLayers(state, { ev: "release", ref: "SW8" });
  assert.equal(state.size, 0);
  assert.equal(updateLayers(updateLayers(state, toggle), { ev: "boot" }).size, 0);
});
