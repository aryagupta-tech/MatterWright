import { unverifiedCriticalPaths, type CheckOutcome, type Design, type Part } from "@matterwright/ir";
import { checkMatrix, isKeyboard } from "./keyboard.ts";
import { loadCurrentMa } from "./requirements.ts";

type Finding = CheckOutcome["findings"][number];
const outcome = (checkId: string, title: string, findings: Finding[], pass: string, extra: Partial<CheckOutcome> = {}): CheckOutcome => {
  const errors = findings.filter((f) => f.severity === "error");
  return { checkId, title, method: "static-analysis", result: errors.length ? "FAIL" : "PASS", measurements: [], findings, assumptions: [], limitations: [], evidenceFiles: [], explanation: errors.length ? errors.map((e) => e.message).slice(0, 3).join(" ") : pass, ...extra };
};
const err = (message: string, refs: string[] = []): Finding => ({ message, severity: "error", refs });

// All supported displays and sensors use I2C. A missing firmware declaration
// must not hide the hardware from either the checker or the release gate.
const i2cTargets = (d: Design) => d.components.filter((c) => {
  const p = d.parts[c.partId]!;
  return p.category === "display" || p.category === "sensor" || !!p.electrical.i2cAddresses?.length;
});
export const requiresI2c = (d: Design) => !!d.firmware.i2c || !!d.firmware.display || d.firmware.sensors.length > 0 ||
  !!i2cTargets(d).length || d.architecture.interfaces.some((i) => i.type === "i2c");

export function checkElectrical(d: Design): CheckOutcome[] {
  const partOf = (ref: string): Part | undefined => d.parts[d.components.find((c) => c.ref === ref)?.partId ?? ""];
  const pinsOf = (ref: string, number: string) => partOf(ref)?.pins.filter((p) => p.number === number) ?? [];
  const out: CheckOutcome[] = [];

  // Catalog evidence
  const catalog: Finding[] = [];
  for (const p of Object.values(d.parts)) {
    const refs = d.components.filter((c) => c.partId === p.id).map((c) => c.ref);
    if (p.status !== "VERIFIED") catalog.push(err(`${p.name} (${p.mpn}) is ${p.status.toLowerCase().replaceAll("_", " ")} in the catalog, not verified.`, refs));
    const open = unverifiedCriticalPaths(p);
    if (open.length) catalog.push(err(`${p.name} has critical values without verified evidence: ${open.join(", ")}.`, refs));
    if (p.lifecycle === "obsolete") catalog.push(err(`${p.name} is obsolete.`, refs));
  }
  out.push(outcome("elec.catalog", "Every part is verified against its source", catalog, `All ${Object.keys(d.parts).length} parts have verified critical values with a cited source.`, { limitations: ["Confirms the catalog evidence trail; it does not test the physical part"], ...(catalog.length ? { suggestion: "Swap the part for a verified one, or have a reviewer verify it." } : {}) }));

  // Netlist structure
  const structure: Finding[] = [];
  const seen = new Map<string, string>();
  for (const n of d.nets) for (const p of n.pins) {
    const key = `${p.ref}.${p.pin}`;
    const other = seen.get(key);
    if (other && other !== n.name) structure.push(err(`${key} is on both ${other} and ${n.name}.`, [p.ref]));
    seen.set(key, n.name);
    if (!pinsOf(p.ref, p.pin).length) structure.push(err(`${key} is in net ${n.name} but the part has no such pin.`, [p.ref]));
  }
  for (const n of d.nets) if (new Set(n.pins.map((p) => `${p.ref}.${p.pin}`)).size < 2) structure.push(err(`Net ${n.name} connects only one pin.`, n.pins.map((p) => p.ref)));
  // Keys and their diodes are read between two controller pins. On a board with nothing else, no part returns to ground.
  const onlyKeys = !!d.firmware.matrix && d.components.every((c) => c.ref === "U1" || ["switch", "diode"].includes(d.parts[c.partId]!.category)) && !d.nets.some((n) => n.class === "ground");
  for (const c of d.components) for (const p of d.parts[c.partId]!.pins) {
    if (p.type === "power_in" && c.partId !== d.components.find((x) => x.ref === "U1")?.partId && !seen.has(`${c.ref}.${p.number}`)) structure.push(err(`Power pin ${c.ref} ${p.name} is not connected.`, [c.ref]));
    if (p.type === "ground" && !(onlyKeys && c.ref === "U1") && !seen.has(`${c.ref}.${p.number}`)) structure.push(err(`Ground pin ${c.ref} ${p.name} is not connected.`, [c.ref]));
  }
  for (const n of d.nets) {
    const types = n.pins.flatMap((p) => pinsOf(p.ref, p.pin).map((x) => ({ ...p, type: x.type })));
    const drivers = types.filter((t) => t.type === "output" || t.type === "power_out");
    if (new Set(drivers.map((t) => t.ref)).size > 1) structure.push(err(`Net ${n.name} is driven by more than one output.`, drivers.map((t) => t.ref)));
    if (n.class === "ground" && types.some((t) => t.type === "power_out" || t.type === "power_in")) structure.push(err(`A supply pin is tied to ${n.name}.`, types.filter((t) => t.type.startsWith("power")).map((t) => t.ref)));
    if (n.class === "power" && types.some((t) => t.type === "ground")) structure.push(err(`A ground pin is tied to ${n.name}.`, types.filter((t) => t.type === "ground").map((t) => t.ref)));
  }
  out.push(outcome("elec.netlist", "Connections are complete and unambiguous", structure, `${d.nets.length} nets: every pin exists, belongs to one net, and no outputs fight each other.`));

  // Firmware pin map against the netlist
  const pins: Finding[] = [];
  const used = new Set<number>();
  for (const p of d.firmware.pins) {
    if (used.has(p.gpio)) pins.push(err(`GPIO ${p.gpio} is assigned twice.`, ["U1"]));
    used.add(p.gpio);
    const net = d.nets.find((n) => n.name === p.net);
    const pad = net?.pins.filter((x) => x.ref === "U1").flatMap((x) => pinsOf("U1", x.pin)) ?? [];
    if (!pad.some((x) => x.gpio === p.gpio)) pins.push(err(`Firmware uses GPIO ${p.gpio} for ${p.role}, but net ${p.net} is wired elsewhere.`, ["U1"]));
  }
  out.push(outcome("elec.pin_map", "Firmware pins match the wiring", pins, `All ${d.firmware.pins.length} firmware pins match the netlist.`));

  // Supplies
  const supply: Finding[] = [], nominal: string[] = [];
  const dom = d.architecture.powerDomains[0];
  for (const c of d.components) {
    const p = d.parts[c.partId]!, e = p.electrical;
    if (!["display", "sensor"].includes(p.category)) continue;
    if (!dom) { supply.push(err(`${p.name} needs power, but the design declares no supply rail.`, [c.ref])); continue; }
    if (e.supplyMinV === undefined || e.supplyMaxV === undefined) { supply.push(err(`${p.name} has no supply range in the catalog.`, [c.ref])); continue; }
    if (e.supplyBasis === "nominal") {
      nominal.push(p.name);
      if (dom.nominalV < e.supplyMinV || dom.nominalV > e.supplyMaxV) supply.push(err(`${p.name} is specified for ${e.supplyMinV} to ${e.supplyMaxV} V, but the rail is ${dom.nominalV} V.`, [c.ref]));
      continue;
    }
    if (dom.minV < e.supplyMinV || dom.maxV > e.supplyMaxV) supply.push(err(`${p.name} accepts ${e.supplyMinV} to ${e.supplyMaxV} V, but the rail can be ${dom.minV} to ${dom.maxV} V.`, [c.ref]));
  }
  out.push(outcome("elec.supply_range", "Supply voltages are within limits", supply, nominal.length ? "Every powered part is specified for a 3.3 V supply." : "Every powered part accepts the 3.3 V rail across its tolerance.", {
    assumptions: ["Rail tolerance of ±5 % assumed for the module's regulator", ...nominal.map((n) => `The maker of ${n} names 3.3 V as a supported supply but gives no tolerance, so nominal is compared with nominal`)],
    limitations: nominal.length ? ["Measure the 3.3 V rail under load on the first prototype"] : [],
  }));

  // Budget
  const loads = d.components.filter((c) => ["display", "sensor", "led"].includes(d.parts[c.partId]!.category));
  const missing = loads.filter((c) => d.parts[c.partId]!.category !== "led" && d.parts[c.partId]!.electrical.currentMaxMa === undefined);
  const railMa = loads.filter((c) => d.parts[c.partId]!.category !== "led").reduce((s, c) => s + (d.parts[c.partId]!.electrical.currentMaxMa ?? 0), 0);
  const u1 = partOf("U1");
  const budget = u1?.electrical.outputs3v3MaxMa;
  const ledMa = d.components.filter((c) => d.parts[c.partId]!.category === "led").reduce((s, c) => {
    const net = d.nets.find((n) => n.pins.some((p) => p.ref === c.ref) && n.class !== "ground");
    const r = net?.pins.map((p) => partOf(p.ref)).find((p) => p?.category === "resistor")?.electrical.resistanceOhm;
    const vf = d.parts[c.partId]!.electrical.forwardVoltageV;
    return s + (r && vf !== undefined ? Math.max(0, ((u1?.electrical.ioVoltage ?? 3.3) - vf) / r) * 1000 : 0);
  }, 0);
  const total = Math.round((railMa + ledMa) * 10) / 10;
  if (!loads.length) out.push(outcome("elec.power_budget", "3.3 V supply has enough headroom", [], "Nothing besides the controller draws from the 3.3 V rail."));
  else if (budget === undefined || missing.length) out.push({ ...outcome("elec.power_budget", "3.3 V supply has enough headroom", [], ""), result: "NOT_RUN", explanation: budget === undefined ? "The controller's 3.3 V output limit is not in the catalog." : `No maximum current for ${missing.map((c) => d.parts[c.partId]!.name).join(", ")}.` });
  else out.push(outcome("elec.power_budget", "3.3 V supply has enough headroom", total > budget * 0.8 ? [err(`Loads add up to ${total} mA, above 80 % of the ${budget} mA the controller can supply.`, loads.map((c) => c.ref))] : [], `Loads add up to ${total} mA of the ${budget} mA available.`, { measurements: [{ name: "rail_current", value: total, unit: "mA", op: "<=", threshold: Math.round(budget * 0.8) }], assumptions: ["Sum of maximum ratings with 20 % margin"], limitations: ["Calculated, not measured"] }));

  // Logic levels
  const levels: Finding[] = [];
  const vio = u1?.electrical.ioVoltage ?? 3.3;
  for (const c of d.components) {
    const e = d.parts[c.partId]!.electrical;
    const rail = d.nets.find((n) => n.class === "power" && n.pins.some((p) => p.ref === c.ref));
    const v = rail?.name === "+5V" ? 5 : (dom?.maxV ?? 3.3);
    const vih = e.vihMinV ?? (e.vihMinRatio !== undefined ? e.vihMinRatio * v : undefined);
    if (vih !== undefined && vih > vio) levels.push(err(`${d.parts[c.partId]!.name} needs ${vih.toFixed(2)} V for a logic high; the controller drives ${vio} V.`, [c.ref]));
  }
  out.push(outcome("elec.logic_levels", "Logic levels are compatible", levels, `Every input the controller drives accepts ${vio} V logic.`, { limitations: ["Only parts with a stated input threshold can be compared"] }));

  // Buzzer: a piezo element is a capacitor, so each edge of the tone draws a short current that only the resistor limits.
  for (const c of d.components.filter((x) => d.parts[x.partId]!.category === "buzzer")) {
    const part = d.parts[c.partId]!, found: Finding[] = [];
    const own = d.nets.filter((n) => n.pins.some((p) => p.ref === c.ref));
    const live = own.filter((n) => n.class !== "ground");
    const grounded = own.length === 2 && live.length === 1;
    if (!grounded) found.push(err(`${c.ref} needs one side on ground and the other on a controller pin.`, [c.ref]));
    const series = live[0]?.pins.map((p) => p.ref).find((r) => partOf(r)?.category === "resistor");
    const far = series ? d.nets.find((n) => n !== live[0] && n.pins.some((p) => p.ref === series)) : undefined;
    const fromPin = !!far && far.pins.some((p) => p.ref === "U1" && pinsOf("U1", p.pin).some((x) => x.gpio !== undefined));
    const r = series ? partOf(series)!.electrical : undefined, drive = u1?.electrical.gpioDriveMaxMa, top = vio * 1.05;
    const peak = r?.resistanceOhm ? Math.round((top / (r.resistanceOhm * (1 - (r.toleranceRatio ?? 0.05)))) * 10000) / 10 : undefined;
    if (grounded && !fromPin) found.push(err(`${c.ref} is not driven through a series resistor from a controller pin.`, [c.ref]));
    if (peak !== undefined && drive !== undefined && peak > drive) found.push(err(`Each edge of the tone can draw ${peak} mA, above the ${drive} mA a pin may drive.`, [c.ref, series!]));
    if (part.electrical.supplyMaxV !== undefined && top > part.electrical.supplyMaxV) found.push(err(`${part.name} takes at most ${part.electrical.supplyMaxV} V.`, [c.ref]));
    const base = outcome("elec.buzzer", "Buzzer is within its limits", found, `${part.name} gets at most ${top.toFixed(2)} V of its ${part.electrical.supplyMaxV} V, and the resistor holds the peak pin current to ${peak} mA.`, { measurements: peak === undefined || drive === undefined ? [] : [{ name: "peak_pin_current", value: peak, unit: "mA", op: "<=", threshold: drive }], assumptions: ["The buzzer is treated as a short circuit at each edge, which gives the highest current"], limitations: ["Calculated, not measured", "Loudness depends on the case and is not covered"] });
    out.push(found.length || (peak !== undefined && drive !== undefined && part.electrical.supplyMaxV !== undefined) ? base : { ...base, result: "NOT_RUN", explanation: "The catalog has no limit for the pin current or the buzzer voltage, so this could not be decided." });
  }

  // I2C
  if (requiresI2c(d)) {
    const bus: Finding[] = [];
    const config = d.firmware.i2c, targets = i2cTargets(d);
    if (!config) bus.push(err("The firmware has no I2C bus configured.", ["U1"]));
    if (!targets.length) bus.push(err("The I2C bus has no devices connected."));
    const interfaces = d.architecture.interfaces.filter((i) => i.type === "i2c");
    const model = interfaces[0];
    if (interfaces.length !== 1 || model?.controllerRef !== "U1" || model.nets.length !== 2 || !["I2C_SDA", "I2C_SCL"].every((name) => model.nets.includes(name))) {
      bus.push(err("The rise-time model must cover both I2C_SDA and I2C_SCL on the controller.", ["U1"]));
    } else if (config && (config.hz <= 0 || model.params.hz !== config.hz)) {
      bus.push(err("The rise-time model and firmware must use the same positive I2C clock rate.", ["U1"]));
    }
    for (const role of ["SDA", "SCL"]) {
      const name = `I2C_${role}`, line = d.nets.find((n) => n.name === name);
      const pins = d.firmware.pins.filter((p) => p.role === name);
      const pads = line?.pins.filter((p) => p.ref === "U1").flatMap((p) => pinsOf("U1", p.pin)) ?? [];
      if (config && (pins.length !== 1 || pins[0]!.net !== name || !pads.some((p) => p.gpio === pins[0]!.gpio && p.functions.includes(`I2C${config.instance}_${role}`)))) {
        bus.push(err(`The controller pin for ${name} does not match the firmware's I2C${config.instance} assignment.`, ["U1"]));
      }
      for (const t of targets) {
        if (!line?.pins.some((p) => p.ref === t.ref && pinsOf(t.ref, p.pin).some((x) => x.name.toUpperCase() === role))) {
          bus.push(err(`${t.ref} needs its ${role} pin connected to ${name}.`, [t.ref]));
        }
      }
      const pulled = line?.pins.some(({ ref }) => {
        const part = partOf(ref);
        if (part?.category !== "resistor") return part?.electrical.hasI2cPullups;
        return d.nets.some((n) => n.class === "power" && n.name === dom?.net && n.pins.some((p) => p.ref === ref));
      });
      if (!pulled) bus.push(err(`${name} has no pull-up to the supply rail.`, ["U1"]));
    }
    const addr = new Map<number, string>();
    const devices = [...d.firmware.sensors, ...(d.firmware.display ? [d.firmware.display] : [])];
    for (const { ref, driver } of devices) {
      const part = partOf(ref);
      if (!targets.some((t) => t.ref === ref)) bus.push(err(`Firmware expects an I2C device at ${ref}, but none is wired there.`, [ref]));
      else if (part?.firmware?.driver !== driver) bus.push(err(`The ${driver} driver for ${ref} does not match its catalog entry.`, [ref]));
    }
    for (const t of targets) {
      const assigned = devices.filter((device) => device.ref === t.ref);
      if (assigned.length !== 1) { bus.push(err(`${t.ref} needs exactly one firmware assignment, found ${assigned.length}.`, [t.ref])); continue; }
      const a = assigned[0]!.address;
      if (!d.parts[t.partId]!.electrical.i2cAddresses?.includes(a)) bus.push(err(`Firmware talks to ${t.ref} at 0x${a.toString(16)}, which is not one of its listed addresses.`, [t.ref]));
      if (addr.has(a)) bus.push(err(`${t.ref} and ${addr.get(a)} share address 0x${a.toString(16)}.`, [t.ref, addr.get(a)!]));
      addr.set(a, t.ref);
    }
    out.push(outcome("elec.i2c", "I2C bus is wired and addressed correctly", bus, `${targets.length} device${targets.length === 1 ? "" : "s"} on the bus with distinct, valid addresses and pull-ups present.`, { limitations: ["Rise time is checked separately by circuit simulation"] }));
  }
  if (isKeyboard(d)) out.push(checkMatrix(d));
  void loadCurrentMa;
  return out;
}
