"use client";
import type { Design, Operation } from "@matterwright/ir";
import useSWR from "swr";
import { call } from "../../lib/api";
import { listedPrice, day, mm, plural } from "../../lib/format";
import { sketchSize } from "../../lib/geometry";
import { actionLabel, BLOCK_THING, FINISH, PROCESS, STYLE } from "../../lib/words";
import { Icon } from "../icons";
import { Segmented, Slider, Spinner, Stepper, Trouble } from "../ui";
import { BuildList } from "./BuildList";
import { useWorkspace } from "./context";
import { ProposalPanel } from "./Proposal";
import s from "./Inspector.module.css";

export function Inspector() {
  const w = useWorkspace();
  if (w.proposal) return <ProposalPanel proposal={w.proposal} />;
  return (
    <div className={s.inspector}>
      <div className={s.scroll}>
        {w.selected ? <PartPanel ref_={w.selected} /> : w.revision.status === "building" ? <BuildList /> : <>{w.revision.level !== "DRAFT" && !w.draft.length && <Ready />}<Controls /></>}
      </div>
      <DraftBar />
    </div>
  );
}

/** The build is over: say so, and say what to do with it. */
function Ready() {
  const w = useWorkspace();
  return (
    <section className={s.ready} aria-label="Design ready">
      <p><strong>Your design is ready.</strong> Every required check passed.</p>
      <div className="row"><button type="button" className="btn btn-main grow" onClick={() => w.go("try")}>Try it</button><button type="button" className="btn grow" onClick={() => w.go("make")}>Get the files</button></div>
    </section>
  );
}

/** Edits collect here and nothing happens until their effect has been seen. */
export function DraftBar() {
  const w = useWorkspace();
  if (!w.draft.length && !w.error) return null;
  return (
    <div className={s.draft}>
      <Trouble error={w.error} />
      {w.draft.length > 0 && <div className="row"><button type="button" className="btn" disabled={!!w.busy} onClick={() => { w.clearDraft(); w.clearError(); }}>Clear changes</button><button type="button" className="btn btn-main grow" disabled={!!w.busy} onClick={() => void w.preview()}>{w.busy === "preview" ? <><Spinner /> Working it out</> : `See the effect of ${plural(w.draft.length, "change")}`}</button></div>}
    </div>
  );
}

const count = (d: Design, category: string) => d.components.filter((c) => d.parts[c.partId]?.category === category).length;
const find = <K extends Operation["op"]>(draft: Operation[], op: K) => draft.find((o): o is Extract<Operation, { op: K }> => o.op === op);

export const PALETTES: { name: string; color: Design["mechanical"]["color"] }[] = [
  { name: "Chalk and coral", color: { body: "#e9e5da", base: "#2a2b2e", accent: "#e4572e" } },
  { name: "Slate and yellow", color: { body: "#4a5661", base: "#20262b", accent: "#ffc21a" } },
  { name: "Fog and ink", color: { body: "#cfd8dc", base: "#1c2f42", accent: "#2f7fb8" } },
  { name: "Leaf and sand", color: { body: "#6c8f74", base: "#2c3a30", accent: "#f0d9a4" } },
  { name: "Brick and cream", color: { body: "#a5523d", base: "#33211d", accent: "#f3e6cf" } },
  { name: "All black", color: { body: "#25282b", base: "#17191b", accent: "#d9dcde" } },
];

function Controls() {
  const w = useWorkspace(), d = w.design, m = w.shown.mechanical, off = !w.editable;
  const displays = useSWR(["displays"], () => call((a) => a.parts("")).then((ps) => ps.filter((p) => p.category === "display" && p.status !== "DEPRECATED")), { revalidateOnFocus: false });
  const buttons = find(w.draft, "set_button_count")?.value ?? count(d, "switch");
  const knobs = find(w.draft, "set_encoder_count")?.value ?? count(d, "encoder");
  const lights = find(w.draft, "set_led_count")?.value ?? count(d, "led");
  const layout = find(w.draft, "set_layout")?.style ?? d.board.layoutStyle;
  const nowDisplay = d.components.map((c) => d.parts[c.partId]).find((p) => p?.category === "display")?.id ?? null;
  const pending = find(w.draft, "set_display");
  const display = pending ? pending.partId : nowDisplay;
  const sensor = find(w.draft, "set_env_sensor")?.present ?? count(d, "sensor") > 0;
  const options = [...(displays.data ?? []), ...Object.values(d.parts).filter((p) => p.category === "display" && !(displays.data ?? []).some((x) => x.id === p.id))];
  const thinnest = Math.max(1.2, m.process.minWallMm);
  const maxRadius = Math.min(20, Math.floor(Math.min(sketchSize(d).w, sketchSize(d).d) / 3));
  const process = find(w.draft, "set_mechanical")?.patch.processId ?? m.process.id;
  return (
    <div className={s.controls}>
      <section>
        <h3>Controls</h3>
        <Stepper label="Buttons" value={buttons} min={0} max={12} disabled={off} onChange={(value) => w.edit({ op: "set_button_count", value })} />
        <Stepper label="Knobs" value={knobs} min={0} max={2} disabled={off} onChange={(value) => w.edit({ op: "set_encoder_count", value })} />
        <Stepper label="Lights" value={lights} min={0} max={6} disabled={off} onChange={(value) => w.edit({ op: "set_led_count", value })} />
        <label className={s.line}><span>Screen</span>
          <select className="input" value={display ?? ""} disabled={off} onChange={(e) => w.edit({ op: "set_display", partId: e.target.value || null })}><option value="">No screen</option>{options.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
        </label>
        <label className={s.check}><input type="checkbox" checked={sensor} disabled={off} onChange={(e) => w.edit({ op: "set_env_sensor", present: e.target.checked })} /> Measure temperature and humidity</label>
        <div className={s.line}><span>Layout</span><Segmented label="Layout" value={layout} disabled={off} onChange={(style) => w.edit({ op: "set_layout", style })} options={[{ value: "wide", label: "Wide" }, { value: "compact", label: "Compact" }]} /></div>
      </section>
      <section>
        <h3>Case</h3>
        <div className={s.line}><span>Style</span><Segmented label="Case style" value={m.style} disabled={off} onChange={(style) => w.editCase({ style })} options={(Object.keys(STYLE) as (keyof typeof STYLE)[]).map((k) => ({ value: k, label: STYLE[k] }))} /></div>
        <Slider label="Corner radius" value={m.cornerRadiusMm} min={0.5} max={maxRadius} step={0.5} unit="mm" disabled={off} onChange={(cornerRadiusMm) => w.editCase({ cornerRadiusMm })} />
        <Slider label="Wall thickness" value={m.wallMm} min={thinnest} max={5} step={0.1} unit="mm" disabled={off} onChange={(wallMm) => w.editCase({ wallMm })} />
        <Slider label="Tilt toward you" value={m.tiltDeg} min={0} max={15} step={0.5} format={(v) => `${v}°`} disabled={off} onChange={(tiltDeg) => w.editCase({ tiltDeg })} />
        <label className={s.line}><span>Made by</span><select className="input" value={process} disabled={off} onChange={(e) => w.editCase({ processId: e.target.value as keyof typeof PROCESS })}>{(Object.keys(PROCESS) as (keyof typeof PROCESS)[]).map((k) => <option key={k} value={k}>{PROCESS[k].label}</option>)}</select></label>
        <p className="hint">{PROCESS[process].note}. Thinnest safe wall: {mm(thinnest)} mm.</p>
      </section>
      <section>
        <h3>Colour and finish</h3>
        <div className={s.palettes} role="radiogroup" aria-label="Colour set">
          {PALETTES.map((p) => { const on = JSON.stringify(p.color) === JSON.stringify(m.color); return <button key={p.name} type="button" role="radio" aria-checked={on} aria-label={p.name} title={p.name} disabled={off} onClick={() => w.editCase({ color: p.color })}><i style={{ background: p.color.body }} /><i style={{ background: p.color.base }} /><i style={{ background: p.color.accent }} /></button>; })}
        </div>
        <div className={s.wells}>{(["body", "base", "accent"] as const).map((k) => <label key={k}><input type="color" value={m.color[k]} disabled={off} onChange={(e) => w.editCase({ color: { ...m.color, [k]: e.target.value } })} />{{ body: "Top", base: "Base", accent: "Accent" }[k]}</label>)}</div>
        <div className={s.line}><span>Finish</span><Segmented label="Finish" value={m.finish} disabled={off} onChange={(finish) => w.editCase({ finish })} options={(Object.keys(FINISH) as (keyof typeof FINISH)[]).map((k) => ({ value: k, label: FINISH[k] }))} /></div>
      </section>
      <p className="hint">Click any part of the device to see what it is and where its data came from.</p>
    </div>
  );
}

const FACT: Record<string, string> = { pins: "Connections", "mechanical.body": "Size", "kicad.footprint": "Board outline", "mechanical.panelOpening": "Opening in the case", "mechanical.edgeConnector": "Connector position", electrical: "Electrical limits", mechanical: "Size", "electrical.supplyMinV": "Lowest supply voltage", "electrical.supplyMaxV": "Highest supply voltage", "electrical.currentMaxMa": "Highest current", "electrical.i2cAddresses": "Bus address" };
const factName = (p: string) => FACT[p] ?? p.split(".").at(-1)!.replace(/([A-Z])/g, " $1").toLowerCase().replace(/^./, (c) => c.toUpperCase());
const CATALOG = { VERIFIED: "Data confirmed", REVIEW_REQUIRED: "Data still needs review", DRAFT: "Draft entry", DEPRECATED: "No longer recommended" } as const;

function PartPanel({ ref_ }: { ref_: string }) {
  const w = useWorkspace(), d = w.design;
  const c = d.components.find((x) => x.ref === ref_);
  const part = c && d.parts[c.partId];
  const back = <button type="button" className={`btn btn-quiet btn-sm ${s.back}`} onClick={() => w.select(null)}><Icon name="left" /> All controls</button>;
  if (ref_ === "pcb") return (
    <div className={s.part}>{back}<h2>Circuit board</h2><p>Holds every part and connects them with copper.</p>
      <dl className={s.facts}><div><dt>Size</dt><dd>{mm(d.board.widthMm)} × {mm(d.board.heightMm)} mm</dd></div><div><dt>Thickness</dt><dd>{mm(d.board.thicknessMm)} mm</dd></div><div><dt>Copper layers</dt><dd>{d.board.layers}</dd></div><div><dt>Rules used</dt><dd>{d.board.ruleProfile.name}</dd></div></dl>
      <button type="button" className="btn" onClick={() => w.go("electronics")}>See the board drawing</button></div>
  );
  if (!c || !part) return <div className={s.part}>{back}<p>There is nothing recorded for this piece.</p></div>;
  const block = d.architecture.blocks.find((b) => b.refs.includes(ref_) || b.id === c.block);
  const why = d.requirements.filter((r) => block?.satisfies.includes(r.id));
  const label = find(w.draft.filter((o) => o.op === "set_label" && o.ref === ref_), "set_label")?.label ?? c.label;
  const binds = d.firmware.bindings.filter((b) => b.ref === ref_);
  const evidence = w.revision.evidence.filter((e) => e.findings.some((f) => f.refs.includes(ref_)));
  return (
    <div className={s.part}>
      {back}
      <div><h2>{label ?? part.name}</h2><p className="muted">{part.description || BLOCK_THING[block?.kind ?? ""]}</p></div>
      {why.length > 0 && <p className="small">Here because you asked for: {why.map((r) => r.statement.toLowerCase()).join("; ")}.</p>}
      {binds.length > 0 && <div><ul className={s.binds}>{binds.map((b) => <li key={b.event}><span className="muted">{{ press: "Press", cw: "Turn right", ccw: "Turn left" }[b.event]}</span><strong>{actionLabel(b.action)}</strong></li>)}</ul><button type="button" className="link small" onClick={() => w.go("keys")}>Change what it does</button></div>}
      <dl className={s.facts}>
        <div><dt>Part</dt><dd>{part.name}</dd></div>
        <div><dt>Made by</dt><dd>{part.manufacturer}</dd></div>
        <div><dt>Part number</dt><dd>{part.mpn}</dd></div>
        <div><dt>Part data</dt><dd>{CATALOG[part.status]}</dd></div>
        {w.mode === "engineer" && <><div><dt>Reference</dt><dd>{c.ref}, {c.value}</dd></div>{part.kicad && <div><dt>Footprint</dt><dd className="mono">{part.kicad.footprint}</dd></div>}</>}
      </dl>
      <div><h3>Price</h3>
        {part.pricing.length ? <ul className={s.prices}>{part.pricing.map((p, i) => <li key={i}><strong>{listedPrice(p)}</strong><span><a href={p.url} target="_blank" rel="noreferrer noopener">{p.supplier}</a><br /><span className="muted small">{p.basis === "listed" ? "Listed" : "Estimate"} for {p.quantity}+, {day(p.observedAt)}</span></span></li>)}</ul> : <p className="muted small">No price has been recorded for this part.</p>}
      </div>
      <div><h3>Where the data came from</h3>
        <ul className={s.sources}>{part.evidence.map((e) => <li key={e.id}><a href={e.url} target="_blank" rel="noreferrer noopener">{e.title}</a><span className="muted small">{e.publisher}{e.revision !== "unstated" ? `, ${e.revision}` : ""}. Read {day(e.retrievedAt)}</span></li>)}</ul>
        <ul className={s.prov}>{Object.entries(part.provenance).slice(0, w.mode === "engineer" ? 60 : 5).map(([path, f]) => <li key={path}><span>{w.mode === "engineer" ? <code>{path}</code> : factName(path)}</span><span className="muted small">{f.status === "verified" ? f.locator : f.status === "derived" ? `Worked out, ${f.locator}` : "Not confirmed yet"}</span></li>)}</ul>
      </div>
      {evidence.length > 0 && <div><h3>Notes from the checks</h3><ul className={s.sources}>{evidence.flatMap((e) => e.findings.filter((f) => f.refs.includes(ref_)).map((f, i) => <li key={e.id + i}>{f.message}</li>))}</ul></div>}
    </div>
  );
}
