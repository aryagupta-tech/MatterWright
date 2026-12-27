import { INR_PER_USD, rupees, type Design, type Part } from "@matterwright/ir";

type Line = Design["manufacturing"]["costModel"]["lines"][number];

/**
 * Planning cost model. Component lines use prices read from supplier pages
 * (with date and URL in the catalog). Everything else is a stated formula.
 * Nothing here is a quote.
 */
export const RATES = {
  inrPerUsd: INR_PER_USD,
  eurPerUsd: 0.92,
  pcbSetupUsd: 4, pcbBatchMin: 5, pcbPerCm2Usd: 0.03,
  plasticUsdPerCm3: 0.035, plasticSetupUsd: 0.5, shellThicknessFactor: 1.35,
  smallPartsUsd: 0.1,
} as const;

/**
 * Cheapest way to buy `needed` pieces from listed prices. When a supplier only
 * sells from 10 pieces, the build pays for 10: a pack price is not a price for one.
 */
export function purchase(part: Part, needed: number): { usd: number; buy: number; note: string } | null {
  const toUsd = (p: Part["pricing"][number]) => (p.currency === "INR" ? p.unitPrice / RATES.inrPerUsd : p.currency === "EUR" ? p.unitPrice / RATES.eurPerUsd : p.unitPrice);
  const options = part.pricing.filter((p) => p.basis === "listed").map((p) => { const buy = Math.max(needed, p.quantity); return { usd: toUsd(p) * buy, buy, note: `${p.supplier}, ${p.currency} ${p.unitPrice} each from ${p.quantity}, seen ${p.observedAt.slice(0, 10)}` }; });
  return options.length ? options.reduce((x, y) => (y.usd < x.usd ? y : x)) : null;
}

export function costModel(d: Pick<Design, "components" | "accessories" | "parts" | "board" | "mechanical">, quantity: number): { model: Design["manufacturing"]["costModel"]; unpriced: string[] } {
  const counts = new Map<string, number>();
  for (const c of d.components) counts.set(c.partId, (counts.get(c.partId) ?? 0) + 1);
  for (const a of d.accessories) counts.set(a.partId, (counts.get(a.partId) ?? 0) + a.quantity);
  const lines: Line[] = [];
  const unpriced: string[] = [];
  for (const [id, n] of [...counts].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const part = d.parts[id]!;
    const need = n * quantity, order = purchase(part, need);
    if (!order) { unpriced.push(id); lines.push({ id: `part:${id}`, label: `${part.name} × ${n}`, category: "components", unitUsd: 0, formula: "No listed price was found, so this part is not in the total" }); continue; }
    lines.push({ id: `part:${id}`, label: `${part.name} × ${n}`, category: "components", unitUsd: cents(order.usd / quantity), formula: `Buy ${order.buy}${order.buy > need ? ` (${need} needed, smallest quantity sold)` : ""} for ${rupees(order.usd)}${quantity > 1 ? ` ÷ ${quantity} units` : ""} (${order.note})` });
  }
  const area = (d.board.widthMm * d.board.heightMm) / 100;
  const boards = Math.max(RATES.pcbBatchMin, quantity);
  lines.push({ id: "pcb", label: "Bare circuit board", category: "pcb", unitUsd: cents((RATES.pcbSetupUsd + boards * area * RATES.pcbPerCm2Usd) / boards), formula: `(${rupees(RATES.pcbSetupUsd)} setup + ${boards} boards × ${area.toFixed(1)} cm² × ${rupees(RATES.pcbPerCm2Usd)}) ÷ ${boards}; planning formula` });
  const w = d.board.widthMm / 10 + 1, h = d.board.heightMm / 10 + 1, z = 2.2, t = d.mechanical.wallMm / 10;
  const cm3 = (2 * w * h + 2 * (w + h) * z) * t * RATES.shellThicknessFactor;
  lines.push({ id: "enclosure", label: "Printed enclosure material", category: "enclosure", unitUsd: cents(RATES.plasticSetupUsd + cm3 * RATES.plasticUsdPerCm3), formula: `${rupees(RATES.plasticSetupUsd)} + ${cm3.toFixed(0)} cm³ × ${rupees(RATES.plasticUsdPerCm3)}; planning formula, ${d.mechanical.keyPlate && !d.mechanical.process.id.startsWith("fdm") ? "own printer rate; a print service sets its own price, which is higher" : "own printer, no labour"}` });
  const plate = d.mechanical.keyPlate;
  if (plate) {
    const v = (plate.w * plate.h * plate.thicknessMm) / 1000;
    lines.push({ id: "key-plate", label: "Printed key plate material", category: "enclosure", unitUsd: cents(v * RATES.plasticUsdPerCm3), formula: `${v.toFixed(0)} cm³ × ${rupees(RATES.plasticUsdPerCm3)}, openings not subtracted; planning formula` });
  }
  return { model: { id: "mw-planning@1", basis: "estimate", lines, unitUsd: cents(lines.reduce((s, l) => s + l.unitUsd, 0)) }, unpriced };
}

const cents = (v: number) => Math.round(v * 100) / 100;
