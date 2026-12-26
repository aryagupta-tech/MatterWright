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

/** A calm list: what is happening, how long each step took, and what did not have to run again. */
export function BuildList({ compact = false }: { compact?: boolean }) {
  const { revision, editable, mode } = useWorkspace();
  const nodes = revision.nodes;
  const building = revision.status === "building";
  const done = nodes.filter((n) => n.status === "succeeded").length, reused = nodes.filter((n) => n.reused).length;
  const stuck = nodes.some((n) => ["failed", "blocked", "cancelled"].includes(n.status));
  const total = useMemo(() => nodes.reduce((t, n) => t + (n.reused ? 0 : n.durationMs ?? 0), 0), [nodes]);
  const act = useAction(async (what: "build" | "cancel") => { const r = await call((a) => a[what](revision.id)); await mutate(["revision", r.id], r, { revalidate: false }); });
  return (
    <section className={s.build} aria-label="Build steps">
      <div className={s.head}>
        <h3>{building ? `Building, ${done} of ${nodes.length}` : stuck ? "The build stopped part way" : "Build finished"}</h3>
        {building && editable && <button type="button" className="link small" disabled={act.busy} onClick={() => void act.run("cancel")}>Stop</button>}
        {!building && stuck && editable && <button type="button" className="btn btn-sm btn-main" disabled={act.busy} onClick={() => void act.run("build")}>{act.busy ? "Starting" : "Carry on"}</button>}
      </div>
      <p className="sr" role="status">{building ? `${done} of ${nodes.length} steps done` : "Build finished"}</p>
      <div className={s.bar} aria-hidden="true"><i style={{ width: `${(done / Math.max(1, nodes.length)) * 100}%` }} /></div>
      {!compact && <p className="muted small">{reused > 0 ? `${plural(reused, "step")} reused from an earlier version. ` : ""}{!building && total > 0 ? `${duration(total)} of work.` : ""}</p>}
      <Trouble error={act.error} />
      <ol>
        {nodes.map((n) => (
          <li key={n.kind} data-status={n.status}>
            <span className={s.dot} data-status={n.status} data-reused={n.reused || undefined}>{n.status === "running" && <Spinner size={13} />}</span>
            <span className={s.title}>{mode === "engineer" ? n.title : STEP[n.kind]?.doing ?? n.title}{n.status === "running" && n.progress && <small>{n.progress.message}{n.progress.pct > 0 ? `, ${Math.round(n.progress.pct)}%` : ""}</small>}{n.error && <small className={s.why}>{n.error.message}</small>}</span>
            <span className="muted dim small">{n.reused ? "Reused" : n.status === "succeeded" ? duration(n.durationMs) : WORDS[n.status]}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}
