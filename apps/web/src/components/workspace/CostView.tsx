"use client";
import { INR_PER_USD, day, plural, rupees } from "../../lib/format";
import { useState } from "react";
import { call } from "../../lib/api";
import { useAction } from "../../lib/hooks";
import { Trouble } from "../ui";
import { useWorkspace } from "./context";
import s from "./CostView.module.css";

const CATEGORY: Record<string, string> = { components: "Parts", pcb: "Circuit board", assembly: "Assembly", enclosure: "Case", finishing: "Finishing", testing: "Testing", nre: "One-time setup", packaging: "Packaging" };

export function CostView() {
  const { design: d, project, revision, mode, go, editable, setMakeTab } = useWorkspace();
  const [batch, setBatch] = useState<{ n: number; each: number } | null>(null);
  // Only a question about the price, so the design stays as it is.
  const ask = useAction(async (n: number) => {
    const p = await call((a) => a.propose(project.id, { operations: [{ op: "set_quantity", value: n }], expectedHead: revision.id }));
    setBatch({ n, each: p.deltas.unitCostUsd[1] });
    await call((a) => a.reject(p.id, revision.id));
  });
  const engineer = mode === "engineer";
  const model = d.manufacturing.costModel;
  const limit = d.requirements.find((r) => r.metric?.name === "unit_cost_usd" && r.metric.op !== ">=")?.metric?.value;
  const max = Math.max(...model.lines.map((l) => l.unitUsd), 0.01);
  const groups = Object.entries(Object.groupBy(model.lines, (l) => l.category)).map(([k, ls]) => ({ k, lines: [...ls!].sort((a, b) => b.unitUsd - a.unitUsd), total: ls!.reduce((t, l) => t + l.unitUsd, 0) })).sort((a, b) => b.total - a.total);
  // Slices too thin for a word are shown as one.
  const named = groups.filter((g) => g.total / model.unitUsd > 0.11), rest = groups.filter((g) => !named.includes(g));
  const bars = [...named.map((g) => ({ k: g.k, name: CATEGORY[g.k] ?? g.k, total: g.total })), ...(rest.length ? [{ k: "rest", name: rest.length === 1 ? CATEGORY[rest[0]!.k] ?? "Other" : "Other", total: rest.reduce((t, g) => t + g.total, 0) }] : [])];
  // A part nobody has a price for is priced at zero, so the page has to say it is missing.
  const unpriced = model.lines.filter((l) => l.id.startsWith("part:") && l.unitUsd === 0);
  const amount = (l: (typeof model.lines)[number]) => unpriced.includes(l) ? "No price" : rupees(l.unitUsd);
  const left = limit !== undefined ? limit - model.unitUsd : null;
  const top = Math.max(model.unitUsd, limit ?? 0) * 1.05 || 1, x = (v: number) => (v / top) * 100;
  const dates = Object.values(d.parts).flatMap((p) => p.pricing.filter((q) => q.basis === "listed").map((q) => q.observedAt)).sort();
  const need = new Map<string, number>();
  for (const c of d.components) need.set(c.partId, (need.get(c.partId) ?? 0) + 1);
  for (const a of d.accessories) need.set(a.partId, (need.get(a.partId) ?? 0) + a.quantity);
  return (
    <div className={s.cost}>
      <header>
        <h2>{rupees(model.unitUsd)}</h2>
        <p>Estimate for one device, parts and making{d.manufacturing.quantity > 1 ? `, when you make ${d.manufacturing.quantity}` : ""}. Not a quote. Shipping, tax, import duty and your own time are extra.</p>
        {unpriced.length > 0 && <p>Not in this price: {unpriced.map((l) => l.label.replace(/ × 1$/, "")).join(", ")}. We found no shop price for {unpriced.length === 1 ? "it" : "them"}.</p>}
        <div className={s.scale} role="img" aria-label={limit !== undefined ? `${rupees(model.unitUsd)} of a ${rupees(limit)} limit` : rupees(model.unitUsd)}>
          <div className={s.fill} style={{ width: `${x(model.unitUsd)}%` }}>{bars.map((g) => <i key={g.k} style={{ flexGrow: g.total }} title={`${g.name} ${rupees(g.total)}`}><span>{g.total / model.unitUsd > 0.07 ? g.name : ""}</span></i>)}</div>
          {limit !== undefined && <div className={s.limit} style={{ left: `${x(limit)}%` }}><span className="dim">Your limit, {rupees(limit)}</span></div>}
        </div>
        {left !== null && (engineer || left < 0) && <p className={left < 0 ? s.over : "muted"}>{left >= 0 ? `${rupees(left)} under your limit.` : `${rupees(-left)} over your limit.`}</p>}
      </header>
      <div className="row wrap">
        {editable && [1, 10, 100].filter((q) => q !== d.manufacturing.quantity).map((q) => <button key={q} type="button" className="btn" disabled={ask.busy} onClick={() => void ask.run(q)}>What if I make {q}?</button>)}
        {engineer && <button type="button" className="btn" onClick={() => { setMakeTab("order"); go("make"); }}>Have it made</button>}
      </div>
      <Trouble error={ask.error} />
      {batch && <p role="status"><strong>{rupees(batch.each)} each</strong> if you make {batch.n}, {rupees(batch.each * batch.n)} for all of them.</p>}
      <details className="fold" open={engineer}><summary>What each thing costs</summary>
      <table className={s.table}>
        <thead><tr><th scope="col">Item</th><th scope="col" className={s.barCell}><span className="sr">Share</span></th><th scope="col" className={s.num}>For one</th></tr></thead>
        {groups.map((g) => g.lines.length === 1 && !engineer ? <tbody key={g.k}><tr><td>{g.lines[0]!.label}</td><td className={s.barCell}><i style={{ width: `${(g.total / max) * 100}%` }} /></td><td className={s.num}>{rupees(g.total)}</td></tr></tbody> : (
          <tbody key={g.k}>
            <tr className={s.group}><th scope="rowgroup" colSpan={2}>{CATEGORY[g.k] ?? g.k}</th><td className={s.num}>{rupees(g.total)}</td></tr>
            {g.lines.map((l) => <tr key={l.id}><td>{l.label}{engineer && <span className={s.formula}>{l.formula}</span>}</td><td className={s.barCell}><i style={{ width: `${(l.unitUsd / max) * 100}%` }} /></td><td className={s.num}>{amount(l)}</td></tr>)}
          </tbody>
        ))}
      </table></details>
      <details className="fold" open={engineer}><summary>Parts to buy, {plural(need.size, "kind")}</summary>
        <div className="scroll-x"><table className={s.table}>
          <thead><tr><th scope="col">Part</th><th scope="col">Made by</th><th scope="col">Part number</th><th scope="col" className={s.num}>Needed</th><th scope="col">Price seen</th></tr></thead>
          <tbody>{[...need].map(([id, n]) => { const p = d.parts[id]; const q = p?.pricing[0]; return <tr key={id}><td>{p?.name ?? id}</td><td>{p?.manufacturer}</td><td>{p?.mpn}</td><td className={s.num}>{n}</td><td>{q ? <><a href={q.url} target="_blank" rel="noreferrer noopener">{q.supplier}</a>, {day(q.observedAt)}{q.basis === "estimate" ? ", estimate" : ""}</> : <span className="muted">No price recorded</span>}</td></tr>; })}</tbody>
        </table></div>
        <p className="muted small" style={{ marginTop: 12 }}>{dates.length ? `Shop prices were read between ${day(dates[0]!)} and ${day(dates.at(-1)!)} and can change. ` : ""}Prices listed in dollars or euros are converted at a planning rate of ₹{INR_PER_USD} to the dollar, not a live rate.{d.accessories.some((a) => d.parts[a.partId]?.category === "knob") && " Pictures show the knob in your accent colour; the one listed here may be another colour."}</p>
      </details>
    </div>
  );
}
