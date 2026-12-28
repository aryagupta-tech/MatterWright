import type { Part, PartPin, Placement } from "@matterwright/ir";
import { rotate } from "./geometry.ts";

export interface SignalRequest { role: string; near: string }
export interface PinPlan { i2c: { instance: 0 | 1; sda: PartPin; scl: PartPin } | null; pins: { role: string; pin: PartPin }[] }

/** GPIO allocation: I2C pair first (function-constrained), then nearest-pin assignment improved by pairwise swaps. */
export function allocatePins(mcu: Part, needI2c: boolean, signals: SignalRequest[], placements: Placement[]): PinPlan | { shortBy: number } {
  const gpio = mcu.pins.filter((p) => p.gpio !== undefined && p.type === "io" && !p.functions.includes("RESERVED"));
  let i2c: PinPlan["i2c"] = null;
  if (needI2c) {
    // Prefer pins without other special roles, highest GPIO first, so the low pins stay free for controls.
    outer: for (const instance of [0, 1] as const) {
      for (const sda of [...gpio].reverse()) {
        if (!sda.functions.includes(`I2C${instance}_SDA`)) continue;
        const scl = gpio.find((p) => p.functions.includes(`I2C${instance}_SCL`) && p.gpio === sda.gpio! + 1);
        if (scl) { i2c = { instance, sda, scl }; break outer; }
      }
    }
    if (!i2c) return { shortBy: 2 };
  }
  const free = gpio.filter((p) => p !== i2c?.sda && p !== i2c?.scl);
  if (free.length < signals.length) return { shortBy: signals.length - free.length };

  const at = new Map(placements.map((p) => [p.ref, p]));
  // Two pin rows along the module's long sides; pad order is known from the numbering even without pad coordinates.
  const half = mcu.pins.length / 2;
  const body = mcu.mechanical!.body, m = at.get(placements.find((p) => p.ref === "U1") ? "U1" : placements[0]!.ref)!;
  const padXY = (p: PartPin) => {
    const n = Number(p.number), rows = mcu.mechanical!.headerRows;
    if (rows) {
      const left = n <= rows.perRow, k = left ? n - 1 : 2 * rows.perRow - n;
      return { x: m.x + (left ? -rows.x : rows.x), y: m.y + rows.y + k * rows.pitch };
    }
    const left = n <= half;
    const t = left ? (n - 0.5) / half : (mcu.pins.length - n + 0.5) / half;
    const at = { x: body.x + (left ? -1 : 1) * (body.w / 2), y: body.y - body.h / 2 + t * body.h };
    const r = m.rotation ? rotate(at.x, at.y, m.rotation) : at;
    return { x: m.x + r.x, y: m.y + r.y };
  };
  const cost = (pin: PartPin, s: SignalRequest) => {
    const a = padXY(pin), b = at.get(s.near)!;
    return Math.hypot(a.x - b.x, a.y - b.y);
  };
  const assigned: PartPin[] = [];
  for (const s of signals) {
    const pick = free.filter((p) => !assigned.includes(p)).sort((a, b) => cost(a, s) - cost(b, s) || a.gpio! - b.gpio!)[0]!;
    assigned.push(pick);
  }
  for (let improved = true, guard = 0; improved && guard < 50; guard++) {
    improved = false;
    for (let i = 0; i < signals.length; i++) for (let j = i + 1; j < signals.length; j++) {
      const now = cost(assigned[i]!, signals[i]!) + cost(assigned[j]!, signals[j]!);
      const swapped = cost(assigned[j]!, signals[i]!) + cost(assigned[i]!, signals[j]!);
      if (swapped < now - 1e-6) { [assigned[i], assigned[j]] = [assigned[j]!, assigned[i]!]; improved = true; }
    }
  }
  return { i2c, pins: signals.map((s, i) => ({ role: s.role, pin: assigned[i]! })) };
}

export const gpioCount = (mcu: Part): number => mcu.pins.filter((p) => p.gpio !== undefined && p.type === "io" && !p.functions.includes("RESERVED")).length;
