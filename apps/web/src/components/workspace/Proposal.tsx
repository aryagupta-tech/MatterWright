"use client";
import type { ProposalView } from "@matterwright/ir";
import { mm, rupees } from "../../lib/format";
import { STEP } from "../../lib/words";
import { Notice, Spinner, Trouble } from "../ui";
import { useWorkspace } from "./context";
import s from "./Proposal.module.css";

const isColor = (v: string) => /^#[0-9a-f]{6}$/i.test(v);
const Val = ({ v }: { v: string }) => (isColor(v) ? <span className={s.swatch} style={{ background: v }} role="img" aria-label={`Colour ${v}`} /> : <>{v}</>);

/** What a change would do, before it is done. */
export function ProposalPanel({ proposal: p }: { proposal: ProposalView }) {
  const w = useWorkspace();
  const engineer = w.mode === "engineer";
  // The line below about what was asked for says the same in plain words.
  const changes = p.diff.filter((d) => engineer || !d.path.startsWith("requirements."));
  const names = (kinds: ProposalView["impact"]["rebuild"]) => kinds.map((k) => STEP[k]?.thing ?? k);
  const delta = (label: string, [a, b]: [number, number], f: (v: number) => string, unit: string) => {
    const d = b - a;
    return <div key={label}><dt>{label}</dt><dd>{f(a)}<span aria-label="becomes" className={s.to} />{Math.abs(d) < 0.005 ? <span className="muted">same</span> : <strong>{f(b)}</strong>} <span className="muted small">{unit}</span></dd></div>;
  };
  // A beginner reads only what moves; "same" four times over says nothing.
  const moved = ([a, b]: [number, number]) => engineer || Math.abs(b - a) >= 0.005;
  const still = [p.deltas.unitCostUsd, p.deltas.widthMm, p.deltas.depthMm, p.deltas.heightMm].every((d) => !moved(d));
  return (
    <section className={s.proposal} aria-label="Proposed change">
      <div className={s.scroll}>
        <div><h2>{p.summary}</h2>{engineer && p.rationale && <p className="muted small">{p.rationale}</p>}</div>
        {!p.feasible && <Notice tone="fail"><p><strong>This cannot be built.</strong></p>{p.problems.map((x) => <p key={x}>{x}</p>)}</Notice>}
        {p.feasible && p.problems.length > 0 && <Notice tone="mark"><p><strong>Possible, but check this first.</strong></p>{p.problems.map((x) => <p key={x}>{x}</p>)}</Notice>}

        {p.feasible && <>
          <Outline p={p} />
          {still && <p>Cost and size stay the same.</p>}
          {!still && <dl className={s.deltas}>
            {moved(p.deltas.unitCostUsd) && delta("Cost", p.deltas.unitCostUsd, rupees, "each")}
            {moved(p.deltas.widthMm) && delta("Width", p.deltas.widthMm, mm, "mm")}
            {moved(p.deltas.depthMm) && delta("Depth", p.deltas.depthMm, mm, "mm")}
            {moved(p.deltas.heightMm) && delta("Height", p.deltas.heightMm, mm, "mm")}
          </dl>}
        </>}

        {changes.length > 0 && <div><h3>What changes</h3><ul className={s.diff}>{changes.map((d) => <li key={d.path + d.label}><span>{d.label}{engineer && <code>{d.path}</code>}</span><span><Val v={d.before} /><span aria-label="becomes" className={s.to} /><strong><Val v={d.after} /></strong></span></li>)}</ul></div>}

        {p.requirementEffects.length > 0 && <div><h3>What you asked for</h3><ul className={s.effects}>{p.requirementEffects.map((r) => <li key={r.requirementId}><p>{r.statement}</p><p className="small"><span className="muted">{r.before}</span><span aria-label="becomes" className={s.to} /><strong>{r.after}</strong></p></li>)}</ul></div>}

        {engineer && p.feasible && <div className={s.impact}><h3>What has to run again</h3>
          <p><span className={s.count}>{p.impact.rebuild.length}</span> {p.impact.rebuild.length ? names(p.impact.rebuild).join(", ") : "Nothing"}</p>
          {p.impact.reuse.length > 0 && <p className="muted"><span className={s.count}>{p.impact.reuse.length}</span> kept as they are: {names(p.impact.reuse).join(", ").toLowerCase()}</p>}
        </div>}
        {engineer && <details><summary>Operations</summary><pre>{JSON.stringify(p.operations, null, 1)}</pre></details>}
        <Trouble error={w.error} />
      </div>
      <div className={s.actions}>
        <button type="button" className="btn" disabled={!!w.busy} onClick={() => void w.discard()}>Discard</button>
        <button type="button" className="btn btn-main grow" disabled={!!w.busy || !p.feasible || !w.editable} onClick={() => void w.apply()}>{w.busy === "apply" ? <><Spinner /> Applying</> : "Apply and build"}</button>
      </div>
    </section>
  );
}

/** Old and new footprint over each other, to scale. */
function Outline({ p }: { p: ProposalView }) {
  const [aw, bw] = p.deltas.widthMm, [ad, bd] = p.deltas.depthMm;
  if (Math.abs(aw - bw) < 0.05 && Math.abs(ad - bd) < 0.05) return null;
  const W = Math.max(aw, bw), D = Math.max(ad, bd), pad = 12;
  return (
    <figure className={s.outline}>
      <svg viewBox={`${-pad} -4 ${W + pad * 2} ${D + pad + 6}`} role="img" aria-label={`Footprint goes from ${mm(aw)} by ${mm(ad)} to ${mm(bw)} by ${mm(bd)} millimetres`}>
        <rect className={s.after} x={(W - bw) / 2} y={D - bd} width={bw} height={bd} rx="5" /><rect className={s.before} x={(W - aw) / 2} y={D - ad} width={aw} height={ad} rx="5" />
        <path className={s.line} d={`M${(W - bw) / 2} ${D + 3}v6M${(W + bw) / 2} ${D + 3}v6M${(W - bw) / 2} ${D + 6}h${bw}`} />
      </svg>
      <figcaption className="small muted">Dashed is the current size.</figcaption>
    </figure>
  );
}
