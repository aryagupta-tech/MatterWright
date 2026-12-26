"use client";
import { useState } from "react";
import useSWR from "swr";
import { call } from "../../lib/api";
import { mm, plural, rupees, when } from "../../lib/format";
import { useRevision } from "../../lib/hooks";
import { LEVEL, REVISION_STATUS, STEP } from "../../lib/words";
import { Notice, Spinner, StatusMark, Trouble } from "../ui";
import { useWorkspace } from "./context";
import s from "./HistoryView.module.css";

export function HistoryView() {
  const w = useWorkspace(), revs = [...w.project.revisions].sort((a, b) => b.number - a.number);
  const [b, setB] = useState(w.revision.id);
  const [a, setA] = useState(w.revision.parentId ?? revs.find((r) => r.id !== w.revision.id)?.id ?? "");
  return (
    <div className={s.history}>
      <section aria-labelledby="v"><h2 id="v">Versions</h2>
        <ol className={s.list}>{revs.map((r) => (
          <li key={r.id} aria-current={r.id === w.revision.id || undefined}>
            <span className={s.no}>{r.number}</span>
            <div className="grow"><p><strong>{r.reason}</strong></p><p className="muted small">{r.author}, {when(r.createdAt)}. {REVISION_STATUS[r.status]}, {LEVEL[r.level].label.toLowerCase()}.</p>{w.mode === "engineer" && <p className="mono muted">{r.hash}</p>}</div>
            {r.id === w.revision.id ? <span className="tag tag-mark">Open now</span> : <button type="button" className="btn btn-sm" onClick={() => w.openRevision(r.id)}>Open</button>}
          </li>
        ))}</ol>
      </section>
      <section aria-labelledby="c" className={s.compare}><h2 id="c">Compare</h2>
        {revs.length < 2 ? <p className="muted">There is only one version so far. Change something and you can compare the two here.</p> : <>
          <div className={s.pick}>
            <label className="field"><span>From</span><select className="input" value={a} onChange={(e) => setA(e.target.value)}>{revs.map((r) => <option key={r.id} value={r.id}>Version {r.number}</option>)}</select></label>
            <label className="field"><span>To</span><select className="input" value={b} onChange={(e) => setB(e.target.value)}>{revs.map((r) => <option key={r.id} value={r.id}>Version {r.number}</option>)}</select></label>
          </div>
          {a && b && a !== b ? <Compare a={a} b={b} /> : <p className="muted">Pick two different versions.</p>}
        </>}
      </section>
    </div>
  );
}

function Compare({ a, b }: { a: string; b: string }) {
  const { data, error, mutate } = useSWR(["compare", a, b], () => call((api) => api.compare(a, b)), { revalidateOnFocus: false });
  const target = useRevision(b);
  if (error) return <Trouble error={error} retry={() => void mutate()} />;
  if (!data) return <p className="row muted" role="status"><Spinner /> Comparing</p>;
  const moved = data.checks.filter((c) => c.before !== c.after);
  const rows = [["Cost", data.deltas.unitCostUsd, rupees, ""], ["Width", data.deltas.widthMm, mm, " mm"], ["Depth", data.deltas.depthMm, mm, " mm"], ["Height", data.deltas.heightMm, mm, " mm"]] as const;
  const nodes = target.data?.id === b ? target.data.nodes : [];
  const reused = nodes.filter((n) => n.reused), ran = nodes.filter((n) => !n.reused && n.status === "succeeded");
  const color = (v: string) => (/^#[0-9a-f]{6}$/i.test(v) ? <span className={s.swatch} style={{ background: v }} role="img" aria-label={`Colour ${v}`} /> : v);
  return (
    <div className={s.result}>
      <table><thead><tr><th scope="col">What</th><th scope="col">Before</th><th scope="col">After</th></tr></thead>
        <tbody>
          {rows.map(([n, [x, y], f, u]) => <tr key={n} className={Math.abs(x - y) < 0.005 ? s.same : ""}><th scope="row">{n}</th><td>{f(x)}{u}</td><td>{Math.abs(x - y) < 0.005 ? "Same" : `${f(y)}${u}`}</td></tr>)}
          {data.diff.map((d) => <tr key={d.path + d.label}><th scope="row">{d.label}</th><td>{color(d.before)}</td><td>{color(d.after)}</td></tr>)}
        </tbody></table>
      <div><h3>Checks</h3>{moved.length ? <ul className={s.moved}>{moved.map((c) => <li key={c.checkId}><span className="grow">{c.title ?? c.checkId}</span><StatusMark result={c.before ?? "NOT_RUN"} /><span aria-label="became" className={s.arrow} /><StatusMark result={c.after ?? "NOT_RUN"} label /></li>)}</ul> : <p className="muted small">All {data.checks.length} checks have the same result in both.</p>}</div>
      {nodes.length > 0 && <div><h3>Work for this version</h3>
        {ran.length > 0 && <p className="small"><strong>{plural(ran.length, "step")} ran:</strong> {ran.map((n) => STEP[n.kind]?.thing ?? n.title).join(", ").toLowerCase()}.</p>}
        {reused.length > 0 && <Notice><p><strong>{plural(reused.length, "step")} reused</strong> because nothing they depend on changed: {reused.map((n) => STEP[n.kind]?.thing ?? n.title).join(", ").toLowerCase()}.</p></Notice>}
      </div>}
    </div>
  );
}
