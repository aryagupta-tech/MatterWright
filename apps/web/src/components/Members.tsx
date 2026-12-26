"use client";
import type { Role } from "@matterwright/ir";
import { useState } from "react";
import useSWR from "swr";
import { call } from "../lib/api";
import { useAction, useMe } from "../lib/hooks";
import { ROLE } from "../lib/words";
import { Spinner, Trouble } from "./ui";

export function Members({ projectId, role }: { projectId: string; role: Role }) {
  const { data, error, mutate } = useSWR(["members", projectId], () => call((a) => a.members(projectId)));
  const { data: me } = useMe();
  const remove = useAction(async (userId: string) => {
    await call((a) => a.removeMember(projectId, userId));
    if (userId === me?.user.id) location.href = "/library"; else await mutate();
  });
  const [email, setEmail] = useState(""), [as, setAs] = useState<Exclude<Role, "owner">>("reviewer");
  const add = useAction(async () => { await mutate(await call((a) => a.addMember(projectId, { email: email.trim(), role: as })), { revalidate: false }); setEmail(""); });
  return (
    <>
      <Trouble error={error} retry={() => void mutate()} />
      {!data && !error && <p className="row muted" role="status"><Spinner /> Loading</p>}
      {data && <ul className="stack">{data.map((m) => <li key={m.id} className="row between"><span><strong>{m.name ?? m.email}</strong>{m.name && m.email && <><br /><span className="muted small">{m.email}</span></>}</span><span className="row"><span className="tag" title={ROLE[m.role].can}>{ROLE[m.role].label}</span>
        {m.role !== "owner" && (role === "owner" || m.id === me?.user.id) && <button type="button" className="btn btn-sm" disabled={remove.busy} aria-label={m.id === me?.user.id ? "Leave this project" : `Remove ${m.name ?? m.email}`} onClick={() => void remove.run(m.id)}>{m.id === me?.user.id ? "Leave" : "Remove"}</button>}</span></li>)}</ul>}
      <Trouble error={remove.error} />
      {role === "owner" ? (
        <form className="stack" style={{ borderTop: "1px solid var(--line)", paddingTop: 14 }} onSubmit={(e) => { e.preventDefault(); void add.run(); }}>
          <label className="field"><span>Add someone by email</span><input className="input" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} /><span className="hint">They need a MatterWright account first.</span></label>
          <label className="field"><span>They can</span><select className="input" value={as} onChange={(e) => setAs(e.target.value as typeof as)}>{(["engineer", "reviewer", "viewer"] as const).map((r) => <option key={r} value={r}>{ROLE[r].label}. {ROLE[r].can}</option>)}</select></label>
          <Trouble error={add.error} />
          <button className="btn btn-main" disabled={add.busy || !email.trim()}>{add.busy ? "Adding" : "Add to project"}</button>
        </form>
      ) : <p className="muted small">Only the owner can add people.</p>}
    </>
  );
}
