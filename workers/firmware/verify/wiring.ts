/**
 * What is connected to every GPIO, read from the nets and the part pins.
 * `firmware.pins` is deliberately not used here: it is what the firmware was
 * generated from, so it cannot serve as the reference.
 */
import type { Design } from "@matterwright/ir";
import type { MatrixKey } from "../../../packages/emulator/src/index.ts";

export type WireKind = "button" | "encoder_a" | "encoder_b" | "encoder_switch" | "i2c_sda" | "i2c_scl" | "led" | "buzzer" | "matrix";
export interface Wire { gpio: number; net: string; kind: WireKind; ref: string; role: string }
/** `keys` are the switches between two controller pins. "col" is the line at the switch, "row" the line at its diode, both named by net. */
export interface Wiring { controller: string; wires: Wire[]; keys: MatrixKey[]; problems: { message: string; refs: string[] }[] }

const isGround = (name: string) => /^(GND|AGND|VSS|0V)$/i.test(name);

export function readWiring(d: Design): Wiring {
  const wires: Wire[] = [], keys: MatrixKey[] = [], problems: Wiring["problems"] = [];
  const partOf = new Map(d.components.map((c) => [c.ref, d.parts[c.partId]]));
  const netOf = new Map<string, Design["nets"][number]>();
  for (const n of d.nets) for (const p of n.pins) netOf.set(`${p.ref}.${p.pin}`, n);
  const pinsOf = (ref: string) => partOf.get(ref)?.pins ?? [];
  const netAt = (ref: string, pin: string) => netOf.get(`${ref}.${pin}`);
  const grounded = (ref: string, pin: string) => { const n = netAt(ref, pin); return !!n && (n.class === "ground" || isGround(n.name)); };
  const powered = (ref: string, pin: string) => netAt(ref, pin)?.class === "power";

  const controllers = d.components.filter((c) => pinsOf(c.ref).some((p) => p.gpio !== undefined));
  if (controllers.length !== 1) return { controller: "", wires, keys, problems: [{ message: `The design has ${controllers.length} controllers with GPIO pins, expected one`, refs: controllers.map((c) => c.ref) }] };
  const u = controllers[0]!.ref;

  // Switches that connect two controller pins instead of a pin and ground.
  const onController = (n: Design["nets"][number] | undefined) => !!n && n.class !== "power" && n.class !== "ground" && n.pins.some((p) => p.ref === u && pinsOf(u).some((x) => x.number === p.pin && x.gpio !== undefined));
  const matrixNets = new Map<string, string>(); // net -> one of its switches
  for (const c of d.components) {
    if (partOf.get(c.ref)?.category !== "switch" || pinsOf(c.ref).some((p) => grounded(c.ref, p.number))) continue;
    const sides = pinsOf(c.ref).map((p) => netAt(c.ref, p.number)), near = sides.filter(onController), inner = sides.find((n) => n && !onController(n));
    if (near.length === 2) {
      problems.push({ message: `${c.ref} has no diode, so pressing several keys can look like other keys`, refs: [c.ref] });
      for (const n of near) matrixNets.set(n!.name, c.ref);
      keys.push({ ref: c.ref, col: near[0]!.name, row: near[1]!.name, diode: "none" });
      continue;
    }
    const ends = inner?.pins.filter((p) => partOf.get(p.ref)?.category === "diode") ?? [];
    if (near.length !== 1 || ends.length !== 1) continue; // reported below as a switch that leads nowhere
    const end = ends[0]!, all = pinsOf(end.ref), far = all.filter((p) => p.number !== end.pin).map((p) => netAt(end.ref, p.number)).find(onController);
    const name = all.find((p) => p.number === end.pin)?.name.toUpperCase();
    if (!far || (name !== "A" && name !== "K")) continue;
    if (inner!.pins.length !== 2) problems.push({ message: `${inner!.name} joins more than ${c.ref} and its diode`, refs: [c.ref] });
    keys.push({ ref: c.ref, col: near[0]!.name, row: far.name, diode: name === "A" ? "col2row" : "row2col" });
    matrixNets.set(near[0]!.name, c.ref).set(far.name, c.ref);
  }
  const isKey = new Set(keys.map((k) => k.ref));

  for (const pin of pinsOf(u)) {
    const net = pin.gpio === undefined ? undefined : netAt(u, pin.number);
    if (!net || pin.gpio === undefined) continue;
    if (net.class === "power" || net.class === "ground") {
      problems.push({ message: `GPIO ${pin.gpio} is tied to ${net.name}`, refs: [u] });
      continue;
    }
    const gpio = pin.gpio, add = (kind: WireKind, ref: string, role: string) => {
      if (!wires.some((w) => w.gpio === gpio && w.role === role)) wires.push({ gpio, net: net.name, kind, ref, role });
    };
    if (matrixNets.has(net.name)) add("matrix", matrixNets.get(net.name)!, net.name);
    for (const end of net.pins) {
      if (end.ref === u) {
        if (end.pin !== pin.number) problems.push({ message: `Net ${net.name} joins two controller pins`, refs: [u] });
        continue;
      }
      const part = partOf.get(end.ref), all = pinsOf(end.ref), name = all.find((p) => p.number === end.pin)?.name.toUpperCase() ?? "";
      const others = all.filter((p) => p.number !== end.pin);
      switch (part?.category) {
        case "switch":
          if (isKey.has(end.ref)) break;
          add("button", end.ref, end.ref);
          if (!others.some((p) => grounded(end.ref, p.number))) problems.push({ message: `${end.ref} does not connect to ground when pressed`, refs: [end.ref] });
          break;
        case "encoder":
          if (name === "A" || name === "B") {
            add(name === "A" ? "encoder_a" : "encoder_b", end.ref, `${end.ref}_${name}`);
            if (!all.some((p) => /^(C|COM|COMMON)$/i.test(p.name) && grounded(end.ref, p.number))) problems.push({ message: `The common pin of ${end.ref} is not on ground`, refs: [end.ref] });
          } else {
            add("encoder_switch", end.ref, `${end.ref}_SW`);
            if (!others.some((p) => !/^(A|B|C|COM|COMMON)$/i.test(p.name) && grounded(end.ref, p.number))) problems.push({ message: `The push switch of ${end.ref} is not on ground`, refs: [end.ref] });
          }
          break;
        case "display":
        case "sensor":
          if (name === "SDA") add("i2c_sda", end.ref, "I2C_SDA");
          else if (name === "SCL") add("i2c_scl", end.ref, "I2C_SCL");
          break;
        case "led":
          problems.push({ message: `${end.ref} has no series resistor between it and GPIO ${gpio}`, refs: [end.ref] });
          break;
        case "buzzer":
          problems.push({ message: `${end.ref} has no series resistor between it and GPIO ${gpio}`, refs: [end.ref] });
          break;
        case "resistor": {
          const far = others.map((p) => netAt(end.ref, p.number)).find((n) => n && n !== net);
          for (const x of far?.pins ?? []) {
            if (partOf.get(x.ref)?.category !== "buzzer") continue;
            add("buzzer", x.ref, x.ref);
            if (!pinsOf(x.ref).some((p) => p.number !== x.pin && grounded(x.ref, p.number))) problems.push({ message: `${x.ref} has no path to ground`, refs: [x.ref] });
          }
          for (const led of far?.pins ?? []) {
            if (partOf.get(led.ref)?.category !== "led") continue;
            add("led", led.ref, led.ref);
            const rest = pinsOf(led.ref).filter((p) => p.number !== led.pin);
            if (rest.some((p) => powered(led.ref, p.number))) problems.push({ message: `${led.ref} lights when its GPIO is low, the firmware lights it when the GPIO is high`, refs: [led.ref] });
            else if (!rest.some((p) => grounded(led.ref, p.number))) problems.push({ message: `${led.ref} has no path to ground`, refs: [led.ref] });
          }
          break;
        }
        default:
          break;
      }
    }
  }
  return { controller: u, wires, keys, problems };
}
