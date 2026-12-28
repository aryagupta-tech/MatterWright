"use client";
import type { CheckResult, EvidenceRecord } from "@matterwright/ir";
import { LEVEL } from "../../lib/words";
import { StatusMark } from "../ui";
import { BuildList } from "./BuildList";
import { useWorkspace } from "./context";
import s from "./StatusCard.module.css";

export const ORDER: CheckResult[] = ["FAIL", "NOT_RUN", "REVIEW_REQUIRED", "UNSUPPORTED", "PASS"];
/** Only the newest record of each check decides anything. */
export const latest = (all: EvidenceRecord[]) => [...new Map([...all].sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map((e) => [e.checkId, e])).values()];

/** A check of something this device does not have, such as a screen. It was never due, so it is not "not run". */
export const notDue = (e: EvidenceRecord) => e.result === "NOT_RUN" && /^(The|This) design has no /.test(e.explanation);

/** Where the design stands and what to do next. The first thing to read beside the device. */
export function StatusCard() {
  const { revision: r, go } = useWorkspace();
  // The release label itself is in the header, once.
  const stopped = r.nodes.some((n) => ["failed", "blocked", "cancelled"].includes(n.status));
  if (r.status === "building" || stopped) return (
    <div className={s.card}><BuildList />{r.status !== "building" && <button type="button" className="btn" onClick={() => go("checks")}>See the checks</button>}</div>
  );
  if (r.level !== "DRAFT") return (
    <section className={s.card} aria-label="Design ready">
      <h2>Your design is ready</h2>
      <p className="small">{LEVEL[r.level].means} <button type="button" className="link" onClick={() => go("checks")}>See the checks</button></p>
      <div className="row"><button type="button" className="btn btn-main grow" onClick={() => go("try")}>Try it</button><button type="button" className="btn grow" onClick={() => go("make")}>Download</button></div>
    </section>
  );
  const open = latest(r.evidence).filter((e) => !notDue(e)).filter((e) => e.result === "FAIL" || e.result === "NOT_RUN" || e.result === "REVIEW_REQUIRED").sort((a, b) => ORDER.indexOf(a.result) - ORDER.indexOf(b.result));
  return (
    <section className={s.card} aria-label="Design not ready">
      <h2>{open[0]?.result === "FAIL" ? "A check failed" : "Not ready yet"}</h2>
      <p className="small">{LEVEL.DRAFT.means}</p>
      {open.length > 0 && <ul>{open.slice(0, 2).map((e) => <li key={e.id}><StatusMark result={e.result} size={15} /><span>{e.title}</span></li>)}{open.length > 2 && <li className="muted">and {open.length - 2} more</li>}</ul>}
      <div className="row"><button type="button" className="btn btn-main grow" onClick={() => go("checks")}>See what is missing</button><button type="button" className="btn" onClick={() => go("try")}>Try it</button></div>
    </section>
  );
}
