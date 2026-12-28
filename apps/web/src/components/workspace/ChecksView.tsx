"use client";
import type { CheckResult, EvidenceRecord, GateView, ProposalView, ReleaseLevel, Requirement } from "@matterwright/ir";
import { useMemo, useState, type ReactNode } from "react";
import useSWR, { mutate } from "swr";
import { call } from "../../lib/api";
import { day, plural } from "../../lib/format";
import { useAction, useMe } from "../../lib/hooks";
import { canApprove, howChecked, LEVEL, LEVELS, measureName, measureValue, METHOD } from "../../lib/words";
import { Icon } from "../icons";
import { Notice, Sheet, Spinner, StatusMark, Trouble } from "../ui";
import { BuildList } from "./BuildList";
import { useWorkspace } from "./context";
import { RequirementSource } from "./Flow";
import { latest, notDue, ORDER } from "./StatusCard";
import s from "./ChecksView.module.css";

const worst = (es: EvidenceRecord[]): CheckResult => ORDER.find((r) => es.some((e) => e.result === r)) ?? "NOT_RUN";
const TALLY: Record<CheckResult, string> = { PASS: "passed", FAIL: "failed", NOT_RUN: "not run", REVIEW_REQUIRED: "need review", UNSUPPORTED: "cannot be checked here" };

export function ChecksView() {
  const w = useWorkspace(), { revision, design } = w;
  const [open, setOpen] = useState<string | null>(null);
  const engineer = w.mode === "engineer";
  const every = useMemo(() => latest(revision.evidence), [revision.evidence]);
  const evidence = useMemo(() => every.filter((e) => !notDue(e)), [every]), skipped = every.filter(notDue);
  const byReq = design.requirements.map((r) => ({ r, es: evidence.filter((e) => e.requirementIds.includes(r.id) || e.checkId === `req.${r.id}` || r.acceptance.includes(e.checkId)) }));
  // A beginner meets whatever did not pass first.
  if (!engineer) byReq.sort((a, b) => ORDER.indexOf(worst(a.es)) - ORDER.indexOf(worst(b.es)));
  const used = new Set(byReq.flatMap((x) => x.es.map((e) => e.id)));
  const rest = evidence.filter((e) => !used.has(e.id)).sort((a, b) => ORDER.indexOf(a.result) - ORDER.indexOf(b.result));
  const passed = rest.filter((e) => e.result === "PASS");
  const tally = ORDER.map((r) => [r, evidence.filter((e) => e.result === r).length] as const).filter(([, n]) => n);
  const synthetic = evidence.some((e) => e.origin === "synthetic");
  return (
    <div className={s.checks}>
      <Gate gate={revision.gate} onOpen={(id) => { setOpen(evidence.find((e) => e.checkId === id)?.id ?? null); const row = document.getElementById(`check-${id}`), fold = row?.closest("details"); if (fold) fold.open = true; row?.scrollIntoView({ block: "center" }); }} known={(id) => evidence.some((e) => e.checkId === id)}>
        {(engineer || tally.some(([r]) => r !== "PASS") || !tally.length) && <div className={s.tally}>{tally.length ? tally.map(([r, n]) => <span key={r}><StatusMark result={r} size={16} /> {n} {TALLY[r]}</span>) : <span className="muted">No results yet</span>}</div>}
      </Gate>
      <Repair evidence={evidence} />
      {synthetic && <Notice tone="mark"><p>Results marked “sample” are made up for demonstration. They never count toward a release.</p></Notice>}
      <div className={engineer ? s.cols : s.main}>
        <div className={s.main}>
          <section aria-labelledby="req"><h2 id="req">What you asked for</h2>
            {byReq.map(({ r, es }) => <Group key={r.id} r={r} es={es} open={open} setOpen={setOpen} />)}
            {!design.requirements.length && <p className="muted">There are no recorded requirements.</p>}
          </section>
          {rest.length > 0 && <section aria-labelledby="rest"><h2 id="rest">What any good device needs</h2><Rows es={engineer ? rest : rest.filter((e) => e.result !== "PASS")} open={open} setOpen={setOpen} />{!engineer && passed.length > 0 && <details className="fold"><summary>{passed.length} passed</summary><Rows es={passed} open={open} setOpen={setOpen} /></details>}</section>}
          {engineer && skipped.length > 0 && <details className="fold"><summary>{plural(skipped.length, "check")} that this device does not need</summary><Rows es={skipped} open={open} setOpen={setOpen} /></details>}
        </div>
        {engineer && <aside className={s.aside}><BuildList /></aside>}
      </div>
    </div>
  );
}

const Rows = ({ es, open, setOpen }: { es: EvidenceRecord[]; open: string | null; setOpen: (id: string | null) => void }) => <ul className={s.list}>{es.map((e) => <Check key={e.id} e={e} open={open === e.id} toggle={() => setOpen(open === e.id ? null : e.id)} />)}</ul>;

/** A beginner sees one line for each thing they asked for. Whatever did not pass is already open. */
function Group({ r, es, open, setOpen }: { r: Requirement; es: EvidenceRecord[]; open: string | null; setOpen: (id: string | null) => void }) {
  const result = worst(es), { mode } = useWorkspace();
  const body = es.length ? <Rows es={es} open={open} setOpen={setOpen} /> : <p className={`${s.pending} muted small`}>Not checked yet. {howChecked(r)}.</p>;
  if (mode === "creator") return (
    <details className={s.ask} open={result !== "PASS"}><summary><StatusMark result={result} size={20} /><span className="grow">{r.statement}</span><Icon name="down" size={13} /></summary><div><RequirementSource r={r} />{body}</div></details>
  );
  return (
    <article className={s.req}>
      <header><StatusMark result={result} size={20} /><div className="grow"><h3>{r.statement}</h3><RequirementSource r={r} /></div>{r.priority !== "must" && <span className="tag">{r.priority === "should" ? "Should have" : "Nice to have"}</span>}</header>
      {body}
    </article>
  );
}

function Check({ e, open, toggle }: { e: EvidenceRecord; open: boolean; toggle: () => void }) {
  const { revision, mode } = useWorkspace();
  const files = e.evidenceFiles.map((n) => ({ name: n, art: revision.artifacts.find((a) => a.name === n) }));
  const lead = e.measurements.find((m) => m.threshold !== undefined);
  return (
    <li id={`check-${e.checkId}`} className={open ? s.open : ""}>
      <button type="button" className={s.row} aria-expanded={open} onClick={toggle}>
        <StatusMark result={e.result} size={16} /><span className="grow">{e.title}</span>
        {e.origin === "synthetic" && <span className="tag">Sample</span>}
        {lead && <span className="dim small muted">{measureValue(lead.value, lead.unit)}</span>}
      </button>
      {open && (
        <div className={s.detail}>
          <p><StatusMark result={e.result} size={16} label /></p>
          <p>{e.explanation}</p>
          {e.measurements.length > 0 && <div className={s.measures}>{e.measurements.map((m) => <Measure key={m.name} m={m} />)}</div>}
          {e.suggestion && e.result !== "PASS" && <p><strong>What helps:</strong> {e.suggestion}</p>}
          {e.findings.length > 0 && <ul className={s.findings}>{e.findings.slice(0, 12).map((f, i) => <li key={i}>{f.message}{mode === "engineer" && f.refs.length > 0 && <code> {f.refs.join(", ")}</code>}</li>)}{e.findings.length > 12 && <li className="muted">{e.findings.length - 12} more in the report file</li>}</ul>}
          <dl className={s.meta}>
            <div><dt>How</dt><dd>{METHOD[e.method]}</dd></div>
            <div><dt>Tool</dt><dd>{e.tool.name} {e.tool.version}</dd></div>
            <div><dt>When</dt><dd>{day(e.createdAt)}</dd></div>
            {e.assumptions.length > 0 && <div><dt>Assumes</dt><dd>{e.assumptions.join(" ")}</dd></div>}
            {e.limitations.length > 0 && <div><dt>Does not cover</dt><dd>{e.limitations.join(". ").replace(/\.\./g, ".")}</dd></div>}
            {files.length > 0 && <div><dt>Files</dt><dd className="row wrap">{files.map((f) => (f.art ? <a key={f.name} href={f.art.url} download={f.name}>{f.name}</a> : <span key={f.name} className="muted">{f.name}</span>))}</dd></div>}
            {mode === "engineer" && <><div><dt>Check</dt><dd className="mono">{e.checkId}</dd></div><div><dt>Input key</dt><dd className="mono">{e.inputKey}</dd></div>{e.ruleProfile && <div><dt>Rules</dt><dd className="mono">{e.ruleProfile}</dd></div>}</>}
          </dl>
        </div>
      )}
    </li>
  );
}

/** Measured value against its limit, on a scale long enough to show the margin. */
function Measure({ m }: { m: EvidenceRecord["measurements"][number] }) {
  const has = m.threshold !== undefined && m.op;
  const limit = has ? { "<=": "at most", ">=": "at least", "==": "exactly" }[m.op!] : "";
  const t = m.threshold ?? 0, showBar = has && m.op !== "==" && t > 0 && m.value >= 0;
  const top = Math.max(t, m.value) * 1.12, x = (v: number) => 2 + (v / top) * 296;
  const ok = !has || (m.op === "<=" ? m.value <= t : m.op === ">=" ? m.value >= t : Math.abs(m.value - t) < 1e-9);
  return (
    <div className={s.measure}>
      <p><span>{measureName(m.name)}</span> <strong className="dim">{measureValue(m.value, m.unit)}</strong>{has && <span className="muted small">, {limit} {measureValue(t, m.unit)}</span>}</p>
      {showBar && <svg viewBox="0 0 300 20" aria-hidden="true"><path d="M2 14H298" className={s.scale} /><rect x="2" y="10" height="8" width={x(m.value) - 2} className={ok ? s.val : s.valBad} /><path d={`M${x(t)} 2V20M${x(t) - (m.op === "<=" ? 0 : -0)} 2h${m.op === "<=" ? -7 : 7}`} className={s.limit} /></svg>}
    </div>
  );
}

function Gate({ gate, onOpen, known, children }: { children: ReactNode; gate: GateView; onOpen: (checkId: string) => void; known: (id: string) => boolean }) {
  const { revision, project, mode } = useWorkspace();
  const [all, setAll] = useState(false), [approving, setApproving] = useState(false);
  const at = LEVELS.indexOf(gate.level);
  // The checks that did not pass are open further down, so a beginner is told only what has no row of its own.
  const blockers = mode === "engineer" ? gate.blockers : gate.blockers.filter((b) => !b.checkId || !known(b.checkId));
  const shown = all ? blockers : blockers.slice(0, 5);
  const { data: me } = useMe();
  const waitsForPerson = gate.blockers.length > 0 && gate.blockers.every((b) => b.code === "approval");
  return (
    <section className={s.gate} aria-labelledby="gate">
      <div className={s.gateTop}>
        <div><h2 id="gate">{mode === "engineer" ? LEVEL[gate.level].label : revision.status === "building" ? "Checks are still running" : gate.level === "DRAFT" ? "Do not build this yet" : "Every required check passed"}</h2>{mode === "engineer" ? <p>{revision.status === "building" ? "Checks are still running." : LEVEL[gate.level].means}</p> : gate.level === "DESIGN_CHECKED" && <p>These are computer checks. Nobody has built one yet.</p>}</div>
        {waitsForPerson && gate.next && (canApprove(project.role) && me?.user.qualifiedReviewer ? <button type="button" className="btn btn-main" onClick={() => setApproving(true)}>Review and approve</button> : <p className="muted small">A qualified reviewer must approve this version before a prototype can be built.</p>)}
      </div>
      {children}
      {project.role === "owner" && gate.level !== "DRAFT" && <ReviewAccess projectId={project.id} />}
      {mode === "engineer" && <ol className={s.levels} aria-label="Release steps">{LEVELS.map((l, i) => <li key={l} data-state={i < at ? "done" : i === at ? "now" : "ahead"} aria-current={i === at ? "step" : undefined}><i aria-hidden="true" /><span>{LEVEL[l].label}</span></li>)}</ol>}
      {gate.next && blockers.length > 0 && !waitsForPerson && (
        <div className={s.blockers}><h3 className={mode === "engineer" ? undefined : "sr"}>{plural(blockers.length, "thing")} between this and “{LEVEL[gate.next].label.toLowerCase()}”</h3>
          <ul>{shown.map((b, i) => <li key={b.code + b.checkId + i}>{b.checkId && known(b.checkId) ? <button type="button" className="link" onClick={() => onOpen(b.checkId!)}>{b.message}</button> : b.message}</li>)}</ul>
          {blockers.length > 5 && <button type="button" className="link small" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${blockers.length}`}</button>}
        </div>
      )}
      {gate.next && <Sheet title={`Approve: ${LEVEL[gate.next].label.toLowerCase()}`} open={approving} onClose={() => setApproving(false)}><Approve scope={gate.next} done={() => setApproving(false)} /></Sheet>}
    </section>
  );
}

function ReviewAccess({ projectId }: { projectId: string }) {
  const members = useSWR(["members", projectId], () => call(a => a.members(projectId)));
  const [email, setEmail] = useState("");
  const [consent, setConsent] = useState(false);
  const share = useAction(async () => {
    if (!consent) return;
    const updated = await call(a => a.addMember(projectId, { email: email.trim(), role: "reviewer" }));
    await members.mutate(updated, false);
    setEmail(""); setConsent(false);
  });
  const revoke = useAction(async (id: string) => {
    await call(a => a.removeMember(projectId, id));
    await members.mutate();
  });
  return <details className={s.review}>
    <summary>Reviewer access</summary>
    <form className="stack" onSubmit={e => { e.preventDefault(); void share.run(); }}>
      <p>Only a reviewer enrolled by the installation operator can approve a prototype. Sharing gives them access to all versions, messages and files in this project. No email is sent.</p>
      {members.data?.filter(m => m.role === "reviewer").map(m => <div className="row between" key={m.id}>
        <span>{m.email}</span><button type="button" className="btn btn-sm" disabled={revoke.busy} onClick={() => void revoke.run(m.id)}>Remove access</button>
      </div>)}
      <label className="field">Reviewer email<input type="email" required className="input" value={email} onChange={e => { setEmail(e.target.value); setConsent(false); }} /></label>
      <label className="row"><input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} /> Share this project with this reviewer</label>
      <Trouble error={members.error ?? share.error ?? revoke.error} />
      <button type="submit" className="btn btn-main" disabled={!consent || !email.trim() || share.busy}>Grant review access</button>
    </form>
  </details>;
}

function Approve({ scope, done }: { scope: ReleaseLevel; done: () => void }) {
  const { revision, design } = useWorkspace();
  const [text, setText] = useState(""), [sure, setSure] = useState(false);
  const act = useAction(async () => { await call((a) => a.approve(revision.id, { statement: text.trim(), scope: `Build a prototype of version ${revision.number}` })); await mutate(["revision", revision.id]); done(); });
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); void act.run(); }}>
      <p>You are approving <strong>{design.product.name}, version {revision.number}</strong>. Any later change needs a new approval.</p>
      <p className="muted small">{LEVEL[scope].means}</p>
      <label className="field"><span>What you looked at, in your own words</span><textarea className="input" rows={4} required minLength={20} value={text} onChange={(e) => setText(e.target.value)} /><span className="hint">Your name, the time and this text are kept with the version.</span></label>
      <label className="row small"><input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} /> I have looked at the results myself</label>
      <Trouble error={act.error} />
      <button type="submit" className="btn btn-main" disabled={!sure || text.trim().length < 20 || act.busy}>{act.busy ? <><Spinner /> Approving</> : "Approve this version"}</button>
    </form>
  );
}

function Repair({ evidence }: { evidence: EvidenceRecord[] }) {
  const w = useWorkspace();
  const [found, setFound] = useState<{ proposals: ProposalView[]; unrepairable: string[] } | null>(null);
  const act = useAction(async () => setFound(await call((a) => a.repair(w.revision.id))));
  const broken = evidence.some((e) => e.result === "FAIL") || w.revision.nodes.some((n) => n.status === "failed");
  if (!broken || w.revision.status === "building" || !w.editable) return null;
  return (
    <section className={s.repair}>
      <h3>Something did not pass</h3>
      {w.mode === "engineer" && <p className="small">MatterWright can look for a change that fixes it without loosening what you asked for. You decide whether to apply it.</p>}
      {!found && <button type="button" className="btn btn-main" disabled={act.busy} onClick={() => void act.run()}>{act.busy ? <><Spinner /> Looking for a fix</> : "Suggest a fix"}</button>}
      <Trouble error={act.error} />
      {found && <ul>{found.proposals.map((p) => <li key={p.id}><p><strong>{p.summary}</strong></p><p className="small muted">{p.rationale}</p><button type="button" className="btn btn-sm" onClick={() => { w.setProposal(p); w.go("product"); }}>See the effect</button></li>)}{found.unrepairable.map((u) => <li key={u} className="small">{u}</li>)}{!found.proposals.length && !found.unrepairable.length && <li className="small">Nothing to repair.</li>}</ul>}
    </section>
  );
}
