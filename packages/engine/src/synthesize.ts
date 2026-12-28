import { planCase, panelBoard, panelProblem, Design, IR_VERSION, type Action, type Block, type Component, type Mechanical, type Net, type Part } from "@matterwright/ir";
import { costModel } from "./cost.ts";
import { KEYS, extractKeyboard, layoutKeyboard } from "./keyboard.ts";
import { layout, type LayoutItem } from "./layout.ts";
import { allocatePins } from "./pins.ts";
import { DEFAULT_COLOR, GENERIC_2L, PROCESSES } from "./profiles.ts";
import type { Choices, DeviceSpec } from "./spec.ts";

export type Catalog = ReadonlyMap<string, Part>;

/** Every input that determines a Design. See `extract` for the inverse. */
export interface DesignInputs {
  spec: Omit<DeviceSpec, "requirements" | "weights" | "limits" | "look" | "boards">;
  requirements: Design["requirements"];
  intent: Design["intent"];
  choices: Choices;
  candidateId: string;
  panel?: Design["board"]["panel"];
  mechanical: Omit<Mechanical, "process" | "fastener" | "keyPlate"> & { processId: Mechanical["process"]["id"] };
  encoderBindings: { label: string; cw: Action; ccw: Action; press: Action }[];
  ledModes: ("on" | "breathe" | "keypress" | "toggle")[];
  displayTitle: string;
}

export class Infeasible extends Error {
  problems: string[];
  constructor(problems: string[]) { super(problems.join("; ")); this.problems = problems; }
}

export const DEFAULT_MECHANICAL: DesignInputs["mechanical"] = {
  style: "soft", wallMm: 2.4, boardClearanceMm: 0.8, cornerRadiusMm: 6, tiltDeg: 0, openingClearanceMm: 0.4, underBoardMm: 5, color: DEFAULT_COLOR, finish: "matte", processId: "fdm-petg",
};
export const DEFAULT_ENCODER: DesignInputs["encoderBindings"][number] = { label: "Volume", cw: { type: "media", usage: "volume_up" }, ccw: { type: "media", usage: "volume_down" }, press: { type: "media", usage: "mute" } };

const pinNamed = (part: Part, test: (name: string) => boolean): string => {
  const p = part.pins.find((x) => test(x.name.toUpperCase()));
  if (!p) throw new Infeasible([`${part.name} has no pin that matches the module's connection rule`]);
  return p.number;
};
const has = (...names: string[]) => (n: string) => names.includes(n);

/** Pure function: the same inputs and catalog snapshot always give the same Design. */
/** The device's own screen fits 16 letters. A longer name ends at a whole word. */
export function shortTitle(name: string): string {
  if (name.length <= 16) return name;
  const cut = name.slice(0, 17).lastIndexOf(" ");
  return name.slice(0, cut > 3 ? cut : 16).trim();
}

export function synthesize(inp: DesignInputs, catalog: Catalog): Design {
  const problems: string[] = [];
  const get = (id: string | null, what: string): Part => {
    const p = id ? catalog.get(id) : undefined;
    if (!p) throw new Infeasible([`No catalog part is available for the ${what}`]);
    return p;
  };
  const { spec, choices } = inp;
  const mcu = get(choices.mcu, "controller");
  const components: Component[] = [];
  const blocks: Block[] = [];
  const nets = new Map<string, Net>();
  const join = (name: string, cls: Net["class"], ref: string, pin: string) => {
    const net = nets.get(name) ?? { name, class: cls, pins: [] };
    net.pins.push({ ref, pin });
    nets.set(name, net);
  };
  const satisfied = (...metrics: string[]) => inp.requirements.filter((r) => r.metric && metrics.includes(r.metric.name)).map((r) => r.id);
  const byTag = (category: Part["category"], tag: string): Part => {
    const p = [...catalog.values()].filter((x) => x.category === category && x.tags.includes(tag) && x.status !== "DEPRECATED").sort((a, b) => (a.id < b.id ? -1 : 1))[0];
    if (!p) throw new Infeasible([`The catalog has no ${tag} ${category}`]);
    return p;
  };

  components.push({ ref: "U1", partId: mcu.id, block: "controller", value: mcu.mpn });
  blocks.push({ id: "controller", kind: "controller", module: "mw/rp2040-module@1", label: "Controller and USB", refs: ["U1"], satisfies: satisfied("usb_hid", "supply_voltage_v") });
  const gndPins = mcu.pins.filter((p) => p.type === "ground");
  for (const p of gndPins) join("GND", "ground", "U1", p.number);
  const rail = mcu.pins.find((p) => p.type === "power_out" && /^(3V3|\+?3\.3V|3V3_OUT|3V3\(OUT\))$/i.test(p.name));
  if (!rail) throw new Infeasible([`${mcu.name} has no 3.3 V output pin in the catalog`]);
  join("+3V3", "power", "U1", rail.number);

  const items = { buttons: [] as LayoutItem[], encoders: [] as LayoutItem[], small: [] as LayoutItem[], passives: [] as LayoutItem[], display: null as LayoutItem | null };
  const signals: { role: string; near: string }[] = [];
  const accessories: Design["accessories"] = [];

  const keyboard = spec.keyboard, diodes: LayoutItem[] = [];
  if (!keyboard && spec.buttons.length > 12) throw new Infeasible([`${spec.buttons.length} buttons need a key matrix, and only the keyboard layouts have one. Without it the limit is 12`]);
  if (keyboard) {
    // Keyboard: rows and columns share the pins, a diode per key keeps combinations apart.
    const { rows, cols } = keyboard, n = rows * cols;
    if (spec.buttons.length !== n) throw new Infeasible([`A keyboard of ${rows} rows and ${cols} columns needs ${n} keys, not ${spec.buttons.length}`]);
    if (n > KEYS.maxKeys) throw new Infeasible([`Keyboards are supported up to ${KEYS.maxKeys} keys`]);
    if (spec.display || spec.leds || spec.envSensor || spec.lightSensor || spec.buzzer) throw new Infeasible(["A keyboard cannot have a display, lights, a sensor or a buzzer yet"]);
    const part = get(choices.switchPart, "keys"), diode = byTag("diode", "key-matrix");
    if (!part.mechanical?.plateCutout) throw new Infeasible([`${part.name} does not clip into a plate, which a keyboard needs`]);
    const [a, z] = contactPins(part), cathode = pinNamed(diode, has("K")), anode = pinNamed(diode, has("A"));
    spec.buttons.forEach((b, i) => {
      const ref = `SW${i + 1}`, d = `D${i + 1}`, row = `ROW${Math.floor(i / cols) + 1}`, col = `COL${(i % cols) + 1}`;
      components.push({ ref, partId: part.id, block: "buttons", value: part.mpn, label: b.label }, { ref: d, partId: diode.id, block: "matrix", value: diode.value ?? diode.mpn });
      for (const p of a) join(col, "signal", ref, p);
      for (const p of z) join(`${ref}_D`, "signal", ref, p);
      join(`${ref}_D`, "signal", d, anode);
      join(row, "signal", d, cathode);
      items.buttons.push({ ref, part });
      diodes.push({ ref: d, part: diode });
    });
    for (let c = 0; c < cols; c++) signals.push({ role: `COL${c + 1}`, near: `SW${c + 1}` });
    for (let r = 0; r < rows; r++) signals.push({ role: `ROW${r + 1}`, near: `D${r * cols + 1}` });
    blocks.push(
      { id: "buttons", kind: "button", module: "mw/key-matrix@1", label: "Keys", refs: items.buttons.map((k) => k.ref), satisfies: satisfied("button_count") },
      { id: "matrix", kind: "key-matrix", module: "mw/key-matrix@1", label: "Key matrix", refs: diodes.map((d) => d.ref), satisfies: [] },
    );
    accessories.push({ partId: byTag("keycap", "mx-1u").id, quantity: n });
  } else if (spec.buttons.length) {
    // Buttons: one GPIO each, internal pull-up, switch to ground.
    const part = get(choices.switchPart, "buttons");
    const refs = spec.buttons.map((_, i) => `SW${i + 1}`);
    spec.buttons.forEach((b, i) => {
      const ref = refs[i]!;
      components.push({ ref, partId: part.id, block: "buttons", value: part.mpn, label: b.label });
      // Pins that share a name are the same contact (4-pin tactile switches).
      const [a, z] = contactPins(part);
      for (const p of a) join(ref, "signal", ref, p);
      for (const p of z) join("GND", "ground", ref, p);
      signals.push({ role: ref, near: ref });
      items.buttons.push({ ref, part });
    });
    blocks.push({ id: "buttons", kind: "button", module: "mw/button-direct@1", label: "Buttons", refs, satisfies: satisfied("button_count") });
    if (part.id.startsWith("cherry-mx")) accessories.push({ partId: byTag("keycap", "mx-1u").id, quantity: refs.length });
  }

  if (spec.encoders) {
    const part = get(choices.encoderPart, "knob");
    const refs = Array.from({ length: spec.encoders }, (_, i) => `ENC${i + 1}`);
    refs.forEach((ref, i) => {
      components.push({ ref, partId: part.id, block: "encoders", value: part.mpn, label: inp.encoderBindings[i]?.label ?? DEFAULT_ENCODER.label });
      const s = (n: string) => pinNamed(part, has(n));
      join(`${ref}_A`, "signal", ref, s("A")); join(`${ref}_B`, "signal", ref, s("B")); join("GND", "ground", ref, s("C"));
      join(`${ref}_SW`, "signal", ref, s("S1")); join("GND", "ground", ref, s("S2"));
      for (const mp of part.pins.filter((p) => /^MP/.test(p.number) || p.name === "MP")) join("GND", "ground", ref, mp.number);
      for (const r of ["A", "B", "SW"]) signals.push({ role: `${ref}_${r}`, near: ref });
      items.encoders.push({ ref, part });
    });
    accessories.push({ partId: byTag("knob", "encoder-knob").id, quantity: refs.length });
    blocks.push({ id: "encoders", kind: "encoder", module: "mw/encoder-ec11@1", label: "Knob", refs, satisfies: satisfied("encoder_count") });
  }

  const i2cTargets: { ref: string; part: Part }[] = [];
  let display: Part | null = null, sensor: Part | null = null, light: Part | null = null, buzzer: Part | null = null;
  if (spec.display) {
    display = get(choices.displayPart, "display");
    components.push({ ref: "DS1", partId: display.id, block: "display", value: display.mpn, label: "Display" });
    items.display = { ref: "DS1", part: display };
    i2cTargets.push({ ref: "DS1", part: display });
    blocks.push({ id: "display", kind: "display", module: "mw/oled-i2c@1", label: "Display", refs: ["DS1"], satisfies: satisfied("display_count") });
  }
  if (spec.envSensor) {
    sensor = get(choices.sensorPart, "temperature and humidity sensor");
    const cap = byTag("capacitor", "decoupling");
    components.push({ ref: "U2", partId: sensor.id, block: "climate", value: sensor.mpn, label: "Climate sensor" }, { ref: "C1", partId: cap.id, block: "climate", value: cap.value ?? cap.mpn });
    items.small.push({ ref: "U2", part: sensor });
    items.passives.push({ ref: "C1", part: cap, near: "U2" });
    join("+3V3", "power", "C1", cap.pins[0]!.number); join("GND", "ground", "C1", cap.pins[1]!.number);
    i2cTargets.push({ ref: "U2", part: sensor });
    blocks.push({ id: "climate", kind: "env-sensor", module: "mw/sht4x@1", label: "Climate sensor", refs: ["U2", "C1"], satisfies: satisfied("temperature_sensor_count", "humidity_sensor_count") });
  }
  if (spec.lightSensor) {
    light = get(choices.lightPart ?? null, "light sensor");
    components.push({ ref: "U3", partId: light.id, block: "brightness", value: light.mpn, label: "Light sensor" });
    items.small.push({ ref: "U3", part: light });
    i2cTargets.push({ ref: "U3", part: light });
    blocks.push({ id: "brightness", kind: "light-sensor", module: "mw/light-i2c@1", label: "Light sensor", refs: ["U3"], satisfies: satisfied("light_sensor_count") });
  }
  for (const t of i2cTargets) {
    for (const p of t.part.pins) {
      const n = p.name.toUpperCase();
      if (["GND", "VSS"].includes(n)) join("GND", "ground", t.ref, p.number);
      else if (["VCC", "VDD", "VIN", "3V3"].includes(n)) join("+3V3", "power", t.ref, p.number);
      else if (n === "SDA") join("I2C_SDA", "i2c", t.ref, p.number);
      else if (n === "SCL") join("I2C_SCL", "i2c", t.ref, p.number);
    }
  }
  // Module pull-ups are usually 10 k, too weak alone for 400 kHz, so the board always carries its own.
  if (i2cTargets.length) {
    const r = byTag("resistor", "i2c-pullup");
    for (const [ref, net] of [["R1", "I2C_SDA"], ["R2", "I2C_SCL"]] as const) {
      components.push({ ref, partId: r.id, block: "bus", value: r.value ?? r.mpn });
      join("+3V3", "power", ref, r.pins[0]!.number); join(net, "i2c", ref, r.pins[1]!.number);
      items.passives.push({ ref, part: r, near: i2cTargets[0]!.ref });
    }
    blocks.push({ id: "bus", kind: "i2c-bus", module: "mw/i2c-pullups@1", label: "I2C bus", refs: ["R1", "R2"], satisfies: [] });
  }

  if (spec.leds) {
    const part = get(choices.ledPart, "lights");
    const refs: string[] = [];
    const smart = part.electrical.forwardVoltageV === undefined;
    if (smart) throw new Infeasible([ledLogicProblem(part, mcu)]);
    const r = byTag("resistor", "led-series");
    const anode = pinNamed(part, has("A", "ANODE", "+")), cathode = pinNamed(part, has("K", "CATHODE", "C", "-"));
    for (let i = 0; i < spec.leds; i++) {
      const ref = `LED${i + 1}`, rr = `R${11 + i}`;
      refs.push(ref, rr);
      components.push({ ref, partId: part.id, block: "lights", value: part.mpn, label: `Light ${i + 1}` }, { ref: rr, partId: r.id, block: "lights", value: r.value ?? r.mpn });
      join(ref, "signal", rr, r.pins[0]!.number); join(`${ref}_A`, "signal", rr, r.pins[1]!.number); join(`${ref}_A`, "signal", ref, anode); join("GND", "ground", ref, cathode);
      signals.push({ role: ref, near: rr });
      items.small.push({ ref, part });
      items.passives.push({ ref: rr, part: r, near: ref });
    }
    blocks.push({ id: "lights", kind: "led", module: "mw/led-gpio@1", label: "Lights", refs, satisfies: satisfied("led_count") });
  }

  // A piezo element is a capacitor: the resistor keeps the charging current within what a pin may drive.
  if (spec.buzzer) {
    buzzer = get(choices.buzzerPart ?? null, "buzzer");
    const r = byTag("resistor", "led-series"), [a, z] = [buzzer.pins[0]!.number, buzzer.pins[1]!.number];
    components.push({ ref: "BZ1", partId: buzzer.id, block: "sound", value: buzzer.mpn, label: "Buzzer" }, { ref: "R21", partId: r.id, block: "sound", value: r.value ?? r.mpn });
    join("BZ1", "signal", "R21", r.pins[0]!.number); join("BZ1_A", "signal", "R21", r.pins[1]!.number); join("BZ1_A", "signal", "BZ1", a); join("GND", "ground", "BZ1", z);
    signals.push({ role: "BZ1", near: "R21" });
    items.small.push({ ref: "BZ1", part: buzzer });
    items.passives.push({ ref: "R21", part: r, near: "BZ1" });
    blocks.push({ id: "sound", kind: "buzzer", module: "mw/piezo-gpio@1", label: "Buzzer", refs: ["BZ1", "R21"], satisfies: satisfied("buzzer_count") });
  }

  if (keyboard && (inp.panel || inp.mechanical.decal)) throw new Infeasible(["Keyboards use a fixed switch plate. Free placement and lid prints are unavailable."]);
  const keyed = keyboard ? layoutKeyboard({ minWallMm: PROCESSES[inp.mechanical.processId].minWallMm, mcu: { ref: "U1", part: mcu }, keys: items.buttons, diodes, encoders: items.encoders, rows: keyboard.rows, cols: keyboard.cols, style: choices.layout }) : null;
  if (keyed && "problem" in keyed) throw new Infeasible([keyed.problem]);
  const arranged = keyed ?? layout({ mcu: { ref: "U1", part: mcu }, ...items, style: choices.layout });
  const automatic: Design["board"] = { widthMm: arranged.widthMm, heightMm: arranged.heightMm, thicknessMm: 1.6, cornerRadiusMm: 3, layers: 2, ruleProfile: GENERIC_2L, mountingHoles: arranged.holes, placements: arranged.placements, layoutStyle: choices.layout, ...(keyed ? { keyGrid: keyed.keyGrid } : {}) };
  const board = inp.panel ? panelBoard(automatic, inp.panel) : automatic;
  if (inp.panel || inp.mechanical.decal) {
    const byRef = new Map(components.map((c) => [c.ref, catalog.get(c.partId)!]));
    const problem = panelProblem(board, byRef, inp.mechanical.decal, inp.mechanical.cornerRadiusMm);
    if (problem) throw new Infeasible([problem]);
  }
  const plan = allocatePins(mcu, i2cTargets.length > 0, signals, board.placements);
  if ("shortBy" in plan) throw new Infeasible([`${mcu.name} is ${plan.shortBy} pin${plan.shortBy === 1 ? "" : "s"} short for this set of controls`]);
  const fwPins: Design["firmware"]["pins"] = [];
  if (plan.i2c) {
    join("I2C_SDA", "i2c", "U1", plan.i2c.sda.number); join("I2C_SCL", "i2c", "U1", plan.i2c.scl.number);
    fwPins.push({ role: "I2C_SDA", gpio: plan.i2c.sda.gpio!, net: "I2C_SDA" }, { role: "I2C_SCL", gpio: plan.i2c.scl.gpio!, net: "I2C_SCL" });
  }
  for (const { role, pin } of plan.pins) { join(role, "signal", "U1", pin.number); fwPins.push({ role, gpio: pin.gpio!, net: role }); }

  const screw = byTag("fastener", "enclosure-screw");
  accessories.push({ partId: screw.id, quantity: arranged.holes.length });
  const usedIds = [...new Set([...components.map((c) => c.partId), ...accessories.map((a) => a.partId)])].sort();
  const parts = Object.fromEntries(usedIds.map((id) => [id, structuredClone(catalog.get(id)!)]));
  const { processId, ...mech } = inp.mechanical;
  const p = screw.firmware?.params ?? {};
  const num = (k: string, fallback: number) => (typeof p[k] === "number" ? (p[k] as number) : fallback);
  const mechanical: Mechanical = {
    ...mech,
    process: PROCESSES[processId],
    fastener: { partId: screw.id, screwDiameterMm: num("threadDiameterMm", 2.5), pilotDiameterMm: num("pilotDiameterMm", 2.05), headDiameterMm: num("headDiameterMm", 5), headHeightMm: num("headHeightMm", 2), lengthMm: num("lengthMm", 8) },
    ...(keyed ? { keyPlate: keyed.keyPlate } : {}),
  };

  const anyInput = spec.buttons.some((b) => b.action.type === "key" || b.action.type === "media" || b.action.type === "modifier") || spec.encoders > 0;
  const firmware: Design["firmware"] = {
    platform: "rp2040",
    sdkBoard: mcu.firmware?.board ?? "pico",
    usb: { hid: anyInput, productName: spec.title },
    pins: fwPins.sort((a, b) => a.gpio - b.gpio),
    bindings: [
      ...spec.buttons.map((b, i) => ({ ref: `SW${i + 1}`, event: "press" as const, action: b.action })),
      ...Array.from({ length: spec.encoders }, (_, i) => inp.encoderBindings[i] ?? DEFAULT_ENCODER).flatMap((e, i) => (["cw", "ccw", "press"] as const).map((event) => ({ ref: `ENC${i + 1}`, event, action: e[event] }))),
    ],
    ...(plan.i2c ? { i2c: { instance: plan.i2c.instance, hz: Math.min(400_000, ...i2cTargets.map((t) => t.part.electrical.i2cMaxHz ?? 400_000)) } } : {}),
    ...(display ? { display: { ref: "DS1", driver: "ssd1306" as const, width: Number(display.firmware?.params.width ?? 128), height: Number(display.firmware?.params.height ?? 64), address: display.electrical.i2cAddresses?.[0] ?? 0x3c, title: inp.displayTitle } } : {}),
    sensors: [
      ...(sensor ? [{ ref: "U2", driver: "sht4x" as const, address: sensor.electrical.i2cAddresses?.[0] ?? 0x44, periodMs: 2000 }] : []),
      ...(light ? [{ ref: "U3", driver: "bh1750" as const, address: light.electrical.i2cAddresses?.[0] ?? 0x23, periodMs: 1000 }] : []),
    ],
    leds: Array.from({ length: spec.leds }, (_, i) => ({ ref: `LED${i + 1}`, mode: inp.ledModes[i] ?? (spec.buttons.length ? "keypress" : "breathe") })),
    ...(buzzer ? { buzzer: { ref: "BZ1", toneHz: Number(buzzer.firmware?.params.toneHz ?? 4000), beepMs: 60 } } : {}),
    debounceMs: 8,
    ...(keyboard ? {
      matrix: {
        diodes: "col2row" as const, settleUs: KEYS.settleUs,
        rows: Array.from({ length: keyboard.rows }, (_, i) => `ROW${i + 1}`), cols: Array.from({ length: keyboard.cols }, (_, i) => `COL${i + 1}`),
        keys: spec.buttons.map((_, i) => ({ ref: `SW${i + 1}`, row: Math.floor(i / keyboard.cols), col: i % keyboard.cols, diode: `D${i + 1}` })),
      },
      layers: keyboard.layers.map((l) => ({ name: l.name, bindings: l.keys.map((k) => ({ ref: `SW${k.key + 1}`, action: k.action })) })),
    } : {}),
  };

  // Buttons and GPIO-driven lights take no supply current from the rail, so it may have no consumers. A net needs two ends.
  const railUsed = nets.get("+3V3")!.pins.length > 1;
  if (!railUsed) nets.delete("+3V3");
  // A key matrix needs no ground, so a module with a single ground pin has nothing to connect it to.
  if (nets.get("GND")!.pins.length === 1) nets.delete("GND");
  const sortedNets = [...nets.values()].sort((a, b) => (a.name < b.name ? -1 : 1));
  const cost = costModel({ components, accessories, parts, board, mechanical }, spec.quantity);
  if (problems.length) throw new Infeasible(problems);
  const design = Design.parse({
    irVersion: IR_VERSION,
    product: { name: spec.title, summary: spec.summary, deviceClass: spec.deviceClass },
    intent: inp.intent,
    requirements: inp.requirements,
    architecture: {
      candidateId: inp.candidateId,
      blocks,
      powerDomains: !railUsed ? [] : [{ id: "3v3", net: "+3V3", nominalV: 3.3, minV: 3.135, maxV: 3.465, sourceRef: "U1", budgetMa: mcu.electrical.outputs3v3MaxMa ?? 0 }],
      interfaces: [
        { id: "usb", type: "usb", nets: [], controllerRef: "U1", params: { connector: "on module", hid: firmware.usb.hid } },
        ...(plan.i2c ? [{ id: `i2c${plan.i2c.instance}`, type: "i2c" as const, nets: ["I2C_SDA", "I2C_SCL"], controllerRef: "U1", params: { hz: firmware.i2c!.hz } }] : []),
      ],
    },
    parts, components, nets: sortedNets, board, mechanical, firmware,
    manufacturing: { quantity: spec.quantity, costModel: cost.model },
    accessories,
  });
  if (keyed) {
    const e = planCase(design), room = mechanical.process.maxPartMm, long = Math.max(e.widthMm, e.depthMm), short = Math.min(e.widthMm, e.depthMm);
    if (long > Math.max(room[0], room[1]) || short > Math.min(room[0], room[1])) throw new Infeasible([tooWide(long, room, mechanical.process.id)]);
  }
  return design;
}

const tooWide = (mm: number, room: readonly number[], process: string): string =>
  `The case would be ${Math.ceil(mm)} mm wide and has to be printed in one piece, but ${process.startsWith("fdm") ? "a common home printer" : "this print process"} takes ${Math.max(room[0]!, room[1]!)} mm. Choose fewer columns${process.startsWith("fdm") ? ", or nylon from a printing service" : ""}`;

/** Two contacts of a switch. Pins sharing a number appear once; pins sharing a name are one contact. */
function contactPins(part: Part): [string[], string[]] {
  const groups = new Map<string, string[]>();
  for (const p of part.pins.filter((x) => x.type !== "nc")) {
    const key = p.name.replace(/[a-z]$/i, "") || p.name;
    groups.set(key, [...new Set([...(groups.get(key) ?? []), p.number])]);
  }
  const [a, b] = [...groups.values()];
  if (!a || !b) throw new Infeasible([`${part.name} does not describe two switch contacts`]);
  return [a, b];
}

export function ledLogicProblem(part: Part, mcu: Part): string {
  const supply = 5, vih = part.electrical.vihMinV ?? (part.electrical.vihMinRatio ?? 0) * supply, drive = mcu.electrical.ioVoltage ?? 3.3;
  return vih > drive
    ? `${part.name} needs at least ${vih.toFixed(1)} V for a logic high at ${supply} V supply, but ${mcu.name} drives ${drive} V`
    : `${part.name} needs a light driver module that is not in the reviewed library yet`;
}

/** Recover the inputs from a Design, so edits start from the IR and from nothing else. */
export function extract(d: Design): DesignInputs {
  const first = (block: string) => d.components.find((c) => c.block === block);
  const action = (ref: string, event: "press" | "cw" | "ccw"): Action => d.firmware.bindings.find((b) => b.ref === ref && b.event === event)?.action ?? { type: "none" };
  const encs = d.components.filter((c) => c.block === "encoders");
  const { process, fastener: _f, keyPlate: _k, ...mech } = d.mechanical;
  const keyboard = extractKeyboard(d);
  return {
    spec: {
      title: d.product.name, summary: d.product.summary, deviceClass: d.product.deviceClass,
      buttons: d.components.filter((c) => c.block === "buttons").map((c) => ({ label: c.label ?? c.ref, action: action(c.ref, "press") })),
      encoders: encs.length, display: !!d.firmware.display, leds: d.firmware.leds.length, envSensor: d.components.some((c) => c.ref === "U2"), quantity: d.manufacturing.quantity,
      ...(first("brightness") ? { lightSensor: true } : {}), ...(first("sound") ? { buzzer: true } : {}),
      ...(keyboard ? { keyboard } : {}),
    },
    requirements: d.requirements,
    intent: d.intent,
    candidateId: d.architecture.candidateId,
    panel: d.board.panel,
    choices: {
      mcu: first("controller")!.partId, switchPart: first("buttons")?.partId ?? null, encoderPart: encs[0]?.partId ?? null,
      displayPart: d.components.find((c) => c.ref === "DS1")?.partId ?? null, sensorPart: d.components.find((c) => c.ref === "U2")?.partId ?? null,
      ledPart: d.components.find((c) => c.ref === "LED1")?.partId ?? null, layout: d.board.layoutStyle,
      ...(first("brightness") ? { lightPart: first("brightness")!.partId } : {}), ...(first("sound") ? { buzzerPart: first("sound")!.partId } : {}),
    },
    mechanical: { ...mech, processId: process.id },
    encoderBindings: encs.map((c) => ({ label: c.label ?? "Knob", cw: action(c.ref, "cw"), ccw: action(c.ref, "ccw"), press: action(c.ref, "press") })),
    ledModes: d.firmware.leds.map((l) => l.mode),
    displayTitle: d.firmware.display?.title ?? shortTitle(d.product.name),
  };
}
