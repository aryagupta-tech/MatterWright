import type { Design } from "@matterwright/ir";

/** Shell height above and below the board, mirrored from the enclosure engine's rules for planning only. */
export interface DesignMetrics { unitCostUsd: number; widthMm: number; depthMm: number; heightMm: number }

/**
 * Planning estimate of the outside dimensions. The enclosure engine measures
 * the real shell and the verifier uses that measurement, never this estimate.
 */
export function estimateMetrics(d: Design): DesignMetrics {
  const m = d.mechanical;
  const grow = 2 * (m.wallMm + m.boardClearanceMm);
  const top = Math.max(
    ...d.components.map((c) => {
      const g = d.parts[c.partId]!.mechanical;
      if (!g) return 0;
      return g.panelZ ?? g.body.z + 0.8 + m.wallMm;
    }),
  );
  const width = d.board.widthMm + grow, depth = d.board.heightMm + grow;
  const height = m.wallMm + m.underBoardMm + d.board.thicknessMm + top + Math.tan((m.tiltDeg * Math.PI) / 180) * depth;
  const r1 = (v: number) => Math.round(v * 10) / 10;
  return { unitCostUsd: d.manufacturing.costModel.unitUsd, widthMm: r1(width), depthMm: r1(depth), heightMm: r1(height) };
}

/** Conflicts between a design and its own mandatory requirements, judged on planning numbers. */
export function requirementProblems(d: Design): { requirementId: string; message: string; priority: string }[] {
  const e = estimateMetrics(d);
  const count = (block: string) => d.components.filter((c) => c.block === block && !/^R\d/.test(c.ref)).length;
  const actual: Record<string, number> = {
    button_count: count("buttons"), encoder_count: count("encoders"), display_count: d.firmware.display ? 1 : 0, led_count: d.firmware.leds.length,
    temperature_sensor_count: d.firmware.sensors.length, humidity_sensor_count: d.firmware.sensors.length,
    unit_cost_usd: e.unitCostUsd, width_mm: e.widthMm, depth_mm: e.depthMm, height_mm: e.heightMm, supply_voltage_v: 5, usb_hid: d.firmware.usb.hid ? 1 : 0,
    mechanical_keys: d.components.every((c) => d.parts[c.partId]!.category !== "switch" || d.parts[c.partId]!.tags.includes("mx")) ? 1 : 0,
  };
  return d.requirements.flatMap((r) => {
    if (!r.metric) return [];
    const got = actual[r.metric.name];
    if (got === undefined) return [];
    const { op, value, unit } = r.metric;
    const ok = op === "==" ? got === value : op === "<=" ? got <= value : got >= value;
    return ok ? [] : [{ requirementId: r.id, priority: r.priority, message: ["mechanical_keys", "usb_hid"].includes(r.metric.name) ? `${r.statement}: this design does not have that` : `${r.statement}: this design comes to ${fmt(got, unit)}, limit ${fmt(value, unit)}` }];
  });
}
const fmt = (v: number, unit: string) => (unit === "USD" ? `$${v.toFixed(2)}` : unit === "count" ? String(v) : `${v} ${unit}`);
