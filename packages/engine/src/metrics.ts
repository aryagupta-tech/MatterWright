import { measures, rupees, planCase, type Design, type Quantity } from "@matterwright/ir";

export interface DesignMetrics { unitCostUsd: number; widthMm: number; depthMm: number; heightMm: number }

/**
 * Planning estimate of the outside dimensions. The enclosure engine measures
 * the real shell and the verifier uses that measurement, never this estimate.
 */
export function estimateMetrics(d: Design): DesignMetrics {
  const { widthMm: width, depthMm: depth, heightMm: height } = planCase(d);
  const r1 = (v: number) => Math.round(v * 10) / 10;
  return { unitCostUsd: d.manufacturing.costModel.unitUsd, widthMm: r1(width), depthMm: r1(depth), heightMm: r1(height) };
}

/** Conflicts between a design and its own mandatory requirements, judged on planning numbers. */
export function requirementProblems(d: Design): { requirementId: string; message: string; priority: string }[] {
  const e = estimateMetrics(d);
  const count = (block: string) => d.components.filter((c) => c.block === block && !/^R\d/.test(c.ref)).length;
  const sensing = (q: Quantity) => d.components.filter((c) => measures(d.parts[c.partId]!, q)).length;
  const board = d.components.map((c) => d.parts[c.partId]!).find((p) => p.category === "mcu-module");
  const actual: Record<string, number> = {
    button_count: count("buttons"), encoder_count: count("encoders"), display_count: d.firmware.display ? 1 : 0, led_count: d.firmware.leds.length,
    temperature_sensor_count: sensing("temperature"), humidity_sensor_count: sensing("humidity"), light_sensor_count: sensing("light"), buzzer_count: d.firmware.buzzer ? 1 : 0,
    unit_cost_usd: e.unitCostUsd, width_mm: e.widthMm, depth_mm: e.depthMm, height_mm: e.heightMm, supply_voltage_v: 5, usb_hid: d.firmware.usb.hid ? 1 : 0,
    usb_c: board?.tags.includes("usb-c") ? 1 : 0,
    mechanical_keys: d.components.every((c) => d.parts[c.partId]!.category !== "switch" || d.parts[c.partId]!.tags.includes("mx")) ? 1 : 0,
  };
  return d.requirements.flatMap((r) => {
    if (!r.metric) return [];
    const got = r.metric.name === "named_board" ? Number(r.statement.endsWith(`: ${board?.name}`)) : actual[r.metric.name];
    if (got === undefined) return [];
    const { op, value, unit } = r.metric;
    const ok = op === "==" ? got === value : op === "<=" ? got <= value : got >= value;
    return ok ? [] : [{ requirementId: r.id, priority: r.priority, message: ["mechanical_keys", "usb_hid", "usb_c", "named_board"].includes(r.metric.name) ? `${r.statement}: this design does not have that` : `${r.statement}: this design comes to ${fmt(got, unit)}, limit ${fmt(value, unit)}` }];
  });
}
const fmt = (v: number, unit: string) => (unit === "USD" ? rupees(v) : unit === "count" ? String(v) : `${v} ${unit}`);
