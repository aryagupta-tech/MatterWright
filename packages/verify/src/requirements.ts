import { measures, rupees, type CheckOutcome, type Design, type Quantity, type Requirement } from "@matterwright/ir";

/**
 * Independent verification. Nothing in this package may import from
 * packages/engine: expectations are recomputed from the IR and from measured
 * artifacts, never taken from the generator's own numbers.
 */

/** What the independent geometry checks measured on the exported solids. */
export interface MeasuredGeometry { widthMm: number; depthMm: number; heightMm: number }

const INR_PER_USD = 88, EUR_PER_USD = 0.92;

/** Recount from the parts list and catalog evidence, not from the design's stored total. */
export function recomputeUnitCost(d: Design): { usd: number; componentsUsd: number; planningUsd: number; missing: string[] } {
  const need = new Map<string, number>();
  for (const c of d.components) need.set(c.partId, (need.get(c.partId) ?? 0) + 1);
  for (const a of d.accessories) need.set(a.partId, (need.get(a.partId) ?? 0) + a.quantity);
  let componentsUsd = 0;
  const missing: string[] = [];
  for (const [id, n] of need) {
    const part = d.parts[id];
    const total = n * d.manufacturing.quantity;
    let best = Infinity;
    for (const o of part?.pricing ?? []) {
      if (o.basis !== "listed") continue;
      const each = o.currency === "USD" ? o.unitPrice : o.currency === "INR" ? o.unitPrice / INR_PER_USD : o.unitPrice / EUR_PER_USD;
      best = Math.min(best, each * (o.quantity > total ? o.quantity : total)); // the smallest order is paid in full
    }
    if (best === Infinity) { missing.push(part?.name ?? id); continue; }
    componentsUsd += best / d.manufacturing.quantity;
  }
  const planningUsd = d.manufacturing.costModel.lines.filter((l) => l.category !== "components").reduce((s, l) => s + l.unitUsd, 0);
  return { usd: Math.round((componentsUsd + planningUsd) * 100) / 100, componentsUsd, planningUsd, missing };
}

function measure(d: Design, name: NonNullable<Requirement["metric"]>["name"], statement: string, geo: MeasuredGeometry | null): { value: number | null; how: string; limits: string[] } {
  const category = (c: string) => d.components.filter((x) => d.parts[x.partId]?.category === c).length;
  const connected = (ref: string) => d.nets.some((n) => n.class !== "ground" && n.pins.some((p) => p.ref === ref));
  const presence = "Presence only; measurement accuracy needs a physical test";
  // A sensor counts for what it measures, and only when the firmware reads it.
  const sensing = (q: Quantity) => d.components.filter((x) => measures(d.parts[x.partId]!, q) && d.firmware.sensors.some((s) => s.ref === x.ref)).length;
  switch (name) {
    case "button_count": return { value: d.components.filter((x) => d.parts[x.partId]?.category === "switch" && connected(x.ref)).length, how: "Counted switches that are wired to the controller", limits: [] };
    case "encoder_count": return { value: category("encoder"), how: "Counted encoders in the parts list", limits: [] };
    case "display_count": return { value: category("display"), how: "Counted displays in the parts list", limits: [] };
    case "led_count": return { value: category("led"), how: "Counted lights in the parts list", limits: [] };
    case "temperature_sensor_count":
    case "humidity_sensor_count": return { value: sensing(name === "temperature_sensor_count" ? "temperature" : "humidity"), how: "Counted climate sensors in the parts list", limits: [presence] };
    case "light_sensor_count": return { value: sensing("light"), how: "Counted light sensors in the parts list", limits: [presence] };
    case "buzzer_count": return { value: d.components.filter((x) => d.parts[x.partId]?.category === "buzzer" && connected(x.ref) && d.firmware.buzzer?.ref === x.ref).length, how: "Counted buzzers that are wired to the controller", limits: ["Loudness needs a physical test"] };
    case "unit_cost_usd": {
      const c = recomputeUnitCost(d);
      if (c.missing.length) return { value: null, how: `No listed price for ${c.missing.join(", ")}`, limits: [] };
      return { value: c.usd, how: `Listed component prices (${rupees(c.componentsUsd)}) plus planning formulas for board and enclosure (${rupees(c.planningUsd)})`, limits: ["An estimate, not a quote", `Prices in other currencies are converted at a planning rate of ₹${INR_PER_USD} to the dollar`, "Excludes labour, shipping, taxes and import duty", "Prices are as listed on the dates shown in the catalog"] };
    }
    case "width_mm": return { value: geo?.widthMm ?? null, how: geo ? "Measured on the exported enclosure solid" : "The enclosure has not been measured", limits: ["Nominal model size; printed parts vary"] };
    case "depth_mm": return { value: geo?.depthMm ?? null, how: geo ? "Measured on the exported enclosure solid" : "The enclosure has not been measured", limits: ["Nominal model size; printed parts vary"] };
    case "height_mm": return { value: geo?.heightMm ?? null, how: geo ? "Measured on the exported enclosure solid, without keycaps and knob" : "The enclosure has not been measured", limits: ["Nominal model size; printed parts vary"] };
    case "supply_voltage_v": {
      const u = d.components.find((c) => d.parts[c.partId]?.category === "mcu-module");
      const usb = u && d.parts[u.partId]!.pins.some((p) => /VBUS|5V/i.test(p.name) || p.functions.includes("USB_5V"));
      return { value: usb ? 5 : null, how: "The controller module is powered from its USB connector", limits: ["USB nominal voltage, not measured"] };
    }
    case "mechanical_keys": {
      const keys = d.components.map((c) => d.parts[c.partId]).filter((p) => p?.category === "switch");
      return { value: keys.length > 0 && keys.every((p) => p!.tags.includes("mx")) ? 1 : 0, how: `Looked up the switch type of ${keys.length} buttons in the catalog`, limits: [] };
    }
    case "usb_c":
    case "named_board": {
      const boards = d.components.map((c) => d.parts[c.partId]).filter((p) => p?.category === "mcu-module");
      if (boards.length !== 1) return { value: null, how: `The parts list has ${boards.length} controller boards`, limits: [] };
      const board = boards[0]!;
      return name === "usb_c"
        ? { value: board.tags.includes("usb-c") ? 1 : 0, how: `Looked up the USB socket of ${board.name} in the catalog`, limits: [] }
        : { value: statement.endsWith(`: ${board.name}`) ? 1 : 0, how: `The parts list uses ${board.name}`, limits: [] };
    }
    case "usb_hid": return { value: d.firmware.usb.hid ? 1 : 0, how: "The firmware configuration declares a USB keyboard interface", limits: ["The compiled binary is checked separately by the firmware checks"] };
    case "current_ma": {
      const total = loadCurrentMa(d);
      return { value: total.complete ? total.ma : null, how: total.complete ? "Sum of catalog maximum currents" : `No current rating for ${total.missing.join(", ")}`, limits: ["Sum of maximum ratings, not a measurement"] };
    }
  }
}

export function loadCurrentMa(d: Design): { ma: number; complete: boolean; missing: string[] } {
  const missing: string[] = [];
  let ma = 0;
  for (const c of d.components) {
    const p = d.parts[c.partId]!;
    if (!["display", "sensor", "mcu-module"].includes(p.category)) continue;
    if (p.electrical.currentMaxMa === undefined) missing.push(p.name); else ma += p.electrical.currentMaxMa;
  }
  return { ma, complete: !missing.length, missing };
}

export function checkRequirements(d: Design, geo: MeasuredGeometry | null): CheckOutcome[] {
  return d.requirements.map((r) => {
    const base = { checkId: `req.${r.id}`, title: r.statement, method: "static-analysis" as const, findings: [], evidenceFiles: [], assumptions: r.source.type === "assumption" ? [`Assumed, not stated by you: ${r.source.reason}`] : [] };
    if (!r.metric) return { ...base, result: "REVIEW_REQUIRED" as const, measurements: [], limitations: [], explanation: "This requirement has no measurable limit, so a person has to judge it." };
    const m = measure(d, r.metric.name, r.statement, geo);
    if (m.value === null) return { ...base, result: "NOT_RUN" as const, measurements: [], limitations: m.limits, explanation: `${m.how}, so this could not be decided.` };
    const { op, value, unit } = r.metric;
    const ok = op === "==" ? Math.abs(m.value - value) < 1e-9 : op === "<=" ? m.value <= value + 1e-9 : m.value >= value - 1e-9;
    return { ...base, result: ok ? ("PASS" as const) : ("FAIL" as const), measurements: [{ name: r.metric.name, value: Math.round(m.value * 100) / 100, unit, op, threshold: value }], limitations: m.limits, explanation: `${m.how}.`, ...(ok ? {} : { suggestion: "Ask for a repair proposal, or change the limit yourself if it is negotiable." }) };
  });
}
