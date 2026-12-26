import type { Design, Part } from "@matterwright/ir";

type Line = Design["manufacturing"]["costModel"]["lines"][number];

/**
 * Planning cost model. Component lines use prices read from supplier pages
 * (with date and URL in the catalog). Everything else is a stated formula.
 * Nothing here is a quote.
 */
export const RATES = {
  inrPerUsd: 88,
  eurPerUsd: 0.92,
  pcbSetupUsd: 4, pcbBatchMin: 5, pcbPerCm2Usd: 0.03,
  plasticUsdPerCm3: 0.035, plasticSetupUsd: 0.5, shellThicknessFactor: 1.35,
  smallPartsUsd: 0.1,
} as const;

/** Best listed unit price at or below the needed quantity break, in USD. */
export function unitPriceUsd(part: Part, quantity: number): { usd: number; note: string } | null {
  const usable = part.pricing.filter((p) => p.basis === "listed" && p.quantity <= Math.max(1, quantity));
  if (!usable.length) return null;
  const toUsd = (p: (typeof usable)[number]) => (p.currency === "INR" ? p.unitPrice / RATES.inrPerUsd : p.currency === "EUR" ? p.unitPrice / RATES.eurPerUsd : p.unitPrice);
  const best = usable.reduce((a, b) => (toUsd(b) < toUsd(a) ? b : a));
  return { usd: toUsd(best), note: `${best.supplier}, ${best.currency} ${best.unitPrice} at ${best.quantity}+, ${best.observedAt.slice(0, 10)}` };
}

export function costModel(d: Pick<Design, "components" | "accessories" | "parts" | "board" | "mechanical">, quantity: number): { model: Design["manufacturing"]["costModel"]; unpriced: string[] } {
  const counts = new Map<string, number>();
  for (const c of d.components) counts.set(c.partId, (counts.get(c.partId) ?? 0) + 1);
  for (const a of d.accessories) counts.set(a.partId, (counts.get(a.partId) ?? 0) + a.quantity);
  const lines: Line[] = [];
  const unpriced: string[] = [];
  for (const [id, n] of [...counts].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const part = d.parts[id]!;
    const price = unitPriceUsd(part, n * quantity);
    if (!price) { unpriced.push(id); continue; }
    lines.push({ id: `part:${id}`, label: `${part.name} × ${n}`, category: "components", unitUsd: cents(price.usd * n), formula: `${n} × ${price.usd.toFixed(3)} (${price.note})` });
  }
  const area = (d.board.widthMm * d.board.heightMm) / 100;
  const boards = Math.max(RATES.pcbBatchMin, quantity);
  lines.push({ id: "pcb", label: "Bare circuit board", category: "pcb", unitUsd: cents((RATES.pcbSetupUsd + boards * area * RATES.pcbPerCm2Usd) / boards), formula: `(${RATES.pcbSetupUsd} setup + ${boards} boards × ${area.toFixed(1)} cm² × ${RATES.pcbPerCm2Usd}) ÷ ${boards}; planning formula` });
  const w = d.board.widthMm / 10 + 1, h = d.board.heightMm / 10 + 1, z = 2.2, t = d.mechanical.wallMm / 10;
  const cm3 = (2 * w * h + 2 * (w + h) * z) * t * RATES.shellThicknessFactor;
  lines.push({ id: "enclosure", label: "Printed enclosure material", category: "enclosure", unitUsd: cents(RATES.plasticSetupUsd + cm3 * RATES.plasticUsdPerCm3), formula: `${RATES.plasticSetupUsd} + ${cm3.toFixed(0)} cm³ × ${RATES.plasticUsdPerCm3}; planning formula, own printer, no labour` });
  return { model: { id: "mw-planning@1", basis: "estimate", lines, unitUsd: cents(lines.reduce((s, l) => s + l.unitUsd, 0)) }, unpriced };
}

const cents = (v: number) => Math.round(v * 100) / 100;
