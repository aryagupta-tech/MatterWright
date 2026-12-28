import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Design, Part } from "@matterwright/ir";
import { boardOptions, boardWish, compile, extract, extractOffline, interpretEdit, SarvamGateway } from "../src/index.ts";

const dir = fileURLToPath(new URL("../../catalog/parts/", import.meta.url));
const catalog = readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => Part.parse(JSON.parse(readFileSync(dir + f, "utf8"))));
const boards = boardOptions(catalog);
const env = { verdict: "supported" as const, reasons: [], alternative: null, decidedBy: [], deviceClass: null, probabilities: {}, battery: false };
const read = (t: string, answers: Record<string, string> = {}) => compile(t, extractOffline(t), env, answers, boards);
/** The gateway with a canned model reply (synthetic, no network). */
const model = (reply: unknown) => new SarvamGateway({
  apiKey: "test", hooks: { cacheGet: async () => undefined, cacheSet: async () => {}, record: async () => {}, remainingInr: async () => 100 },
  fetch: (async () => Response.json({ choices: [{ message: { content: JSON.stringify(reply) }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })) as unknown as typeof fetch,
});

test("a board can be asked for by name, in the ways people write it", () => {
  for (const [text, id] of [
    ["four buttons on a KB2040", "adafruit-kb2040"], ["a pad with 3 keys using the Waveshare RP2040 Zero", "waveshare-rp2040-zero"], ["3 keys on an rp2040-zero", "waveshare-rp2040-zero"],
    ["two knobs with a SparkFun Pro Micro", "sparkfun-pro-micro-rp2040"], ["use a XIAO and 2 buttons", "seeed-xiao-rp2040"], ["2 buttons on a Raspberry Pi Pico", "raspberry-pi-pico"],
  ] as const) assert.deepEqual(boardWish(text, boards).ids, [id], text);
  for (const text of ["four buttons and a knob", "a tiny pad", "a macro pad for my raspberry jam shop"]) assert.deepEqual(boardWish(text, boards).ids, [], text);
  const c = read("four buttons on a KB2040");
  assert.deepEqual(c.device?.boards, ["adafruit-kb2040"]);
  assert.equal(c.view.requirements.find((r) => r.metric?.name === "named_board")?.statement, "Controller board: Adafruit KB2040");
});

test("a board can be asked for by need", () => {
  const usbC = read("Three buttons and a knob, with USB-C");
  assert.ok(usbC.device!.boards!.length >= 2 && !usbC.device!.boards!.includes("raspberry-pi-pico"));
  assert.ok(usbC.view.requirements.some((r) => r.metric?.name === "usb_c"));
  const cheapest = boards.reduce((a, b) => ((b.usd ?? Infinity) < (a.usd ?? Infinity) ? b : a));
  assert.deepEqual(read("Three buttons on the cheapest board").device?.boards, [cheapest.id]);
  assert.deepEqual(boardWish("the smallest USB-C board and 2 keys", boards).pick?.how, "smallest");
  assert.equal(read("Three buttons, as cheap as possible").device?.boards, undefined);
  assert.deepEqual(boardWish("2 keys, no USB-C please", boards, () => true).ids, []);
});

test("a board that no check covers is named as unsupported, not swapped in silence", () => {
  for (const [text, board] of [["3 buttons on a Pico 2", "Pico 2"], ["3 buttons with an ESP32-S3", "ESP32-S3"], ["3 buttons on an Arduino Nano", "Arduino Nano"], ["3 buttons and a Pico W", "Pico W"]] as const) {
    const c = read(text);
    assert.equal(c.device, null, text);
    assert.match(c.questions.find((q) => q.id === "unsupported")!.question, new RegExp(board), text);
    assert.ok(read(text, { unsupported: "continue" }).device, text);
  }
  assert.deepEqual(boardWish("a pico 2 buttons and a knob", boards).unsupported, []);
});

test("measuring light is told apart from giving light", () => {
  const meter = read("Something that shows how bright my room is");
  assert.equal(meter.device?.lightSensor, true); assert.equal(meter.device?.leds, 0); assert.equal(meter.device?.display, true); assert.equal(meter.device?.deviceClass, "sensor-display");
  assert.equal(read("An ambient light sensor with a screen").device?.leds, 0);
  const lamp = read("3 white LEDs and a knob for brightness");
  assert.equal(lamp.device?.lightSensor, undefined); assert.equal(lamp.device?.leds, 3);
  const both = read("A light sensor and 2 lights");
  assert.equal(both.device?.lightSensor, true); assert.equal(both.device?.leds, 2);
});

test("a buzzer is a feature, a speaker is not", () => {
  const c = read("Two buttons that beep");
  assert.equal(c.device?.buzzer, true);
  assert.deepEqual(c.view.requirements.find((r) => r.metric?.name === "buzzer_count")?.acceptance.slice(1), ["elec.buzzer", "fw.buzzer"]);
  assert.equal(read("Two buttons without a buzzer").device?.buzzer, undefined);
  assert.equal(read("Two buttons and a speaker").device, null);
});

test("a device without the new parts keeps the exact specification it had", () => {
  assert.deepEqual(Object.keys(read("Four buttons and a knob").device!).filter((k) => ["lightSensor", "buzzer", "boards"].includes(k)), []);
});

test("the model's reading is corrected from the quoted words", async () => {
  const text = "An ambient light sensor on a small display, with a KB2040";
  const f = (kind: string, quote: string) => ({ kind, count: 1, optional: false, quote });
  const reply = { title: "Light meter", summary: "Shows room brightness.", features: [f("light", "ambient light sensor"), f("display", "small display")], limits: [], controls: [], look: { style: null, color: null, quote: null }, priorities: { cost: 0, size: 1, simplicity: 0 }, quantity: null, unsupported: [] };
  const { extraction, method } = await extract(text, model(reply), { orgId: "o" });
  assert.equal(method, "sarvam-105b");
  assert.deepEqual(extraction.features.map((x) => x.kind).sort(), ["brightness", "display"]);
  const c = compile(text, extraction, env, {}, boards);
  assert.equal(c.device?.lightSensor, true); assert.equal(c.device?.leds, 0); assert.deepEqual(c.device?.boards, ["adafruit-kb2040"]);
});

test("an edit can change the board and add the new parts", async () => {
  const design = Design.parse(JSON.parse(readFileSync(fileURLToPath(new URL("../../../workers/common/fixtures/desk-controller.design.json", import.meta.url)), "utf8")));
  const now = design.components.find((c) => design.parts[c.partId]!.category === "mcu-module")!.partId;
  const edit = (m: string, gateway: SarvamGateway) => interpretEdit(m, design, catalog, { failed: [], level: "DRAFT" }, gateway, { orgId: "o", projectId: "p" });
  const live = await edit("use the KB2040 and add a buzzer and a light sensor", model({ intent: "change", changes: [`swap_part | ${now} | adafruit-kb2040`, "set_buzzer | | yes", "set_light_sensor | | yes"], answer: "" }));
  assert.deepEqual(live.operations, [{ op: "swap_part", fromPartId: now, toPartId: "adafruit-kb2040" }, { op: "set_buzzer", present: true }, { op: "set_light_sensor", present: true }]);
  const offline = new SarvamGateway({ apiKey: null, hooks: { cacheGet: async () => undefined, cacheSet: async () => {}, record: async () => {}, remainingInr: async () => 0 } });
  assert.deepEqual((await edit("use a KB2040 board", offline)).operations, [{ op: "swap_part", fromPartId: now, toPartId: "adafruit-kb2040" }]);
  assert.deepEqual((await edit("remove the buzzer", offline)).operations, [{ op: "set_buzzer", present: false }]);
});
