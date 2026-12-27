import { panelBoard, type Design, type Operation, type Part } from "@matterwright/ir";
import fixture from "../../public/devices/desk-controller.json";

/** SYNTHETIC. Development data so screens can be built without the API. Nothing here is a real price, part choice or result. */

const SAMPLE_PRICES: Record<string, number> = { "raspberry-pi-pico": 4, "cherry-mx-red": 0.9, "alps-ec11e": 1.6, "oled-096-i2c": 3.2, "res-4k7-axial": 0.05 };
const DESCRIPTION: Record<string, string> = {
  "raspberry-pi-pico": "Controller module that runs the firmware and talks to the computer over USB.",
  "cherry-mx-red": "Mechanical key switch with a smooth, light press.",
  "alps-ec11e": "Knob that turns in steps and can be pressed.",
  "oled-096-i2c": "Small bright screen, 128 by 64 dots.",
  "res-4k7-axial": "Keeps the screen's data lines steady.",
};

const requirements: Design["requirements"] = [
  { id: "R1", kind: "function", statement: "Four buttons you can customise", priority: "must", source: { type: "user", quote: "चार बटन" }, metric: { name: "button_count", op: "==", value: 4, unit: "count" }, acceptance: ["req.R1", "fw.buttons"] },
  { id: "R2", kind: "function", statement: "A knob for volume", priority: "must", source: { type: "user", quote: "आवाज़ के लिए एक नॉब" }, metric: { name: "encoder_count", op: "==", value: 1, unit: "count" }, acceptance: ["req.R2", "fw.encoder"] },
  { id: "R3", kind: "interface", statement: "A small OLED screen", priority: "must", source: { type: "user", quote: "छोटी OLED स्क्रीन" }, metric: { name: "display_count", op: "==", value: 1, unit: "count" }, acceptance: ["req.R3", "fw.display"] },
  { id: "R4", kind: "cost", statement: "Parts and making cost no more than $35", priority: "must", source: { type: "user", quote: "35 डॉलर से कम" }, metric: { name: "unit_cost_usd", op: "<=", value: 35, unit: "USD" }, acceptance: ["req.R4"] },
  { id: "R5", kind: "size", statement: "No wider than 110 mm", priority: "should", source: { type: "clarification", question: "How much desk space can it take?", answer: "About a hand's width" }, metric: { name: "width_mm", op: "<=", value: 110, unit: "mm" }, acceptance: ["req.R5"] },
  { id: "R6", kind: "power", statement: "Powered over USB from the computer", priority: "must", source: { type: "assumption", reason: "It sits on a desk and controls a computer, so the USB cable can power it." }, metric: { name: "supply_voltage_v", op: "==", value: 5, unit: "V" }, acceptance: ["req.R6"] },
];

export function sampleDesign(): Design {
  const d = structuredClone(fixture) as unknown as Design;
  d.requirements = structuredClone(requirements);
  d.intent = SAMPLE_INTENT;
  for (const p of Object.values(d.parts) as Part[]) {
    p.description = DESCRIPTION[p.id] ?? p.description;
    p.pricing = [{ supplier: "Sample supplier (synthetic)", currency: "USD", unitPrice: SAMPLE_PRICES[p.id] ?? 1, quantity: 1, url: "https://example.com/synthetic", observedAt: "2026-12-26", basis: "estimate" }];
  }
  d.manufacturing.costModel = costOf(d);
  return d;
}

export const SAMPLE_INTENT: Design["intent"] = {
  text: "मुझे मेज़ के लिए एक कंट्रोलर चाहिए: चार बटन, आवाज़ के लिए एक नॉब और छोटी OLED स्क्रीन, 35 डॉलर से कम में।",
  language: "hi-IN",
  english: "I want a controller for my desk: four buttons, a knob for volume and a small OLED screen, for under 35 dollars.",
  channel: "voice",
};

export function costOf(d: Design): Design["manufacturing"]["costModel"] {
  const parts = d.components.reduce((s, c) => s + (SAMPLE_PRICES[c.partId] ?? 1), 0);
  const lines: Design["manufacturing"]["costModel"]["lines"] = [
    { id: "components", label: "Electronic parts", category: "components", unitUsd: parts, formula: "sum of synthetic sample prices" },
    { id: "pcb", label: "Circuit board", category: "pcb", unitUsd: Math.round(d.board.widthMm * d.board.heightMm * 0.0006 * 100) / 100, formula: "area × 0.0006 (sample rate)" },
    { id: "enclosure", label: "Printed case", category: "enclosure", unitUsd: Math.round((3 + d.mechanical.wallMm * 0.9) * 100) / 100, formula: "3 + wall × 0.9 (sample rate)" },
    { id: "assembly", label: "Hand assembly", category: "assembly", unitUsd: 4, formula: "flat sample rate" },
    { id: "packaging", label: "Packaging", category: "packaging", unitUsd: 1, formula: "flat sample rate" },
  ];
  return { id: "synthetic-sample", basis: "estimate", lines, unitUsd: Math.round(lines.reduce((s, l) => s + l.unitUsd, 0) * 100) / 100 };
}

export function applyOps(base: Design, ops: Operation[]): Design {
  const d = structuredClone(base);
  for (const o of ops) {
    switch (o.op) {
      case "set_panel": if (o.panel) d.board = panelBoard(d.board, o.panel); break;
      case "set_decal": d.mechanical.decal = o.decal ?? undefined; break;
      case "set_mechanical": {
        const { processId, ...patch } = o.patch;
        Object.assign(d.mechanical, patch);
        if (processId) d.mechanical.process.id = processId;
        break;
      }
      case "set_binding": {
        const b = d.firmware.bindings.find((x) => x.ref === o.ref && x.event === o.event);
        if (b) b.action = o.action; else d.firmware.bindings.push({ ref: o.ref, event: o.event, action: o.action });
        break;
      }
      case "set_label": { const c = d.components.find((x) => x.ref === o.ref); if (c) c.label = o.label; break; }
      case "set_display_title": if (d.firmware.display) d.firmware.display.title = o.title; break;
      case "rename_product": d.product.name = o.name; break;
      case "set_quantity": d.manufacturing.quantity = o.value; break;
      case "set_layout": d.board.layoutStyle = o.style; break;
      case "set_button_count": {
        const isSw = (r: string) => /^SW\d+$/.test(r);
        const proto = d.components.find((c) => isSw(c.ref));
        if (!proto) break;
        d.components = d.components.filter((c) => !isSw(c.ref));
        d.board.placements = d.board.placements.filter((p) => !isSw(p.ref));
        const old = base.components.filter((c) => isSw(c.ref));
        const perRow = Math.min(Math.max(o.value, 1), 6);
        d.board.widthMm = Math.max(96, 16 + perRow * 20);
        d.board.heightMm = o.value > 6 ? 104 : 84;
        for (let i = 0; i < o.value; i++) {
          const ref = `SW${i + 1}`;
          d.components.push({ ...proto, ref, label: old[i]?.label ?? `Key ${i + 1}` });
          const cx = 16 + (i % 6) * 20, cy = 68 + Math.floor(i / 6) * 20;
          d.board.placements.push({ ref, x: cx + 2.54, y: cy - 5.08, rotation: 0, side: "top" });
          if (!d.firmware.bindings.some((b) => b.ref === ref)) d.firmware.bindings.push({ ref, event: "press", action: { type: "none" } });
        }
        d.firmware.bindings = d.firmware.bindings.filter((b) => !isSw(b.ref) || d.components.some((c) => c.ref === b.ref));
        const { widthMm: w, heightMm: h } = d.board;
        d.board.mountingHoles = [[4, 4], [w - 4, 4], [4, h - 4], [w - 4, h - 4]].map(([x, y]) => ({ x: x!, y: y!, drillMm: 2.7, keepoutMm: 6 }));
        break;
      }
      case "set_display": if (o.partId === null) { d.components = d.components.filter((c) => c.ref !== d.firmware.display?.ref); delete d.firmware.display; } break;
      case "set_requirement_value": { const r = d.requirements.find((x) => x.id === o.requirementId); if (r?.metric) r.metric.value = o.value; break; }
    }
  }
  d.manufacturing.costModel = costOf(d);
  return d;
}
