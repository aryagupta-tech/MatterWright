import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import type { Firmware } from "@matterwright/ir";
import { type HidEvent, type LogEvent, crc8, createDevice, decodeReport, parseReportDescriptor, parseUf2 } from "../src/index.ts";

// Real firmware, compiled by the firmware worker from a synthetic design. See fixtures/make.sh.
const uf2 = readFileSync(new URL("fixtures/full-pico.uf2", import.meta.url));
const firmware = JSON.parse(readFileSync(new URL("fixtures/full-pico.firmware.json", import.meta.url), "utf8")) as Firmware;

function boot() {
  const device = createDevice({ uf2, firmware }), hid: HidEvent[] = [], log: LogEvent[] = [];
  device.on("hid", (e) => { hid.push(e); });
  device.on("log", (e) => { log.push(e); });
  assert.ok(device.runUntil(() => device.usb !== null, 1500), device.usbError ?? "no USB device");
  device.step(300);
  return { device, hid, log, keys: () => hid.splice(0).map((e) => e.keys.join("+")) };
}
const lit = (fb: Uint8Array) => fb.reduce((a, b) => a + b, 0);

describe("a device with every kind of part", () => {
  const { device, log, keys } = boot();

  test("starts, enumerates and reports nothing odd", () => {
    assert.equal(device.state, "running");
    assert.deepEqual(device.diagnostics, []);
    assert.ok(log.some((l) => l.fields.ev === "ready"));
    assert.equal(device.usb!.product, "Studio console");
    assert.deepEqual(device.usb!.hid!.parsed.applications, ["1:6", "12:1"]);
  });
  test("a press sends the bound key and a release", () => {
    device.press("SW3", { bounceMs: 4 }); device.step(40);
    assert.deepEqual(keys(), ["ctrl+shift+Z"]);
    device.release("SW3", { bounceMs: 4 }); device.step(40);
    assert.deepEqual(keys(), [""]);
    assert.throws(() => device.press("SW99"), /not a button/);
    assert.throws(() => device.press("LED1"), /not a button/);
  });
  test("a knob sends one report pair per detent", () => {
    device.step(device.turn("ENC1", 2) + 60);
    assert.deepEqual(keys(), ["volume_up", "", "volume_up", ""]);
    device.step(device.turn("ENC1", -1, { bounceMs: 1 }) + 60);
    assert.deepEqual(keys(), ["volume_down", ""]);
    device.press("ENC1"); device.step(40); device.release("ENC1"); device.step(40);
    assert.deepEqual(keys(), ["mute", ""]);
  });
  test("the display follows the climate and the pages", () => {
    const first = device.framebuffer();
    assert.equal(first.length, 128 * 64);
    assert.ok(lit(first) > 100);
    let frames = 0;
    const off = device.on("display", (e) => { frames++; assert.equal(e.framebuffer.length, 128 * 64); });
    device.setClimate(31.4, 62);
    device.step(2500);
    off();
    assert.ok(frames > 0);
    assert.notDeepEqual(device.framebuffer(), first);
    const last = log.filter((l) => l.fields.ev === "climate").at(-1)!;
    assert.ok(Math.abs(Number(last.fields.t_c100) - 3140) <= 1 && Math.abs(Number(last.fields.rh_c100) - 6200) <= 1, last.line);
    const before = device.framebuffer();
    device.press("ENC2"); device.step(40); device.release("ENC2"); device.step(100);
    assert.notDeepEqual(device.framebuffer(), before);
  });
  test("a sensor with wrong checksums is not believed", () => {
    const n = log.length;
    device.setSensorNoise(true); device.step(2500); device.setSensorNoise(false);
    assert.ok(log.slice(n).some((l) => l.fields.state === "bad_crc"));
    assert.ok(!log.slice(n).some((l) => l.fields.ev === "climate"));
  });
  test("lights fade and answer key presses", () => {
    const seen = new Map<string, number[]>();
    const off = device.on("led", (e) => { seen.set(e.ref, [...(seen.get(e.ref) ?? []), e.brightness]); });
    device.press("SW1"); device.step(500); device.release("SW1"); device.step(100);
    off();
    assert.ok(Math.max(...seen.get("LED3")!) > 0.5 && seen.get("LED3")!.at(-1) === 0);
    assert.ok(seen.get("LED2")!.length > 20);
    assert.equal(device.pins().find((p) => p.role === "LED1")!.duty, 1);
  });
  test("a hanging bus does not stop the keys, and the display comes back", () => {
    keys();
    device.setI2cFault("hang"); device.step(500);
    device.press("SW1"); device.step(40); device.release("SW1"); device.step(40);
    assert.deepEqual(keys(), ["ctrl+C", ""]);
    device.setI2cFault("none"); device.step(4500);
    assert.ok(lit(device.framebuffer()) > 100);
  });
  test("reset starts it again", () => {
    const t = device.time;
    device.reset();
    assert.ok(device.runUntil(() => device.usb !== null, 1500));
    assert.ok(device.time > t);
  });
});

test("start and stop run it in real time without long pauses", async () => {
  const { device } = boot();
  const from = device.time, began = performance.now();
  let longest = 0, last = began;
  const watch = setInterval(() => { const now = performance.now(); longest = Math.max(longest, now - last); last = now; }, 1);
  device.start();
  assert.ok(device.running);
  await new Promise((r) => setTimeout(r, 500));
  device.stop();
  clearInterval(watch);
  const wall = performance.now() - began, ran = device.time - from;
  assert.ok(ran > 0.4 * wall && ran < 1.1 * wall, `ran ${ran.toFixed(0)} ms in ${wall.toFixed(0)} ms`);
  assert.ok(longest < 100, `blocked for ${longest.toFixed(0)} ms`); // 5 ms slices; the margin is for busy test machines
  const t = device.time;
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(device.time, t);
});

test("the main entry does not import Node modules", () => {
  const seen = new Set<string>();
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    const text = readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
    assert.doesNotMatch(text, /from "node:|require\(|\bBuffer\b|\bprocess\./, file);
    for (const m of text.matchAll(/from "\.\/([\w-]+\.ts)"/g)) visit(m[1]!);
  };
  visit("index.ts");
  assert.ok(seen.size >= 9);
});

test("damaged firmware is refused", () => {
  assert.throws(() => parseUf2(new Uint8Array(0)));
  assert.throws(() => parseUf2(new Uint8Array(1024)));
  assert.throws(() => parseUf2(uf2.subarray(0, 700)));
});

test("SHT4x checksum matches the datasheet example", () => assert.equal(crc8(0xbe, 0xef), 0x92));

test("a boot keyboard descriptor is understood", () => {
  // From the HID specification, appendix E.6, without the LED output report.
  const d = parseReportDescriptor(Uint8Array.from([5, 1, 9, 6, 0xa1, 1, 5, 7, 0x19, 0xe0, 0x29, 0xe7, 0x15, 0, 0x25, 1, 0x75, 1, 0x95, 8, 0x81, 2, 0x95, 1, 0x75, 8, 0x81, 1, 0x95, 6, 0x75, 8, 0x15, 0, 0x25, 0x65, 5, 7, 0x19, 0, 0x29, 0x65, 0x81, 0, 0xc0]));
  assert.deepEqual(d.applications, ["1:6"]);
  assert.deepEqual(decodeReport(d, Uint8Array.of(2, 0, 4, 0, 0, 0, 0, 0)).active.map((u) => u.usage), [0xe1, 0x04]);
});
