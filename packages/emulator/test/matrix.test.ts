import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { Firmware } from "@matterwright/ir";
import { createDevice, type HidEvent, type MatrixKey } from "../src/index.ts";

// Real firmware: "a compact keyboard with a knob", built from the sentence by the local stack. See fixtures/README.md.
const uf2 = readFileSync(new URL("fixtures/keyboard-pico.uf2", import.meta.url));
const firmware = JSON.parse(readFileSync(new URL("fixtures/keyboard-pico.firmware.json", import.meta.url), "utf8")) as Firmware;
const m = firmware.matrix!, key = (r: number, c: number) => m.keys.find((k) => k.row === r && k.col === c)!.ref;
const wired = (diode: MatrixKey["diode"]) => m.keys.map((k): MatrixKey => ({ ref: k.ref, row: m.rows[k.row]!, col: m.cols[k.col]!, diode }));

function boot(diode: MatrixKey["diode"] = m.diodes) {
  const device = createDevice({ uf2, firmware, matrix: wired(diode) });
  let now: string[] = [];
  device.on("hid", (e: HidEvent) => { now = e.keys; });
  assert.ok(device.runUntil(() => device.usb !== null, 1500), device.usbError ?? "no USB device");
  device.step(300);
  const hold = (refs: string[], ms = 40) => { for (const r of refs) device.press(r, { bounceMs: 3 }); device.step(ms); const got = [...now].sort(); for (const r of refs) device.release(r, { bounceMs: 3 }); device.step(ms); return { got, after: now }; };
  return { device, hold };
}
const says = (ref: string) => { const a = firmware.bindings.find((b) => b.ref === ref)!.action; return a.type === "key" ? a.key : a.type === "modifier" ? a.mod : a.type; };
const letters = m.keys.map((k) => k.ref).filter((r) => /^[A-Z]$/.test(says(r)));

test("a pressed key arrives once and is let go", () => {
  const { hold, device } = boot();
  for (const r of [letters[0]!, letters.at(-1)!]) assert.deepEqual(hold([r]), { got: [says(r)], after: [] });
  assert.deepEqual(device.diagnostics, []);
});
test("three corners of a rectangle: three keys with diodes, a fourth one without", () => {
  const corners = [key(0, 1), key(0, 2), key(1, 1)], ghost = key(1, 2);
  assert.deepEqual(boot().hold(corners).got, corners.map(says).sort());
  assert.ok(boot("none").hold(corners).got.includes(says(ghost)));
});
test("with every diode the wrong way round nothing arrives", () => assert.deepEqual(boot("row2col").hold([letters[0]!]).got, []));
test("six letters and Shift together", () => {
  const six = letters.slice(0, 6), shift = m.keys.find((k) => says(k.ref) === "shift")!.ref;
  assert.deepEqual(boot().hold([shift, ...six]).got, ["shift", ...six.map(says)].sort());
});
test("a held layer key changes what the others send", () => {
  const { device, hold } = boot(), at = firmware.bindings.find((b) => b.action.type === "layer" && b.action.layer === 1)!.ref;
  const k = firmware.layers![0]!.bindings.find((b) => b.action.type === "key" && b.action.key === "1")!.ref;
  device.press(at); device.step(40);
  assert.deepEqual(hold([k]).got, ["1"]);
  device.release(at); device.step(40);
  assert.deepEqual(hold([k]).got, [says(k)]);
});
