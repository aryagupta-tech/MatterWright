"use client";
import type { NodeView } from "@matterwright/ir";
import { useMemo } from "react";
import { mutate } from "swr";
import { call } from "../../lib/api";
import { duration, plural } from "../../lib/format";
import { useAction } from "../../lib/hooks";
import { STEP } from "../../lib/words";
import { Spinner, Trouble } from "../ui";
import { useWorkspace } from "./context";
import s from "./BuildList.module.css";

const WORDS: Record<NodeView["status"], string> = { waiting: "Waiting", queued: "Next", running: "Working", succeeded: "Done", failed: "Stopped", blocked: "Held back", cancelled: "Cancelled" };

/** One line about how far the build is and what it is doing. Every single step is behind the disclosure. */
export function BuildList() {
  const { revision, editable, mode } = useWorkspace();
  const nodes = revision.nodes;
  const building = revision.status === "building";
  const done = nodes.filter((n) => n.status === "succeeded").length, reused = nodes.filter((n) => n.reused).length;
  const stuck = nodes.some((n) => ["failed", "blocked", "cancelled"].includes(n.status));
  const total = useMemo(() => nodes.reduce((t, n) => t + (n.reused ? 0 : n.durationMs ?? 0), 0), [nodes]);
  const act = useAction(async (what: "build" | "cancel") => { const r = await call((a) => a[what](revision.id)); await mutate(["revision", r.id], r, { revalidate: false }); });
  const now = nodes.find((n) => n.status === "running");
  const name = (n: NodeView) => (mode === "engineer" ? n.title : STEP[n.kind]?.doing ?? n.title);
  const live = building || stuck;
  return (
    <section className={s.build} aria-label="Build steps">
      {live && <>
        <div className={s.head}>
          <h2>{building ? "Building your design" : "The build stopped part way"}</h2>
          {building && editable && <button type="button" className="link small" disabled={act.busy} onClick={() => void act.run("cancel")}>Stop</button>}
          {!building && editable && <button type="button" className="btn btn-sm btn-main" disabled={act.busy} onClick={() => void act.run("build")}>{act.busy ? "Starting" : "Carry on"}</button>}
        </div>
        <div className={s.bar} aria-hidden="true"><i style={{ width: `${(done / Math.max(1, nodes.length)) * 100}%` }} /></div>
        {building ? <p className={s.now}>{now && <Spinner size={13} />}<span className="grow">{now ? STEP[now.kind]?.doing ?? now.title : "Starting the next step"}</span><span className="muted dim" aria-hidden="true">{done} of {nodes.length}</span></p>
          : nodes.filter((n) => n.error).map((n) => <p key={n.kind} className="small"><strong>{name(n)}:</strong> {n.error!.message}</p>)}
      </>}
      <p className="sr" role="status">{live ? `${done} of ${nodes.length} steps done` : "Build finished"}</p>
      <Trouble error={act.error} />
      <details className="fold" open={mode === "engineer"}>
        <summary className="small">{live ? "Show every step" : "How it was built"}</summary>
        {(reused > 0 || (!building && total > 0)) && <p className="muted small">{reused > 0 ? `${plural(reused, "step")} reused from an earlier version. ` : ""}{!building && total > 0 ? `${duration(total)} of work.` : ""}</p>}
        <ol>
          {nodes.map((n) => (
            <li key={n.kind} data-status={n.status}>
              <span className={s.dot} data-status={n.status} data-reused={n.reused || undefined}>{n.status === "running" && <Spinner size={13} />}</span>
              <span className={s.title}>{name(n)}{n.status === "running" && n.progress && <small>{n.progress.message}{n.progress.pct > 0 ? `, ${Math.round(n.progress.pct)}%` : ""}</small>}{n.error && <small className={s.why}>{n.error.message}</small>}</span>
              <span className="muted dim small">{n.reused ? "Reused" : n.status === "succeeded" ? duration(n.durationMs) : WORDS[n.status]}</span>
            </li>
          ))}
        </ol>
      </details>
    </section>
  );
}
