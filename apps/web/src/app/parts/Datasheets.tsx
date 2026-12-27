"use client";
import type { DatasheetView, Part } from "@matterwright/ir";
import { useRef, useState } from "react";
import useSWR from "swr";
import { Notice, Spinner, Trouble } from "../../components/ui";
import { call } from "../../lib/api";
import { plural, when } from "../../lib/format";
import { useAction, useMe } from "../../lib/hooks";
import s from "./parts.module.css";

const number = (v: number) => (v !== 0 && (Math.abs(v) < 0.001 || Math.abs(v) >= 1e6) ? v.toExponential(2) : String(v));

/** Upload a datasheet, see every value next to the line it came from, and say whether it is right. */
export function Datasheets({ parts }: { parts: Part[] }) {
  const { data: me } = useMe();
  const input = useRef<HTMLInputElement>(null);
  const [partId, setPartId] = useState("");
  const list = useSWR(me ? "datasheets" : null, () => call((a) => a.datasheets()), { refreshInterval: (d) => (d?.some((x) => x.status === "reading") ? 1500 : 0), revalidateOnFocus: false });
  const send = useAction(async (file: File) => { await call((a) => a.uploadDatasheet(file, partId || null)); await list.mutate(); });
  const offline = me?.ai.mode === "offline";
  if (!me) return null;
  return (
    <details className={s.sheets}>
      <summary>Read a datasheet{list.data && list.data.length > 0 && <span className="muted"> ({list.data.length})</span>}</summary>
      <div>
      <p className="muted small">Each value is shown with the line it came from. It counts only after a person confirms it.</p>
      <div className="row wrap">
        <label className={s.which}><span className="sr">Compare with a part</span>
          <select className="input" value={partId} onChange={(e) => setPartId(e.target.value)}><option value="">Do not compare with a part</option>{parts.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
        </label>
        <button type="button" className="btn" disabled={offline || send.busy} onClick={() => input.current?.click()}>{send.busy ? <><Spinner /> Sending</> : "Choose a PDF"}</button>
        <input ref={input} type="file" accept="application/pdf" hidden aria-label="Datasheet file" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void send.run(f); }} />
        <span className="muted small">{offline ? "AI is offline, so datasheets cannot be read." : "Up to 12 pages and 8 MB."}</span>
      </div>
      <Trouble error={send.error} />
      <Trouble error={list.error} retry={() => void list.mutate()} />
      {(list.data ?? []).map((d) => <Reading key={d.id} d={d} part={parts.find((p) => p.id === d.partId)} refresh={(next) => void list.mutate((old) => old?.map((x) => (x.id === next.id ? next : x)), { revalidate: false })} />)}
      </div>
    </details>
  );
}

function Reading({ d, part, refresh }: { d: DatasheetView; part: Part | undefined; refresh: (d: DatasheetView) => void }) {
  const review = useAction(async (fact: string, decision: "confirmed" | "rejected") => refresh(await call((a) => a.reviewFact(d.id, fact, decision))));
  const r = d.reading;
  return (
    <article className={s.reading}>
      <header className="row between wrap"><h3>{d.name}</h3><span className="muted small">{part ? `Compared with ${part.name}. ` : ""}{when(d.createdAt)}</span></header>
      {d.status === "reading" && <p className="row muted" role="status"><Spinner /> Reading the pages</p>}
      {d.status === "failed" && <Notice tone="fail"><p>{d.error ?? "The file could not be read."}</p></Notice>}
      {r && r.namesPart === false && <Notice tone="mark"><p><strong>This document does not mention {part?.mpn ?? "the chosen part"}.</strong> It is probably for a different part, so nothing was compared.</p></Notice>}
      {r && r.facts.length === 0 && <p className="muted">No value could be tied to a printed line, so nothing is shown.</p>}
      {r && r.facts.length > 0 && (
        <div className="scroll-x"><table className={s.facts}>
          <caption className="sr">Values read from {d.name}</caption>
          <thead><tr><th>Value</th><th>Printed in the document</th><th>In the catalog</th><th>Is it right?</th></tr></thead>
          <tbody>{r.facts.map((f) => (
            <tr key={f.id}>
              <td>{f.label}<br /><strong>{number(f.value)} {f.unit}</strong></td>
              <td><q>{f.quote}</q><br /><span className="muted small">Page {f.page}</span></td>
              <td>{f.catalog ? <>{number(f.catalog.value)} {f.unit}<br /><span className={`tag ${f.catalog.agrees ? "" : "tag-mark"}`}>{f.catalog.agrees ? "Same" : "Different"}</span></> : <span className="muted">Not compared</span>}</td>
              <td>{f.review === "pending"
                ? <div className="row"><button type="button" className="btn btn-sm" disabled={review.busy} onClick={() => void review.run(f.id, "confirmed")}>Yes<span className="sr">, {f.label} is right</span></button><button type="button" className="btn btn-sm" disabled={review.busy} onClick={() => void review.run(f.id, "rejected")}>No<span className="sr">, {f.label} is wrong</span></button></div>
                : <span className="small">{f.review === "confirmed" ? "Confirmed" : "Rejected"} by {f.reviewer}</span>}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
      {r && r.dropped.length > 0 && <details><summary className="small">{plural(r.dropped.length, "value")} thrown away by the checks</summary><ul className={s.dropped}>{r.dropped.map((x, i) => <li key={i} className="small">{x.reason}. {x.quote && <q className="muted">{x.quote}</q>}</li>)}</ul></details>}
      <Trouble error={review.error} />
      {r && r.facts.length > 0 && <p className="muted small">{d.note}</p>}
    </article>
  );
}
