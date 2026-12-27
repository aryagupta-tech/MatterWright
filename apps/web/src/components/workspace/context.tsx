"use client";
import { panelBoard, type Design, type Operation, type ProjectView, type ProposalView, type RevisionView } from "@matterwright/ir";
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { mutate } from "swr";
import { ApiFailure, call } from "../../lib/api";
import { useAction } from "../../lib/hooks";
import { canEdit } from "../../lib/words";

export type View = "product" | "electronics" | "keys" | "try" | "checks" | "cost" | "history" | "make" | "data";
export type Mode = "creator" | "engineer";
/** The three parts of the Make view. */
export type MakeTab = "files" | "test" | "order";
type Patch = Extract<Operation, { op: "set_mechanical" }>["patch"];

/** Edits to the same thing replace each other, so a slider leaves one operation behind, not fifty. */
const slot = (o: Operation) => {
  switch (o.op) {
    case "set_binding": return `${o.op}:${o.ref}:${o.event}${o.layer ? `:${o.layer}` : ""}`;
    case "set_label": case "set_led_mode": return `${o.op}:${o.ref}`;
    case "set_requirement_value": return `${o.op}:${o.requirementId}`;
    case "swap_part": return `${o.op}:${o.fromPartId}`;
    default: return o.op;
  }
};
/** Only shape settings can be redrawn in the browser; everything else needs the server to re-plan. */
function sketchWith(d: Design, draft: Operation[]): Design {
  const patch = draft.find((o): o is Extract<Operation, { op: "set_mechanical" }> => o.op === "set_mechanical")?.patch;
  const panel = draft.find((o) => o.op === "set_panel")?.panel;
  const print = draft.find((o) => o.op === "set_decal");
  if (!patch && !panel && !print) return d;
  const { processId: _p, ...shape } = patch ?? {};
  const mechanical = { ...d.mechanical, ...shape };
  if (print) mechanical.decal = print.decal ?? undefined;
  return { ...d, board: panel ? panelBoard(d.board, panel) : d.board, mechanical };
}

interface Ctx {
  project: ProjectView; revision: RevisionView; design: Design;
  /** The design with unsaved shape and colour edits applied, for instant feedback only. */
  shown: Design; shapeEdited: boolean;
  isHead: boolean; editable: boolean; readOnlyReason: string | null;
  mode: Mode; view: View; go: (v: View) => void;
  selected: string | null; select: (ref: string | null) => void;
  draft: Operation[]; edit: (o: Operation) => void; editCase: (p: Patch) => void; clearDraft: () => void;
  proposal: ProposalView | null; setProposal: (p: ProposalView | null) => void;
  preview: (ops?: Operation[]) => Promise<void>; apply: () => Promise<void>; discard: () => Promise<void>;
  busy: "preview" | "apply" | "discard" | null; error: Error | null; clearError: () => void;
  openRevision: (id: string | null) => void;
  makeTab: MakeTab; setMakeTab: (t: MakeTab) => void;
}
const C = createContext<Ctx | null>(null);
export const useWorkspace = () => { const c = useContext(C); if (!c) throw new Error("useWorkspace outside its provider"); return c; };

export function WorkspaceProvider({ project, revision, mode, view, go, openRevision, children }: { project: ProjectView; revision: RevisionView; mode: Mode; view: View; go: (v: View) => void; openRevision: (id: string | null) => void; children: ReactNode }) {
  const [selected, select] = useState<string | null>(null);
  const [makeTab, setMakeTab] = useState<MakeTab>("files");
  const [draft, setDraft] = useState<Operation[]>([]);
  const [proposal, setProposal] = useState<ProposalView | null>(null);
  const design = revision.design;
  const isHead = project.headRevisionId === revision.id;
  const readOnlyReason = !canEdit(project.role) ? "You can look at this project but not change it. Ask the owner for access." : !isHead ? "This is an older version. Go back to the latest one to make changes." : null;

  const edit = useCallback((o: Operation) => { setProposal(null); setDraft((d) => [...d.filter((x) => slot(x) !== slot(o)), o]); }, []);
  const editCase = useCallback((patch: Patch) => {
    setProposal(null);
    setDraft((d) => {
      const old = d.find((x): x is Extract<Operation, { op: "set_mechanical" }> => x.op === "set_mechanical");
      return [...d.filter((x) => x !== old), { op: "set_mechanical", patch: { ...old?.patch, ...patch } }];
    });
  }, []);

  const recover = (e: unknown) => { if (e instanceof ApiFailure && e.code === "stale_head") void mutate(["project", project.id]); throw e; };
  const previewing = useAction(async (ops?: Operation[]) => {
    const operations = ops ?? draft;
    if (operations.length) setProposal(await call((a) => a.propose(project.id, { operations, expectedHead: revision.id })).catch(recover));
  });
  const applying = useAction(async () => {
    if (!proposal) return;
    const next = await call((a) => a.accept(proposal.id, revision.id)).catch(recover);
    await mutate(["revision", next.id], next, { revalidate: false });
    setDraft([]); setProposal(null);
    openRevision(null);
    await mutate(["project", project.id]);
    // The key editor has nothing to say about a build, so a beginner goes back to where it is shown.
    if (mode === "creator" && view === "keys") go("product");
  });
  const discarding = useAction(async () => {
    const p = proposal;
    setProposal(null); setDraft([]);
    if (p) await call((a) => a.reject(p.id, revision.id)).catch(recover);
  });

  const shown = useMemo(() => proposal?.design ?? sketchWith(design, proposal?.operations ?? draft), [design, draft, proposal]);
  const shapeEdited = useMemo(() => {
    const shape = (d: Design) => { const { color: _c, finish: _f, decal: _a, ...m } = d.mechanical; return JSON.stringify([m, d.board.widthMm, d.board.heightMm, d.board.placements, d.components.map((c) => c.partId)]); };
    return shape(shown) !== shape(design);
  }, [shown, design]);
  const value: Ctx = {
    project, revision, design, shown, shapeEdited, isHead, editable: !readOnlyReason, readOnlyReason, mode, view, go, selected, select, draft, edit, editCase, clearDraft: () => setDraft([]), proposal, setProposal,
    preview: async (ops) => { await previewing.run(ops); }, apply: async () => { await applying.run(); }, discard: async () => { await discarding.run(); },
    busy: previewing.busy ? "preview" : applying.busy ? "apply" : discarding.busy ? "discard" : null,
    error: previewing.error ?? applying.error ?? discarding.error, clearError: () => { previewing.clear(); applying.clear(); discarding.clear(); }, openRevision, makeTab, setMakeTab,
  };
  return <C.Provider value={value}>{children}</C.Provider>;
}
