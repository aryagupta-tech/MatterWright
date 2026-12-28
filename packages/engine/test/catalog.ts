/** Test-only catalog: plausible shapes, not real part data. Never loaded outside tests. */
import { readFileSync } from "node:fs";
import { criticalPaths, Part, type Design } from "@matterwright/ir";

const fixture = JSON.parse(readFileSync(new URL("../../../workers/common/fixtures/desk-controller.design.json", import.meta.url), "utf8")) as Design;
const ev = [{ id: "t", kind: "datasheet" as const, title: "Test sheet", publisher: "Test", url: "https://example.com/", revision: "1", retrievedAt: "2026-12-26", redistributable: false }];
function make(p: Record<string, unknown>, price: number | null, over: Record<string, unknown> = {}): Part {
  const part = Part.parse({ lifecycle: "active", evidence: ev, provenance: {}, description: "test", ...p, ...over, status: "VERIFIED", pricing: price === null ? [] : [{ supplier: "Test", currency: "USD", unitPrice: price, quantity: 1, url: "https://example.com/p", observedAt: "2026-12-26", basis: "listed" }] });
  part.evidence = ev;
  part.provenance = Object.fromEntries(criticalPaths(part).map((k) => [k, { evidence: "t", locator: "p.1", status: "verified" as const }]));
  return part;
}
export function testCatalog(): Map<string, Part> {
  const f = fixture.parts;
  const pico = make(f["raspberry-pi-pico"]!, 4, { tags: ["micro-usb"] });
  pico.pins = pico.pins.map((p) => (p.gpio === undefined ? p : { ...p, functions: [`I2C${(p.gpio >> 1) % 2}_${p.gpio % 2 ? "SCL" : "SDA"}`] }));
  const pin = (number: string, name: string, type: Part["pins"][number]["type"], gpio?: number, functions: string[] = []) => ({ number, name, type, functions, ...(gpio === undefined ? {} : { gpio }) });
  const xiao = make({ id: "seeed-xiao-rp2040", category: "mcu-module", manufacturer: "Seeed", mpn: "102010428", name: "XIAO RP2040", tags: ["usb-c"], electrical: { ioVoltage: 3.3, outputs3v3MaxMa: 300 }, kicad: { symbol: "x:x", footprint: "x:x" }, firmware: { board: "seeed_xiao_rp2040" },
    pins: [pin("1", "D0", "io", 26), pin("2", "D1", "io", 27), pin("3", "D2", "io", 28), pin("4", "D3", "io", 29), pin("5", "D4", "io", 6, ["I2C1_SDA"]), pin("6", "D5", "io", 7, ["I2C1_SCL"]), pin("7", "D6", "io", 0), pin("8", "D7", "io", 1), pin("9", "D8", "io", 2), pin("10", "D9", "io", 4), pin("11", "D10", "io", 3), pin("12", "3V3", "power_out"), pin("13", "GND", "ground"), pin("14", "5V", "power_out")],
    mechanical: { body: { x: 0, y: 0, w: 17.8, h: 21, z: 3.5 }, courtyard: { x: 0, y: 0, w: 18.8, h: 22 }, edgeConnector: { dir: "up", x: 0, y: -10.5, w: 9, h: 3.2, zCenter: 1.6 } } }, 5.4);
  const list: Part[] = [
    pico, xiao,
    make(f["cherry-mx-red"]!, 0.9),
    make(f["cherry-mx-red"]!, 0.3, { id: "omron-b3f-4055", name: "12 mm push button", mechanical: { body: { x: 0, y: 0, w: 12, h: 12, z: 7.3 }, courtyard: { x: 0, y: 0, w: 14, h: 14 }, panelOpening: { shape: "circle", x: 0, y: 0, w: 7, h: 7, purpose: "keycap" } } }),
    make(f["alps-ec11e"]!, 1.8), make(f["oled-096-i2c"]!, 6),
    make(f["oled-096-i2c"]!, 17.5, { id: "oled-13", name: "1.3 inch OLED", mechanical: { body: { x: 3.81, y: 14, w: 35, h: 33, z: 12 }, courtyard: { x: 3.81, y: 14, w: 36, h: 34 }, panelOpening: { shape: "rect", x: 3.81, y: 14, w: 30, h: 16, purpose: "screen" } } }),
    make(f["res-4k7-axial"]!, 0.1, { tags: ["i2c-pullup"] }), make(f["res-4k7-axial"]!, 0.1, { id: "res-330r", name: "330 ohm resistor", value: "330", tags: ["led-series"], electrical: { resistanceOhm: 330 } }),
    make({ id: "cap-100n", category: "capacitor", manufacturer: "T", mpn: "C", name: "100 nF", value: "100n", tags: ["decoupling"], pins: [pin("1", "1", "passive"), pin("2", "2", "passive")], electrical: { capacitanceF: 1e-7 }, kicad: { symbol: "Device:C", footprint: "x:x" }, mechanical: { body: { x: 0, y: 0, w: 2, h: 1.25, z: 1 }, courtyard: { x: 0, y: 0, w: 3.4, h: 2 } } }, 0.05),
    make({ id: "sensirion-sht40", category: "sensor", manufacturer: "Sensirion", mpn: "SHT40", name: "SHT40", firmware: { driver: "sht4x" }, pins: [pin("1", "SDA", "io"), pin("2", "SCL", "input"), pin("3", "VDD", "power_in"), pin("4", "VSS", "ground")], electrical: { supplyMinV: 1.08, supplyMaxV: 3.6, currentMaxMa: 1, i2cAddresses: [68] }, kicad: { symbol: "x:x", footprint: "x:x" }, mechanical: { body: { x: 0, y: 0, w: 1.5, h: 1.5, z: 0.5 }, courtyard: { x: 0, y: 0, w: 3, h: 3 }, panelOpening: { shape: "circle", x: 0, y: 0, w: 4, h: 4, purpose: "vent" } } }, 2.5),
    make({ id: "led-white-3mm", category: "led", manufacturer: "T", mpn: "L", name: "White LED", pins: [pin("1", "K", "passive"), pin("2", "A", "passive")], electrical: { forwardVoltageV: 2.9, currentMaxMa: 20 }, kicad: { symbol: "x:x", footprint: "x:x" }, mechanical: { body: { x: 1.27, y: 0, w: 3, h: 3, z: 5 }, courtyard: { x: 1.27, y: 0, w: 5, h: 4 }, panelOpening: { shape: "circle", x: 1.27, y: 0, w: 3.2, h: 3.2, purpose: "light" } } }, 0.2),
    make({ id: "ws2812b", category: "led", manufacturer: "T", mpn: "W", name: "WS2812B", pins: [pin("1", "VDD", "power_in")], electrical: { supplyMinV: 3.7, supplyMaxV: 5.3, vihMinRatio: 0.7 }, kicad: { symbol: "x:x", footprint: "x:x" }, mechanical: { body: { x: 0, y: 0, w: 5, h: 5, z: 1.6 }, courtyard: { x: 0, y: 0, w: 6, h: 6 } } }, 0.1),
    make({ id: "keycap-1u", category: "keycap", onBoard: false, manufacturer: "T", mpn: "K", name: "Keycap", tags: ["mx-1u"] }, 0.4), make({ id: "knob-16", category: "knob", onBoard: false, manufacturer: "T", mpn: "N", name: "Knob", tags: ["encoder-knob"] }, 1),
    make({ id: "screw-m25", category: "fastener", onBoard: false, manufacturer: "T", mpn: "S", name: "Screw", tags: ["enclosure-screw"], firmware: { params: { threadDiameterMm: 2.5, pilotDiameterMm: 2.05, headDiameterMm: 4.5, headHeightMm: 1.6, lengthMm: 8 } } }, 0.08),
  ];
  return new Map(list.map((p) => [p.id, p]));
}
