/**
 * Development fixture so engines can be built before the catalog and synthesis
 * exist. Provisional parts are marked REVIEW_REQUIRED on purpose: this design
 * must never pass a release gate.
 */
import { writeFileSync } from "node:fs";
import { Design, IR_VERSION, type Part } from "../packages/ir/src/index.ts";

const ev = [{ id: "fixture", kind: "library" as const, title: "Provisional development fixture", publisher: "MatterWright", url: "https://github.com/aryagupta-tech/MatterWright", revision: "unstated", retrievedAt: "2026-12-26", redistributable: true }];
const prov = { pins: { evidence: "fixture", locator: "n/a", status: "review_required" as const } };
const base = { status: "REVIEW_REQUIRED" as const, lifecycle: "unknown" as const, onBoard: true, tags: [], electrical: {}, assembly: "tht" as const, pricing: [], alternatives: [], evidence: ev, provenance: prov, notes: [], description: "fixture" };
const pin = (number: string, name: string, type: Part["pins"][number]["type"], gpio?: number) => ({ number, name, type, functions: [], ...(gpio === undefined ? {} : { gpio }) });

const picoGpio: Record<number, number> = { 1: 0, 2: 1, 4: 2, 5: 3, 6: 4, 7: 5, 9: 6, 10: 7, 11: 8, 12: 9, 14: 10, 15: 11, 16: 12, 17: 13, 19: 14, 20: 15, 21: 16, 22: 17, 24: 18, 25: 19, 26: 20, 27: 21, 29: 22, 31: 26, 32: 27, 34: 28 };
const picoPins = Array.from({ length: 40 }, (_, i) => {
  const n = i + 1;
  if (picoGpio[n] !== undefined) return pin(String(n), `GPIO${picoGpio[n]}`, "io", picoGpio[n]);
  if ([3, 8, 13, 18, 23, 28, 38].includes(n)) return pin(String(n), "GND", "ground");
  if (n === 33) return pin("33", "AGND", "ground");
  return pin(String(n), { 30: "RUN", 35: "ADC_VREF", 36: "3V3", 37: "3V3_EN", 39: "VSYS", 40: "VBUS" }[n]!, n === 36 || n === 40 ? "power_out" : n === 39 ? "power_in" : "passive");
});

const parts: Part[] = [
  { ...base, id: "raspberry-pi-pico", category: "mcu-module", manufacturer: "Raspberry Pi", mpn: "SC0915", name: "Raspberry Pi Pico", pins: picoPins, electrical: { ioVoltage: 3.3, outputs3v3MaxMa: 300 },
    kicad: { symbol: "MCU_Module:RaspberryPi_Pico", footprint: "Module:RaspberryPi_Pico_Common_THT", custom: false },
    mechanical: { body: { x: 8.89, y: 24.13, w: 21, h: 51, z: 3.7 }, courtyard: { x: 8.89, y: 24.13, w: 22, h: 53 }, edgeConnector: { dir: "up", x: 8.89, y: -1.37, w: 8, h: 5.6, zCenter: 2.3 } }, firmware: { board: "pico", params: {} } },
  { ...base, id: "cherry-mx-red", category: "switch", manufacturer: "Cherry", mpn: "MX1A-L1NN", name: "Cherry MX switch", pins: [pin("1", "1", "passive"), pin("2", "2", "passive")],
    kicad: { symbol: "Switch:SW_Push", footprint: "Button_Switch_Keyboard:SW_Cherry_MX_1.00u_PCB", custom: false },
    mechanical: { body: { x: -2.54, y: 5.08, w: 15.6, h: 15.6, z: 11.6 }, courtyard: { x: -2.54, y: 5.08, w: 19.05, h: 19.05 }, panelOpening: { shape: "rect", x: -2.54, y: 5.08, w: 14, h: 14, purpose: "keycap" }, panelZ: 5 } },
  { ...base, id: "alps-ec11e", category: "encoder", manufacturer: "Alps Alpine", mpn: "EC11E15244G1", name: "Rotary encoder with switch", pins: ["A", "B", "C", "S1", "S2"].map((n) => pin(n, n, "passive")),
    kicad: { symbol: "Device:RotaryEncoder_Switch", footprint: "Rotary_Encoder:RotaryEncoder_Alps_EC11E-Switch_Vertical_H20mm", custom: false },
    mechanical: { body: { x: 7.5, y: 2.5, w: 12, h: 13.2, z: 6.5 }, courtyard: { x: 7.5, y: 2.5, w: 18, h: 17 }, panelOpening: { shape: "circle", x: 7.5, y: 2.5, w: 7.4, h: 7.4, purpose: "shaft" }, accessoryDiameter: 16 } },
  { ...base, id: "oled-096-i2c", category: "display", manufacturer: "Provisional", mpn: "SSD1306-128X64", name: "0.96 inch OLED module", pins: [pin("1", "GND", "ground"), pin("2", "VCC", "power_in"), pin("3", "SCL", "input"), pin("4", "SDA", "io")], electrical: { supplyMinV: 3, supplyMaxV: 5, currentMaxMa: 30, i2cAddresses: [60], hasI2cPullups: false },
    kicad: { symbol: "Connector_Generic:Conn_01x04", footprint: "Connector_PinSocket_2.54mm:PinSocket_1x04_P2.54mm_Vertical", custom: false },
    mechanical: { body: { x: 3.81, y: 12.4, w: 27.3, h: 27.8, z: 12 }, courtyard: { x: 3.81, y: 12.4, w: 28, h: 29 }, panelOpening: { shape: "rect", x: 3.81, y: 13, w: 23, h: 12, purpose: "screen" } }, firmware: { driver: "ssd1306", params: { width: 128, height: 64 } } },
  { ...base, id: "res-4k7-axial", category: "resistor", manufacturer: "Provisional", mpn: "CFR-25JB-52-4K7", name: "4.7k resistor", value: "4.7k", pins: [pin("1", "1", "passive"), pin("2", "2", "passive")], electrical: { resistanceOhm: 4700, toleranceRatio: 0.05 },
    kicad: { symbol: "Device:R", footprint: "Resistor_THT:R_Axial_DIN0207_L6.3mm_D2.5mm_P10.16mm_Horizontal", custom: false },
    mechanical: { body: { x: 5.08, y: 0, w: 6.3, h: 2.5, z: 2.5 }, courtyard: { x: 5.08, y: 0, w: 12.4, h: 3 } } },
];

const sw = [["SW1", 2, 20, 48, "Mute"], ["SW2", 3, 40, 48, "Play"], ["SW3", 4, 60, 48, "Back"], ["SW4", 5, 80, 48, "Next"]] as const;
const pads = (ref: string, p: string) => ({ ref, pin: p });
const design: Design = {
  irVersion: IR_VERSION,
  product: { name: "Desk controller", summary: "Four keys, a knob and an OLED over USB", deviceClass: "desk-controller" },
  intent: { text: "fixture", language: "en-IN", english: "fixture", channel: "text" },
  requirements: [{ id: "R1", kind: "function", statement: "Four customizable buttons", priority: "must", source: { type: "user", quote: "four customizable buttons" }, metric: { name: "button_count", op: "==", value: 4, unit: "count" }, acceptance: ["req.function", "fw.buttons"] }],
  architecture: {
    candidateId: "fixture",
    blocks: [
      { id: "controller", kind: "controller", module: "mw/rp2040-module@1", label: "Controller", refs: ["U1"], satisfies: [] },
      { id: "buttons", kind: "button", module: "mw/button-direct@1", label: "Buttons", refs: sw.map((s) => s[0]), satisfies: ["R1"] },
      { id: "encoder", kind: "encoder", module: "mw/encoder-ec11@1", label: "Knob", refs: ["ENC1"], satisfies: [] },
      { id: "display", kind: "display", module: "mw/oled-i2c@1", label: "Display", refs: ["DS1", "R1", "R2"], satisfies: [] },
    ],
    powerDomains: [{ id: "3v3", net: "+3V3", nominalV: 3.3, minV: 3.2, maxV: 3.4, sourceRef: "U1", budgetMa: 300 }],
    interfaces: [{ id: "i2c0", type: "i2c", nets: ["I2C_SDA", "I2C_SCL"], controllerRef: "U1", params: { hz: 400000 } }],
  },
  parts: Object.fromEntries(parts.map((p) => [p.id, p])),
  components: [
    { ref: "U1", partId: "raspberry-pi-pico", block: "controller", value: "Pico" },
    ...sw.map((s) => ({ ref: s[0], partId: "cherry-mx-red", block: "buttons", value: "MX", label: s[4] })),
    { ref: "ENC1", partId: "alps-ec11e", block: "encoder", value: "EC11", label: "Volume" },
    { ref: "DS1", partId: "oled-096-i2c", block: "display", value: "SSD1306" },
    { ref: "R1", partId: "res-4k7-axial", block: "display", value: "4.7k" },
    { ref: "R2", partId: "res-4k7-axial", block: "display", value: "4.7k" },
  ],
  nets: [
    { name: "GND", class: "ground", pins: [...["3", "8", "13", "18", "23", "28", "33", "38"].map((p) => pads("U1", p)), ...sw.map((s) => pads(s[0], "2")), pads("ENC1", "C"), pads("ENC1", "S2"), pads("DS1", "1")] },
    { name: "+3V3", class: "power", pins: [pads("U1", "36"), pads("DS1", "2"), pads("R1", "1"), pads("R2", "1")] },
    { name: "I2C_SDA", class: "i2c", pins: [pads("U1", "21"), pads("DS1", "4"), pads("R1", "2")] },
    { name: "I2C_SCL", class: "i2c", pins: [pads("U1", "22"), pads("DS1", "3"), pads("R2", "2")] },
    ...sw.map((s, i) => ({ name: s[0], class: "signal" as const, pins: [pads("U1", ["4", "5", "6", "7"][i]!), pads(s[0], "1")] })),
    { name: "ENC1_A", class: "signal", pins: [pads("U1", "9"), pads("ENC1", "A")] },
    { name: "ENC1_B", class: "signal", pins: [pads("U1", "10"), pads("ENC1", "B")] },
    { name: "ENC1_SW", class: "signal", pins: [pads("U1", "11"), pads("ENC1", "S1")] },
  ],
  board: {
    widthMm: 96, heightMm: 84, thicknessMm: 1.6, cornerRadiusMm: 3, layers: 2, layoutStyle: "wide",
    ruleProfile: { id: "generic-2l-1oz", name: "Generic 2-layer", source: "Conservative development values, not a named manufacturer", minTrackMm: 0.15, minClearanceMm: 0.15, minViaDiameterMm: 0.6, minViaDrillMm: 0.3, minHoleMm: 0.3, minAnnularMm: 0.13, minEdgeClearanceMm: 0.3, minHoleToHoleMm: 0.5, layers: [2], design: { trackMm: 0.25, powerTrackMm: 0.5, clearanceMm: 0.2, viaDiameterMm: 0.8, viaDrillMm: 0.4 } },
    mountingHoles: [[4, 4], [92, 4], [4, 80], [92, 80]].map(([x, y]) => ({ x: x!, y: y!, drillMm: 2.7, keepoutMm: 6 })),
    // Pico lies along the rear edge with USB at the left edge.
    placements: [
      { ref: "U1", x: 2.4, y: 20.9, rotation: 90, side: "top" },
      ...sw.map((s) => ({ ref: s[0], x: s[2] - 4 + 2.54, y: s[3] + 20 - 5.08, rotation: 0, side: "top" as const })),
      { ref: "ENC1", x: 74, y: 38, rotation: 0, side: "top" },
      { ref: "DS1", x: 20, y: 26, rotation: 0, side: "top" },
      { ref: "R1", x: 44, y: 34, rotation: 0, side: "top" },
      { ref: "R2", x: 44, y: 40, rotation: 0, side: "top" },
    ],
  },
  mechanical: {
    style: "soft", wallMm: 2.4, boardClearanceMm: 0.6, cornerRadiusMm: 6, tiltDeg: 0, openingClearanceMm: 0.4, underBoardMm: 5,
    color: { body: "#e8e4da", base: "#2b2b2e", accent: "#e2572b" }, finish: "matte",
    process: { id: "fdm-petg", minWallMm: 1.2, minFeatureMm: 0.8, maxOverhangDeg: 50, maxPartMm: [220, 220, 220], source: "Conservative development values" },
    fastener: { partId: "screw-m2x5", screwDiameterMm: 2.5, pilotDiameterMm: 2.1, headDiameterMm: 5, headHeightMm: 2, lengthMm: 8 },
  },
  firmware: {
    platform: "rp2040", sdkBoard: "pico", usb: { hid: true, productName: "Desk controller" },
    pins: [...sw.map((s) => ({ role: s[0], gpio: s[1], net: s[0] })), { role: "ENC1_A", gpio: 6, net: "ENC1_A" }, { role: "ENC1_B", gpio: 7, net: "ENC1_B" }, { role: "ENC1_SW", gpio: 8, net: "ENC1_SW" }, { role: "I2C_SDA", gpio: 16, net: "I2C_SDA" }, { role: "I2C_SCL", gpio: 17, net: "I2C_SCL" }],
    bindings: [
      { ref: "SW1", event: "press", action: { type: "media", usage: "mute" } },
      { ref: "SW2", event: "press", action: { type: "media", usage: "play_pause" } },
      { ref: "SW3", event: "press", action: { type: "key", mods: ["ctrl"], key: "Z" } },
      { ref: "SW4", event: "press", action: { type: "media", usage: "next" } },
      { ref: "ENC1", event: "cw", action: { type: "media", usage: "volume_up" } },
      { ref: "ENC1", event: "ccw", action: { type: "media", usage: "volume_down" } },
      { ref: "ENC1", event: "press", action: { type: "next_page" } },
    ],
    i2c: { instance: 0, hz: 400000 },
    display: { ref: "DS1", driver: "ssd1306", width: 128, height: 64, address: 0x3c, title: "Desk controller".slice(0, 16) },
    sensors: [], leds: [], debounceMs: 8,
  },
  manufacturing: { quantity: 1, costModel: { id: "fixture", basis: "estimate", lines: [], unitUsd: 0 } },
  accessories: [],
};
writeFileSync(new URL("../workers/common/fixtures/desk-controller.design.json", import.meta.url), JSON.stringify(Design.parse(design), null, 1));
console.log("fixture written");
