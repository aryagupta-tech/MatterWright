"use client";
import type { Part } from "@matterwright/ir";
import { useDeferredValue, useEffect, useState } from "react";
import useSWR from "swr";
import { Shell } from "../../components/Shell";
import { Empty, Trouble } from "../../components/ui";
import { ApiFailure, call } from "../../lib/api";
import { day, listedPrice, plural } from "../../lib/format";
import { useSession } from "../../lib/hooks";
import { Datasheets } from "./Datasheets";
import s from "./parts.module.css";

const STATUS: Record<Part["status"], { label: string; means: string }> = {
  VERIFIED: { label: "Verified", means: "Every fact the design depends on is traced to a source document." },
  REVIEW_REQUIRED: { label: "Needs review", means: "At least one important fact still has to be confirmed by a person." },
  DRAFT: { label: "Draft", means: "Not used in designs yet." },
  DEPRECATED: { label: "Retired", means: "Kept for old projects only." },
};
const CATEGORY: Record<Part["category"], string> = { "mcu-module": "Controllers", switch: "Buttons", encoder: "Knobs you turn", display: "Screens", sensor: "Sensors", led: "Lights", resistor: "Resistors", capacitor: "Capacitors", connector: "Connectors", buzzer: "Buzzers", fastener: "Screws", diode: "Diodes", keycap: "Key caps", knob: "Knob tops", insert: "Inserts" };
const SOURCE: Record<Part["evidence"][number]["kind"], string> = { datasheet: "Datasheet", "product-page": "Product page", distributor: "Shop page", "reference-design": "Reference design", library: "KiCad library", standard: "Standard" };
const FACT: Record<string, string> = { pins: "Pins", supplyMinV: "Lowest supply voltage", supplyMaxV: "Highest supply voltage", currentTypMa: "Typical current", currentMaxMa: "Highest current", body: "Body size", courtyard: "Space on the board", panelOpening: "Opening in the case", panelZ: "Height under the case", edgeConnector: "Connector position", footprint: "Solder pads", i2cAddresses: "Bus addresses", forwardVoltageV: "Forward voltage", resistanceOhm: "Resistance", capacitanceF: "Capacitance", accessoryDiameter: "Diameter", hasI2cPullups: "Bus pull-ups", vihMinV: "Input high level", vihMinRatio: "Input high level", ioVoltage: "Signal voltage", outputs3v3MaxMa: "3.3 V output limit", electrical: "Electrical limits", mechanical: "Dimensions", kicad: "Board drawing", pricing: "Price", firmware: "Driver settings" };
const factName = (path: string) => { const last = path.split(".").at(-1)!; return FACT[last] ?? last.replace(/([A-Z])/g, " $1").replace(/^./, (c) => c.toUpperCase()).toLowerCase().replace(/^./, (c) => c.toUpperCase()); };
const HOW = { verified: "Read from the source", derived: "Worked out from the source", review_required: "Needs a person to confirm" } as const;

export default function Parts() {
  const { data: me } = useSession();
  const [q, setQ] = useState(""), [open, setOpen] = useState<string | null>(null);
  const query = useDeferredValue(useDebounced(q, 250));
  const list = useSWR<Part[], ApiFailure>(["parts", query, !!me], () => call((a) => a.parts(query)), { keepPreviousData: true, revalidateOnFocus: false });
  // Until the session has begun there is nothing to complain about.
  const waiting = list.error?.status === 401;
  const parts = list.data ?? [];
  const groups = [...new Set(parts.map((p) => p.category))].map((c) => ({ c, parts: parts.filter((p) => p.category === c) }));
  return (
    <Shell>
      <div className="page">
        <div className="page-head"><div><h1>Parts</h1><p>Every device is designed from these. Open one to see its sources.</p></div></div>
        <label className={s.search}><span className="sr">Search parts</span><input className="input" type="search" placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} /></label>
        {!waiting && <Trouble error={list.error} retry={() => void list.mutate()} />}
        {!list.data && (!list.error || waiting) && <div className="stack" role="status" aria-label="Loading parts">{[0, 1, 2, 3].map((i) => <div key={i} className="skeleton" style={{ height: 58 }} />)}</div>}
        {list.data && !parts.length && <Empty title="No part matches that">Try a simpler word, such as switch or screen.</Empty>}
        {groups.map((g) => (
          <section key={g.c} className={s.group} aria-labelledby={`c-${g.c}`}>
            <h2 id={`c-${g.c}`}>{CATEGORY[g.c]}</h2>
            <ul>{g.parts.map((p) => <Row key={p.id} p={p} open={open === p.id} toggle={() => setOpen(open === p.id ? null : p.id)} />)}</ul>
          </section>
        ))}
        <Datasheets parts={parts} />
      </div>
    </Shell>
  );
}

/** The list shows rupees alone. The shop's own currency is in the detail. */
const rupeesOnly = (x: Part["pricing"][number]) => listedPrice(x).replace(/ \(.*\)$/, "");

function Row({ p, open, toggle }: { p: Part; open: boolean; toggle: () => void }) {
  const price = p.pricing[0];
  const facts = Object.entries(p.provenance);
  const waiting = facts.filter(([, f]) => f.status === "review_required").length;
  return (
    <li>
      <button type="button" className={s.head} aria-expanded={open} onClick={toggle}>
        <span><strong>{p.name}</strong><br /><span className="muted small">{p.manufacturer} {p.mpn}</span></span>
        {p.status !== "VERIFIED" && <span className="tag tag-mark" title={STATUS[p.status].means}>{STATUS[p.status].label}</span>}
        <span className={s.price}>{price ? <>{rupeesOnly(price)}{price.basis === "estimate" && <span className="muted small"> estimate</span>}</> : <span className="muted small">No price</span>}</span>
      </button>
      {open && (
        <div className={s.detail}>
          <p>{p.description}</p>
          <p className="small"><strong>{STATUS[p.status].label}.</strong> {STATUS[p.status].means} {plural(facts.length, "traced fact")}{waiting > 0 && `, ${waiting} to confirm`}.</p>
          {p.notes.map((n) => <p key={n} className="muted small">{n}</p>)}
          <div className="scroll-x"><table className={s.facts}><caption className="sr">Facts and where they come from</caption><thead><tr><th>Fact</th><th>Where it comes from</th><th>How</th></tr></thead><tbody>{facts.map(([path, f]) => { const src = p.evidence.find((e) => e.id === f.evidence); return <tr key={path}><td>{factName(path)}</td><td>{src ? <a href={src.url} target="_blank" rel="noreferrer">{src.title}</a> : f.evidence}, {f.locator}{f.quote && <><br /><q className="muted small">{f.quote}</q></>}</td><td className="small">{HOW[f.status]}</td></tr>; })}</tbody></table></div>
          <div className={s.two}>
            <div><h3>Documents</h3><ul>{p.evidence.map((e) => <li key={e.id}><a href={e.url} target="_blank" rel="noreferrer">{e.title}</a><br /><span className="muted small">{SOURCE[e.kind]} from {e.publisher}, read {day(e.retrievedAt)}</span></li>)}</ul></div>
            <div><h3>Prices</h3>{p.pricing.length ? <ul>{p.pricing.map((x, i) => <li key={i}><a href={x.url} target="_blank" rel="noreferrer">{x.supplier}</a>, {x.currency} {x.unitPrice} for {x.quantity === 1 ? "one" : `each of ${x.quantity}`}<br /><span className="muted small">{x.basis === "listed" ? `Read from the shop on ${day(x.observedAt)}` : `Planning estimate from ${day(x.observedAt)}, not a shop price`}</span></li>)}</ul> : <p className="muted small">No price has been recorded.</p>}</div>
          </div>
        </div>
      )}
    </li>
  );
}
function useDebounced(v: string, ms: number) {
  const [x, set] = useState(v);
  useEffect(() => { const t = setTimeout(() => set(v), ms); return () => clearTimeout(t); }, [v, ms]);
  return x;
}
