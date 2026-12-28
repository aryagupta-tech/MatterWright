"use client";
import type { ArtifactView, OrderStatus, OrderView, PrototypeView, QuoteView, TestProcedure } from "@matterwright/ir";
import { useState } from "react";
import useSWR, { mutate } from "swr";
import { call } from "../../lib/api";
import { INR_PER_USD, bytes, day, plural, rupees, when } from "../../lib/format";
import { useAction, useMe } from "../../lib/hooks";
import type { BenchNote } from "../../lib/types";
import { useRecorder } from "../../lib/voice";
import { LEVEL, LEVELS, ORDER } from "../../lib/words";
import { Icon } from "../icons";
import { Notice, Segmented, Sheet, Spinner, StatusMark, Trouble } from "../ui";
import { RecordingLine, TalkButton } from "../Voice";
import { useWorkspace } from "./context";
import s from "./MakeView.module.css";

/** From a checked design to a real object: build one, measure it, then have more made. */
export function MakeView() {
  const { revision, makeTab: tab, setMakeTab: setTab, go } = useWorkspace();
  const approved = LEVELS.indexOf(revision.gate.level) >= LEVELS.indexOf("PROTOTYPE_APPROVED");
  return (
    <div className={s.make}>
      <Segmented label="Make" value={tab} onChange={setTab} options={[{ value: "files", label: "Files" }, { value: "test", label: "Test one" }, { value: "order", label: "Have it made" }]} />
      {!approved && <Notice tone="mark"><p>{revision.gate.level === "DRAFT"
        ? <>{revision.status === "building" ? "Checks are still running. Do not build this yet." : LEVEL.DRAFT.means}</>
        : <>A qualified reviewer must approve this version before one is built or ordered.</>} <button type="button" className="link" onClick={() => go("checks")}>{revision.gate.level === "DRAFT" ? "See what is missing" : "See the checks"}</button></p></Notice>}
      {tab === "files" && <Files />}
      {tab === "test" && <Lab approved={approved} />}
      {tab === "order" && <Orders approved={approved} />}
    </div>
  );
}

const GROUPS: { title: string; what: string; match: RegExp }[] = [
  { title: "Print the case", what: "Open these in your slicer, or send them to a print shop.", match: /\.stl$|\.3mf$/i },
  { title: "Circuit board files", what: "Fabrication files for review before ordering.", match: /fabrication|gerber|drill/i },
  { title: "Buy and place the parts", what: "What to buy, and where each part goes.", match: /bom|placement/i },
  { title: "Put the firmware on it", what: "Hold the button on the controller while you plug it in, then copy this file to the drive that appears.", match: /\.uf2$/i },
  { title: "Change it yourself", what: "Editable originals for CAD and KiCad.", match: /\.step$|kicad|\.pdf$|source|manifest/i },
];
function Files() {
  const { revision, mode } = useWorkspace();
  const all = revision.artifacts.findLast((a) => /engineering-package/i.test(a.name));
  const left = new Set(revision.artifacts.filter((a) => !/engineering-package/i.test(a.name)));
  const groups = GROUPS.map((g) => { const files = [...left].filter((a) => g.match.test(a.name) || (g.match.test(a.kind) && !/\.(json|log|svg)$/.test(a.name))); files.forEach((f) => left.delete(f)); return { ...g, files: files.filter((f, i) => files.findLastIndex((x) => x.name === f.name) === i) }; }).filter((g) => g.files.length);
  const list = groups.length ? <ul className={s.files}>{groups.map((g) => <li key={g.title}><div><h3>{g.title}</h3><p className="muted small">{g.what}</p></div><FileLinks files={g.files} /></li>)}</ul>
    : <p className={s.none}>{revision.status === "building" ? "Files appear here as each step finishes." : "This version has no files to make it from. The build did not get that far."}</p>;
  return (
    <section>
      {all && <div className={s.all}><a className="btn btn-main" href={all.url} download={all.name}><Icon name="download" /> Download everything</a><span className="muted small">Zip, {bytes(all.size)}</span><a className="btn" href={`/api/v1/revisions/${revision.id}/check-report`} download><Icon name="download" /> Check report</a></div>}
      {all && mode === "creator" ? <details className="fold"><summary>Single files</summary>{list}</details> : list}
    </section>
  );
}

/** Board makers want the zip, so the single layers inside it stay folded away. */
function FileLinks({ files }: { files: ArtifactView[] }) {
  const loose = files.filter((f) => f.name.includes("/")), main = files.filter((f) => !f.name.includes("/"));
  const link = (f: ArtifactView) => <a key={f.id} className="btn btn-sm" href={f.url} download={f.name.split("/").at(-1)}><Icon name="download" /> {f.name.split("/").at(-1)}</a>;
  return (
    <div className="stack">
      {main.length > 0 && <div className="row wrap">{main.map(link)}</div>}
      {loose.length > 0 && <details><summary className="small">{plural(loose.length, "single layer")}</summary><div className="row wrap" style={{ marginTop: 10 }}>{loose.map(link)}</div></details>}
    </div>
  );
}

function Lab({ approved }: { approved: boolean }) {
  const { project, revision, editable, mode } = useWorkspace(), engineer = mode === "engineer";
  const { data: me } = useMe();
  const plan = useSWR(["plan", revision.id], () => call((a) => a.testPlan(revision.id)), { revalidateOnFocus: false });
  const protos = useSWR(["prototypes", project.id], () => call((a) => a.prototypes(project.id)));
  const [serial, setSerial] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const add = useAction(async () => { const p = await call((a) => a.addPrototype(project.id, { serial: serial.trim(), revisionId: revision.id })); setSerial(""); setOpen(p.id); await protos.mutate(); });
  const current = protos.data?.find((p) => p.id === open) ?? protos.data?.[0];
  return (
    <div className={s.lab}>
      <section aria-labelledby="pl"><h2 id="pl">Test plan</h2>
        <Trouble error={plan.error} retry={() => void plan.mutate()} />
        {approved && me?.user.guest && <p className="muted">Only a named lab operator can record physical measurements.</p>}
        <ol className={s.plan}>{(plan.data ?? []).map((t) => <Procedure key={t.id} t={t} proto={approved && current?.revisionId === revision.id ? current : undefined} refresh={() => void protos.mutate()} />)}</ol>
        {!plan.data && !plan.error && <p className="row muted" role="status"><Spinner /> Preparing the plan</p>}
      </section>
      <section aria-labelledby="pr"><h2 id="pr">Prototypes</h2>
        <Trouble error={protos.error} />
        {protos.data?.length ? <ul className={s.protos}>{protos.data.map((p) => <li key={p.id}><button type="button" aria-pressed={p.id === current?.id} onClick={() => setOpen(p.id)}><strong>{p.serial}</strong><span className="small">{{ registered: "Not tested yet", testing: "Being tested", passed: "Passed every test", failed: "Failed a test" }[p.status]}</span><span className="muted small">{p.revisionId === revision.id ? "This version" : `Version ${project.revisions.find((r) => r.id === p.revisionId)?.number ?? "?"}`}, {day(p.createdAt)}</span></button></li>)}</ul> : <p className="muted">When you have built one, give it a number here and record what you measure.</p>}
        {(approved || engineer) && <form className={s.add} onSubmit={(e) => { e.preventDefault(); void add.run(); }}><label className="field"><span>Number on the new prototype</span><input className="input" placeholder="For example P-001" pattern="[A-Za-z0-9][A-Za-z0-9\-]{1,31}" title="Letters, digits and dashes" required value={serial} onChange={(e) => setSerial(e.target.value)} disabled={!approved || !editable} /></label><button className="btn" disabled={!approved || !editable || !serial.trim() || add.busy}>Add prototype</button></form>}
        <Trouble error={add.error} />
        {current && <Results p={current} plan={plan.data ?? []} refresh={() => void protos.mutate()} />}
      </section>
    </div>
  );
}

const range = (m: NonNullable<TestProcedure["measurement"]>) => (m.min !== undefined && m.max !== undefined ? (m.min === m.max ? `exactly ${m.min}` : `${m.min} to ${m.max}`) : m.max !== undefined ? `at most ${m.max}` : m.min !== undefined ? `at least ${m.min}` : "any value") + (m.unit === "count" ? "" : ` ${m.unit}`);

function Procedure({ t, proto, refresh }: { t: TestProcedure; proto?: PrototypeView; refresh: () => void }) {
  const [entering, setEntering] = useState(false);
  const { editable, mode } = useWorkspace();
  const { data: me } = useMe();
  const last = proto?.results.filter((r) => r.procedureId === t.id && r.countsTowardRelease).at(-1);
  return (
    <li>
      <div className="row between"><h3>{t.title}</h3>{last ? <StatusMark result={last.pass ? "PASS" : "FAIL"} label /> : <StatusMark result="NOT_RUN" label />}</div>
      {t.safety.map((x) => <p key={x} className={s.safety}>{x}</p>)}
      <details className="fold" open={mode === "engineer"}><summary className="small">How to do it</summary><ol className={s.steps}>{t.steps.map((x) => <li key={x}>{x}</li>)}</ol></details>
      <p className="small muted">{t.measurement ? <>Should be <strong className="dim">{range(t.measurement)}</strong>. </> : ""}{t.instrument ? `You need: ${t.instrument.toLowerCase()}.` : ""}</p>
      {proto && editable && me?.user.guest === false && <button type="button" className="btn btn-sm" onClick={() => setEntering(true)}>Record a result for {proto.serial}</button>}
      <Sheet title={t.title} open={entering} onClose={() => setEntering(false)}>{proto && <Entry t={t} proto={proto} done={() => { setEntering(false); refresh(); void mutate((k) => Array.isArray(k) && k[0] === "revision"); }} />}</Sheet>
    </li>
  );
}

function Entry({ t, proto, done }: { t: TestProcedure; proto: PrototypeView; done: () => void }) {
  const { data: me } = useMe();
  const [f, setF] = useState({ value: "", observation: "", pass: "" as "" | "yes" | "no", instrument: "", calibrationDue: "", conditions: "Indoors, room temperature" });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const [photo, setPhoto] = useState<File | null>(null);
  const [heard, setHeard] = useState<BenchNote | null>(null);
  const rec = useRecorder<BenchNote>((n) => { setHeard(n); setF((x) => ({ ...x, observation: n.observation, value: n.value === null ? x.value : String(n.value) })); }, { send: (a, sec) => call((api) => api.benchNote(a, sec)) });
  const save = useAction(async () => {
    await call((a) => a.addResult(proto.id, { procedureId: t.id, observation: f.observation.trim(), conditions: f.conditions.trim(), ...(t.measurement ? { value: Number(f.value) } : { pass: f.pass === "yes" }), ...(f.instrument ? { instrument: f.instrument } : {}), ...(f.calibrationDue ? { calibrationDue: f.calibrationDue } : {}) }, photo));
    done();
  });
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); void save.run(); }}>
      <p className="muted small">For prototype {proto.serial}. Write down what you really saw, even if it is not good.</p>
      {me?.ai.mode === "live" && <div className={s.dictate}><TalkButton rec={rec} big /><RecordingLine rec={rec} />{rec.state === "idle" && <span className="small muted">Say the reading in your own language with your hands free.</span>}</div>}
      {rec.error && <p className="small" role="alert">{rec.error}</p>}
      {heard && <Notice tone="mark"><p>Heard: “{heard.transcript}”. {heard.note}</p></Notice>}
      {t.measurement ? <label className="field"><span>{t.measurement.name}{t.measurement.unit === "count" ? "" : ` in ${t.measurement.unit}`}</span><input className="input" type="number" step="any" inputMode="decimal" required value={f.value} onChange={set("value")} /><span className="hint">The limit is {range(t.measurement)}. The limit decides whether it passes.</span></label>
        : <fieldset className="field"><legend className="small" style={{ fontWeight: 500, padding: 0 }}>Did it pass?</legend><Segmented label="Did it pass?" value={f.pass as "yes" | "no"} onChange={(v) => setF({ ...f, pass: v })} options={[{ value: "yes", label: "Yes" }, { value: "no", label: "No" }]} /></fieldset>}
      <label className="field"><span>What you saw</span><textarea className="input" rows={2} required value={f.observation} onChange={set("observation")} /></label>
      {t.instrument && <div className={s.two}><label className="field"><span>Instrument used</span><input className="input" required placeholder={t.instrument} value={f.instrument} onChange={set("instrument")} /></label><label className="field"><span>Calibration valid until</span><input className="input" type="date" value={f.calibrationDue} onChange={set("calibrationDue")} /><span className="hint">Without a date the result is kept, but it does not count.</span></label></div>}
      <label className="field"><span>Conditions</span><input className="input" required value={f.conditions} onChange={set("conditions")} /></label>
      <label className="field"><span>Photo or screenshot, if you have one</span><input className="input" type="file" accept="image/png,image/jpeg" onChange={(e) => { setPhoto(e.target.files?.[0] ?? null); save.clear(); }} /><span className="hint">PNG or JPEG, up to 8 MB. Any location saved in the photo is kept.</span></label>
      <Trouble error={save.error} />
      <button type="submit" className="btn btn-main" disabled={save.busy || (!t.measurement && !f.pass)}>{save.busy ? <><Spinner /> Saving</> : "Save result"}</button>
    </form>
  );
}

function Results({ p, plan, refresh }: { p: PrototypeView; plan: TestProcedure[]; refresh: () => void }) {
  const { editable } = useWorkspace();
  const demo = useAction(async () => { await call((a) => a.syntheticRun(p.id)); refresh(); });
  return (
    <div className={s.results}>
      <h3>Results for {p.serial}</h3>
      {p.results.length ? <ul>{p.results.map((r) => (
        <li key={r.id} className={r.countsTowardRelease ? "" : s.excluded}>
          {r.countsTowardRelease ? <StatusMark result={r.pass ? "PASS" : "FAIL"} /> : <StatusMark result="UNSUPPORTED" />}
          <div className="grow"><p>{plan.find((t) => t.id === r.procedureId)?.title ?? r.procedureId}{r.value !== null && <strong className="dim"> {r.value}</strong>}</p><p className="small muted">{r.observation}. {r.operator}, {when(r.createdAt)}{r.capture && <>. <a href={`/api/v1/prototypes/${p.id}/results/${r.id}/capture`} target="_blank" rel="noreferrer">View photo</a></>}</p>{!r.countsTowardRelease && <p className="small"><strong>Does not count.</strong> {r.exclusionReason}</p>}</div>
          {r.origin === "synthetic" && <span className="tag">Made up</span>}
        </li>))}</ul> : <p className="muted small">Nothing measured yet.</p>}
      {editable && <p className="small muted"><button type="button" className="link" disabled={demo.busy} onClick={() => void demo.run()}>Fill in made-up results</button> to see how this looks. They are marked and never count.</p>}
      <Trouble error={demo.error} />
    </div>
  );
}

const QUOTE: Record<QuoteView["status"], string> = { draft: "Estimate, not sent", requested: "Waiting for prices", quoted: "Price received", approved: "Approved by you", expired: "Expired", declined: "Declined" };

function Orders({ approved }: { approved: boolean }) {
  const { revision, project, editable, mode } = useWorkspace();
  const quotes = useSWR(["quotes", revision.id], () => call((a) => a.quotes(revision.id)));
  const orders = useSWR(["orders", project.id], () => call((a) => a.orders(project.id)));
  const [qty, setQty] = useState("5"), [provider, setProvider] = useState("");
  const providers = quotes.data?.providers ?? [];
  const who = providers.find((p) => p.id === provider) ?? providers[0];
  const add = useAction(async () => { if (!who) return; await call((a) => a.addQuote(revision.id, { quantity: Number(qty), providerId: who.id })); await quotes.mutate(); });
  const refresh = () => { void quotes.mutate(); void orders.mutate(); };
  return (
    <div className={s.orders}>
      <section aria-labelledby="qu"><h2 id="qu">Prices</h2>
        <form className={s.ask} onSubmit={(e) => { e.preventDefault(); void add.run(); }}>
          <label className="field"><span>How many</span><input className="input" type="number" min={who?.limits.quantity[0] ?? 1} max={who?.limits.quantity[1] ?? 1000} required value={qty} onChange={(e) => setQty(e.target.value)} disabled={!editable} /></label>
          <label className="field"><span>Who makes it</span><select className="input" value={who?.id ?? ""} onChange={(e) => setProvider(e.target.value)} disabled={!editable}>{providers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
          <button className="btn" disabled={!editable || add.busy || !who}>{add.busy ? "Working" : "Estimate"}</button>
        </form>
        {who && <p className="muted small">{who.note}</p>}
        <Trouble error={add.error ?? quotes.error} />
        <ul className={s.quotes}>{(quotes.data?.quotes ?? []).map((q) => <Quote key={q.id} q={q} approved={approved} ordered={(orders.data ?? []).some((o) => o.quoteId === q.id)} refresh={refresh} />)}</ul>
      </section>
      {(mode === "engineer" || !!orders.data?.length || !!orders.error) && <section aria-labelledby="or"><h2 id="or">Orders</h2>
        <Trouble error={orders.error} />
        {orders.data?.length ? <ul className={s.quotes}>{orders.data.map((o) => <Order key={o.id} o={o} refresh={() => void orders.mutate()} />)}</ul> : <p className="muted">No orders yet. An order can be placed once you have approved a price.</p>}
      </section>}
    </div>
  );
}

function Quote({ q, approved, ordered, refresh }: { q: QuoteView; approved: boolean; ordered: boolean; refresh: () => void }) {
  const { editable } = useWorkspace();
  const [placing, setPlacing] = useState(false), [recording, setRecording] = useState(false), [typed, setTyped] = useState("");
  const act = useAction(async (what: "request" | "approve") => { await call((a) => a.quoteAction(q.id, what)); refresh(); });
  const order = useAction(async () => { await call((a) => a.order(q.id)); setPlacing(false); refresh(); });
  return (
    <li>
      <div className={s.quoteHead}><div><h3>{plural(q.quantity, "device")}</h3><p className="small muted">{q.provider.name}. {QUOTE[q.status]}</p></div><p className={s.total}><strong>{rupees(q.totalUsd)}</strong><span className="small muted">{rupees(q.totalUsd / q.quantity)} each</span></p></div>
      <div className="row wrap"><span className={`tag ${q.confirmed ? "" : "tag-mark"}`}>{q.confirmed ? "Confirmed price" : "Estimate, not a price"}</span>{q.provider.mode === "mock" && <span className="tag">Simulated supplier</span>}{q.leadTimeDays !== null && <span className="small muted">About {plural(q.leadTimeDays, "day")}</span>}{q.validUntil && <span className="small muted">Valid until {day(q.validUntil)}</span>}</div>
      <details><summary>What it includes</summary><table><tbody>{q.lines.map((l) => <tr key={l.id}><td>{l.label}</td><td className="small muted">{l.basis === "estimate" ? "Estimate" : "Confirmed"}</td><td style={{ textAlign: "right" }}>{rupees(l.amountUsd)}</td></tr>)}</tbody></table></details>
      <p className="small muted">{q.disclaimer}</p>
      {q.provider.mode === "manual" && q.quantity !== 1 && <p className="small">For a supplier quote, estimate one prototype. Larger quantities are for planning only.</p>}
      {editable && <div className="row wrap">
        {q.status === "draft" && <button type="button" className="btn btn-sm" disabled={!approved || act.busy || (q.provider.mode === "manual" && q.quantity !== 1)} onClick={() => void act.run("request")}>Ask for a price</button>}
        {q.status === "requested" && <button type="button" className="btn btn-sm" onClick={() => setRecording(true)}>Enter the price you received</button>}
        {q.status === "quoted" && <button type="button" className="btn btn-sm btn-main" disabled={!approved || act.busy} onClick={() => void act.run("approve")}>Approve {rupees(q.totalUsd)}</button>}
        {q.status === "approved" && !ordered && <button type="button" className="btn btn-sm btn-main" disabled={!approved} onClick={() => setPlacing(true)}>Record order</button>}
      </div>}
      <Trouble error={act.error} />
      <Sheet title="Record this order" open={placing} onClose={() => setPlacing(false)}>
        <form className="stack" onSubmit={(e) => { e.preventDefault(); void order.run(); }}>
          <p>{plural(q.quantity, "device")} for <strong>{rupees(q.totalUsd)}</strong> from {q.provider.name}.</p>
          <Notice>{q.provider.mode === "mock" ? <p>This supplier is simulated. Nothing will be bought and no money moves.</p> : <p>MatterWright records the order and freezes the files. You still send it to the supplier yourself.</p>}</Notice>
          <label className="field"><span>Type ORDER to confirm</span><input className="input" autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} /></label>
          <Trouble error={order.error} />
          <button className="btn btn-main" disabled={typed !== "ORDER" || order.busy}>{order.busy ? <><Spinner /> Recording</> : "Record order"}</button>
        </form>
      </Sheet>
      <Sheet title="Enter the price you received" open={recording} onClose={() => setRecording(false)}><Received q={q} done={() => { setRecording(false); refresh(); }} /></Sheet>
    </li>
  );
}
function Received({ q, done }: { q: QuoteView; done: () => void }) {
  const [f, setF] = useState({ total: "", days: "", until: "", reference: "" });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const save = useAction(async () => { await call((a) => a.recordQuote(q.id, { lines: [{ label: `${q.quantity} devices, all included`, category: "total", amountUsd: Number(f.total) / INR_PER_USD }], leadTimeDays: Number(f.days), validUntil: f.until, reference: f.reference.trim() })); done(); });
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); void save.run(); }}>
      <label className="field"><span>Total in rupees</span><input className="input" type="number" min="0" step="0.01" required value={f.total} onChange={set("total")} /></label>
      <div className={s.two}><label className="field"><span>Days until it ships</span><input className="input" type="number" min="0" max="365" required value={f.days} onChange={set("days")} /></label><label className="field"><span>Valid until</span><input className="input" type="date" required value={f.until} onChange={set("until")} /></label></div>
      <label className="field"><span>Supplier's quote number</span><input className="input" required maxLength={80} value={f.reference} onChange={set("reference")} /></label>
      <Trouble error={save.error} />
      <button className="btn btn-main" disabled={save.busy}>Save the price</button>
    </form>
  );
}

function Order({ o, refresh }: { o: OrderView; refresh: () => void }) {
  const { editable, mode } = useWorkspace();
  const [to, setTo] = useState<OrderStatus | "">(""), [note, setNote] = useState("");
  const act = useAction(async () => { if (!to) return; await call((a) => a.transition(o.id, { to, note: note.trim() })); setTo(""); setNote(""); refresh(); });
  return (
    <li>
      <div className={s.quoteHead}><div><h3>{ORDER[o.status]}</h3>{mode === "engineer" && <p className="mono muted">{o.packageSha256}</p>}</div>{o.synthetic && <span className="tag tag-mark">Simulated order</span>}</div>
      <ol className={s.events}>{o.events.map((e, i) => <li key={i}><strong>{ORDER[e.status]}</strong> <span className="small muted">{when(e.at)}, {e.actor}</span><p className="small">{e.note}</p></li>)}</ol>
      {editable && o.allowedNext.length > 0 && <form className={s.move} onSubmit={(e) => { e.preventDefault(); void act.run(); }}><label className="field"><span>What happened next</span><select className="input" required value={to} onChange={(e) => setTo(e.target.value as OrderStatus)}><option value="">Choose</option>{o.allowedNext.map((n) => <option key={n} value={n}>{ORDER[n]}</option>)}</select></label><label className="field"><span>Note</span><input className="input" required value={note} onChange={(e) => setNote(e.target.value)} /></label><button className="btn" disabled={!to || !note.trim() || act.busy}>Update</button></form>}
      <Trouble error={act.error} />
    </li>
  );
}
