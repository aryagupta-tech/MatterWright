import { strict as assert } from "node:assert";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { measures, type Part } from "@matterwright/ir";
import { contradictions, evidenceBlockers, getPart, loadCatalog, partsByCategory, readCatalogDir, releaseBlockers, transition } from "../src/index.ts";
import { parseSexp, readFootprint, type KicadExtract } from "../src/extract-kicad.ts";

const path = (rel: string) => fileURLToPath(new URL(rel, import.meta.url));
const parts = [...loadCatalog().values()];
const onBoard = parts.filter((p) => p.onBoard);
const kicad: KicadExtract = JSON.parse(readFileSync(path("../kicad-pads.json"), "utf8"));
const edit = (id: string, change: (p: Part) => void): Part => { const p = getPart(id); change(p); return p; };

test("the catalog covers every role the synthesis engine needs with a verified part", () => {
  const has = (cat: Part["category"], tag?: string) => assert.ok(partsByCategory(cat).some((p) => p.status === "VERIFIED" && (!tag || p.tags.includes(tag))), `${cat} ${tag ?? ""}`);
  has("mcu-module", "usb-c"); has("mcu-module", "micro-usb"); has("switch"); has("encoder"); has("display"); has("sensor"); has("led"); has("buzzer");
  for (const q of ["temperature", "humidity", "light"] as const) assert.ok(partsByCategory("sensor").some((p) => p.status === "VERIFIED" && measures(p, q)), q);
  has("resistor", "i2c-pullup"); has("resistor", "led-series"); has("capacitor", "decoupling"); has("keycap", "mx-1u"); has("knob", "encoder-knob"); has("fastener", "enclosure-screw");
});

test("every verified part has no release blockers and every other part has at least one", () => {
  for (const p of parts) {
    if (p.status === "VERIFIED") assert.deepEqual(releaseBlockers(p), [], p.id);
    else assert.ok(releaseBlockers(p).length > 0, p.id);
  }
  assert.ok(parts.some((p) => p.status === "REVIEW_REQUIRED"));
});

test("a part held for review says why", () => {
  for (const p of parts.filter((x) => x.status === "REVIEW_REQUIRED")) {
    assert.ok(Object.values(p.provenance).some((f) => f.status === "review_required" && f.note), p.id);
    assert.ok(p.notes.some((n) => n.includes("REVIEW_REQUIRED")), p.id);
  }
});

test("pins match the footprint pads and the symbol pins", () => {
  for (const p of onBoard) {
    const fp = kicad.footprints[p.kicad!.footprint], sym = kicad.symbols[p.kicad!.symbol];
    assert.ok(fp && sym, `${p.id} is missing from kicad-pads.json`);
    const pins = p.pins.map((x) => x.number).sort();
    assert.deepEqual([...new Set(fp.pads.map((x) => x.number).filter((n) => n !== ""))].sort(), pins, `${p.id} footprint`);
    assert.deepEqual([...sym].sort(), pins, `${p.id} symbol`);
  }
});

test("custom library items are marked custom and match the committed pad data", () => {
  for (const p of onBoard) {
    const [lib, name] = p.kicad!.footprint.split(":");
    assert.equal(p.kicad!.custom, lib === "matterwright", p.id);
    if (lib !== "matterwright") continue;
    const text = readFileSync(path(`../../../workers/eda/lib/matterwright.pretty/${name}.kicad_mod`), "utf8");
    assert.deepEqual(readFootprint(text), kicad.footprints[p.kicad!.footprint], `${p.id}: run extract-kicad.ts --write again`);
  }
});

test("pads lie inside the courtyard", () => {
  for (const p of onBoard) {
    const c = p.mechanical!.courtyard;
    for (const pad of kicad.footprints[p.kicad!.footprint]!.pads) {
      assert.ok(Math.abs(pad.x - c.x) <= c.w / 2 + 0.01 && Math.abs(pad.y - c.y) <= c.h / 2 + 0.01, `${p.id} pad ${pad.number}`);
    }
  }
});

test("controller modules follow the pin and orientation conventions", () => {
  for (const p of partsByCategory("mcu-module")) {
    assert.equal(p.pins.filter((x) => x.name === "3V3" && x.type === "power_out").length, 1, p.id);
    assert.deepEqual(p.pins.map((x) => Number(x.number)), p.pins.map((_, i) => i + 1), p.id);
    const pads = kicad.footprints[p.kicad!.footprint]!.pads, half = p.pins.length / 2, at = (n: number) => pads.find((x) => x.number === String(n))!;
    assert.ok(at(1).x < at(p.pins.length).x && at(1).y < at(half).y && at(half + 1).y > at(p.pins.length).y, p.id);
    const e = p.mechanical!.edgeConnector!, b = p.mechanical!.body;
    assert.equal(e.dir, "up");
    assert.ok(e.y <= b.y - b.h / 2, `${p.id} USB mouth is at or beyond the module edge`);
    for (const pin of p.pins.filter((x) => x.gpio !== undefined)) {
      const n = pin.gpio!, bus = (n >> 1) % 2;
      assert.ok(pin.functions.includes(`I2C${bus}_${n % 2 ? "SCL" : "SDA"}`) && pin.functions.includes(`PWM${(n >> 1) % 8}${n % 2 ? "B" : "A"}`), `${p.id} GPIO${n}`);
    }
  }
});

test("a controller board is described the same way in the catalog and in the firmware worker", () => {
  const boards: Record<string, { headerGpio: number[]; flashBytes: number }> = JSON.parse(readFileSync(path("../../../workers/firmware/mw_fw/boards.json"), "utf8"));
  const sorted = (n: number[]) => [...n].sort((a, b) => a - b);
  for (const p of partsByCategory("mcu-module")) {
    const board = boards[p.firmware!.board!];
    assert.ok(board, `${p.id}: ${p.firmware!.board} is missing from boards.json`);
    assert.deepEqual(sorted(p.pins.filter((x) => x.gpio !== undefined && x.type === "io").map((x) => x.gpio!)), sorted(board.headerGpio), p.id);
  }
});

test("header rows and the module board agree with the footprint and the USB height", () => {
  for (const p of partsByCategory("mcu-module").filter((x) => x.mechanical!.headerRows)) {
    const { headerRows: rows, carrier, body, edgeConnector: usb } = p.mechanical!, pads = kicad.footprints[p.kicad!.footprint]!.pads;
    assert.equal(rows!.perRow * 2, p.pins.length, p.id);
    for (const pad of pads) {
      const n = Number(pad.number), left = n <= rows!.perRow, k = left ? n - 1 : 2 * rows!.perRow - n;
      assert.ok(Math.abs(pad.x - (left ? -rows!.x : rows!.x)) < 0.01 && Math.abs(pad.y - (rows!.y + k * rows!.pitch)) < 0.01, `${p.id} pad ${pad.number}`);
    }
    const top = carrier!.z + carrier!.thickness;
    assert.ok(usb!.zCenter - usb!.h / 2 > top - 0.15 && usb!.zCenter + usb!.h / 2 <= body.z + 0.15, `${p.id} USB shell sits on the module board`);
  }
});

test("control parts use the pin names the engine looks up", () => {
  const names = (p: Part) => new Set(p.pins.map((x) => x.name));
  const need = (cat: Part["category"], list: string[], when = (_: Part) => true) => { for (const p of partsByCategory(cat).filter(when)) for (const n of list) assert.ok(names(p).has(n), `${p.id} ${n}`); };
  need("encoder", ["A", "B", "C", "S1", "S2", "MP"]); need("display", ["GND", "VCC", "SCL", "SDA"]); need("sensor", ["SDA", "SCL"]);
  need("led", ["A", "K"], (p) => p.electrical.forwardVoltageV !== undefined);
  // The engine knows a bus part's supply and ground pins under any of these names.
  for (const p of partsByCategory("sensor")) for (const any of [["VDD", "VCC", "VIN"], ["VSS", "GND"]]) assert.equal(any.filter((n) => names(p).has(n)).length, 1, `${p.id} ${any.join("/")}`);
  for (const c of ["switch", "buzzer"] as const) for (const p of partsByCategory(c)) assert.equal(names(p).size, 2, p.id);
  for (const p of [...partsByCategory("display"), ...partsByCategory("sensor")]) assert.ok(!names(p).has("3V3"), `${p.id} would tie its regulator output to the rail`);
});

test("a buzzer states the voltage it stands, the tone it is loudest at and an opening for the sound", () => {
  for (const p of partsByCategory("buzzer")) {
    assert.ok(p.electrical.supplyMaxV! > 3.3, p.id);
    assert.ok(Number(p.firmware!.params.toneHz) > 0 && p.provenance["firmware.params.toneHz"], p.id);
    assert.equal(p.mechanical!.panelOpening!.purpose, "vent", p.id);
  }
});

test("the smart LED cannot be driven from 3.3 V logic", () => {
  const p = parts.find((x) => x.id.startsWith("ws2812"))!;
  assert.equal(p.electrical.forwardVoltageV, undefined);
  assert.ok((p.electrical.vihMinV ?? p.electrical.vihMinRatio! * 5) > 3.3);
});

test("the enclosure screw carries the numbers the enclosure needs, each with a source", () => {
  for (const p of parts.filter((x) => x.tags.includes("enclosure-screw"))) for (const k of ["threadDiameterMm", "pilotDiameterMm", "headDiameterMm", "headHeightMm", "lengthMm"]) {
    assert.equal(typeof p.firmware!.params[k], "number", k);
    assert.ok(p.provenance[`firmware.params.${k}`], k);
  }
});

test("prices are dated observations from a page and sources are dated", () => {
  for (const p of parts) {
    for (const x of p.pricing) { assert.equal(x.basis, "listed", p.id); assert.match(x.observedAt, /^\d{4}-\d{2}-\d{2}/); assert.ok(x.unitPrice > 0); }
    for (const e of p.evidence) assert.match(e.retrievedAt, /^\d{4}-\d{2}-\d{2}/);
    for (const [k, f] of Object.entries(p.provenance)) assert.ok(p.evidence.some((e) => e.id === f.evidence), `${p.id} ${k}`);
    for (const a of p.alternatives) assert.ok(loadCatalog().has(a), `${p.id} names unknown alternative ${a}`);
  }
});

test("missing or doubtful evidence blocks release", () => {
  assert.match(releaseBlockers(edit("res-4k7", (p) => { delete p.provenance["electrical.resistanceOhm"]; })).join(), /electrical.resistanceOhm has no verified source/);
  assert.match(releaseBlockers(edit("res-4k7", (p) => { p.provenance.pins!.status = "review_required"; })).join(), /pins has no verified source/);
  assert.match(releaseBlockers(edit("res-4k7", (p) => { p.provenance.pins!.evidence = "nowhere"; })).join(), /unknown evidence nowhere/);
  assert.match(releaseBlockers(edit("res-4k7", (p) => { p.status = "DRAFT"; })).join(), /Status is DRAFT/);
  assert.match(releaseBlockers(edit("res-4k7", (p) => { p.pins = []; })).join(), /no pins/);
});

test("contradictory specs block release", () => {
  const bad = (id: string, change: (p: Part) => void, want: RegExp) => assert.match(contradictions(edit(id, change)).join(), want);
  bad("sensirion-sht40", (p) => { p.electrical.supplyMinV = 5; }, /Supply minimum exceeds maximum/);
  bad("sensirion-sht40", (p) => { p.electrical.currentTypMa = 9; }, /Typical current/);
  bad("sensirion-sht40", (p) => { p.electrical.i2cAddresses = [0x88]; }, /0x88/);
  bad("sensirion-sht40", (p) => { p.electrical.vihMinRatio = 1.4; }, /ratio/);
  bad("sensirion-sht40", (p) => { p.pins[1]!.number = "1"; }, /Pin number 1/);
  bad("raspberry-pi-pico", (p) => { p.pins[1]!.gpio = 0; }, /GPIO 0/);
  bad("res-4k7", (p) => { p.electrical.resistanceOhm = 0; }, /resistanceOhm/);
  bad("res-4k7", (p) => { p.mechanical!.body.w = 30; }, /Courtyard/);
  for (const p of parts) assert.deepEqual(contradictions(p), [], p.id);
});

test("status moves one step at a time and needs a named reviewer and clean evidence", () => {
  const draft = edit("res-4k7", (p) => { p.status = "DRAFT"; });
  const review = transition(draft, "REVIEW_REQUIRED", "A. Reviewer");
  assert.equal(transition(review, "VERIFIED", "A. Reviewer").status, "VERIFIED");
  assert.equal(draft.status, "DRAFT");
  assert.throws(() => transition(draft, "VERIFIED", "A. Reviewer"), /cannot move/);
  assert.throws(() => transition(getPart("res-4k7"), "DRAFT", "A. Reviewer"), /cannot move/);
  assert.throws(() => transition(draft, "REVIEW_REQUIRED", " "), /named reviewer/);
  for (const p of parts.filter((x) => x.status === "REVIEW_REQUIRED")) assert.throws(() => transition(p, "VERIFIED", "A. Reviewer"), /cannot be verified/, p.id);
  assert.deepEqual(evidenceBlockers(review), []);
});

test("callers cannot change the shared catalog", () => {
  getPart("res-4k7").name = "changed";
  assert.notEqual(getPart("res-4k7").name, "changed");
  assert.throws(() => getPart("no-such-part"), /Unknown catalog part/);
});

test("invalid, misnamed and malformed files are refused", () => {
  const dir = mkdtempSync(join(tmpdir(), "mw-catalog-"));
  try {
    writeFileSync(join(dir, "other.json"), JSON.stringify(getPart("res-4k7")));
    assert.throws(() => readCatalogDir(dir), /does not match part id/);
    writeFileSync(join(dir, "other.json"), "{}");
    assert.throws(() => readCatalogDir(dir), /other.json/);
  } finally { rmSync(dir, { recursive: true }); }
  assert.throws(() => parseSexp("(a (b)"), /unbalanced/);
});
