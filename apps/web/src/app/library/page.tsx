"use client";
import type { ProjectCard } from "@matterwright/ir";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import useSWR from "swr";
import { Icon } from "../../components/icons";
import { Members } from "../../components/Members";
import { Shell } from "../../components/Shell";
import { Empty, Sheet, Spinner, Trouble } from "../../components/ui";
import { ApiFailure, call } from "../../lib/api";
import { when } from "../../lib/format";
import { useAction, useMe, useProject } from "../../lib/hooks";
import { LEVEL, STAGE } from "../../lib/words";
import s from "./library.module.css";

export default function Library() {
  const { data: me, error: meError, mutate: again } = useMe();
  const list = useSWR<ProjectCard[], ApiFailure>(me ? ["projects"] : null, () => call((a) => a.projects()));
  const [q, setQ] = useState("");
  const shown = (list.data ?? []).filter((p) => `${p.name} ${p.summary}`.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <Shell>
      <div className="page">
        <div className="page-head"><h1>Projects</h1><div className="row grow" style={{ justifyContent: "flex-end" }}>{(list.data?.length ?? 0) > 5 && <label style={{ maxWidth: 260 }} className="grow"><span className="sr">Find a project</span><input className="input" type="search" placeholder="Find a project" value={q} onChange={(e) => setQ(e.target.value)} /></label>}<Link className="btn btn-main" href="/">New project</Link></div></div>
        {me === null && <Empty title="No projects here yet" action={<div className="row"><Link className="btn btn-main" href="/">Describe a device</Link><Link className="btn" href="/login?next=/library">Sign in</Link></div>}>Sign in to see your projects, or start one without an account.</Empty>}
        <Trouble error={meError ?? list.error} retry={() => { void again(); void list.mutate(); }} />
        {me && !list.data && !list.error && <div role="status" aria-label="Loading projects" className="stack">{[0, 1, 2].map((i) => <div key={i} className="skeleton" style={{ height: 66 }} />)}</div>}
        {list.data?.length === 0 && <Empty title="No projects yet" action={<Link className="btn btn-main" href="/">Describe a device</Link>}>Say or type what you want to make, and it will be kept here.</Empty>}
        {list.data && list.data.length > 0 && <ul className={s.list}>{shown.map((p) => <Row key={p.id} p={p} refresh={() => void list.mutate()} guest={me?.user.guest ?? true} />)}</ul>}
        {list.data && list.data.length > 0 && !shown.length && <p className="muted">Nothing matches “{q}”.</p>}
      </div>
    </Shell>
  );
}

function Row({ p, refresh, guest }: { p: ProjectCard; refresh: () => void; guest: boolean }) {
  const router = useRouter();
  const [people, setPeople] = useState(false), [removing, setRemoving] = useState(false);
  const copy = useAction(async () => { const n = await call((a) => a.duplicate(p.id)); refresh(); router.push(`/p/${n.id}`); });
  const remove = useAction(async () => { await call((a) => a.deleteProject(p.id)); setRemoving(false); refresh(); });
  return (
    <li>
      <div className={s.row}>
        <Link href={`/p/${p.id}`} className={s.main}><strong>{p.name}</strong><span className="muted small">{p.summary}</span></Link>
        <span className="small">{p.level ? LEVEL[p.level].label : STAGE[p.stage]}</span>
        <span className="muted small">{when(p.updatedAt)}</span>
        <span className={s.act}>
          <button type="button" className="btn btn-quiet btn-icon btn-sm" title="Duplicate" aria-label={`Duplicate ${p.name}`} disabled={copy.busy} onClick={() => void copy.run()}><Icon name="copy" /></button>
          {!guest && <button type="button" className="btn btn-quiet btn-icon btn-sm" title="People" aria-label={`People on ${p.name}`} onClick={() => setPeople(true)}><Icon name="people" /></button>}
          <button type="button" className="btn btn-quiet btn-icon btn-sm" title="Delete" aria-label={`Delete ${p.name}`} onClick={() => setRemoving(true)}><Icon name="close" /></button>
        </span>
      </div>
      <Trouble error={copy.error} />
      <Sheet title="People on this project" open={people} onClose={() => setPeople(false)}>{people && <People id={p.id} />}</Sheet>
      <Sheet title={`Delete ${p.name}?`} open={removing} onClose={() => setRemoving(false)}>
        <p>Every version, file and result in this project is removed. This cannot be undone.</p>
        <Trouble error={remove.error} />
        <div className="row"><button type="button" className="btn" onClick={() => setRemoving(false)}>Keep it</button><button type="button" className="btn btn-main" disabled={remove.busy} onClick={() => void remove.run()}>Delete the project</button></div>
      </Sheet>
    </li>
  );
}

/** The list does not carry the viewer's role, so read it from the project itself. */
function People({ id }: { id: string }) {
  const { data, error } = useProject(id);
  return data ? <Members projectId={id} role={data.role} /> : error ? <Trouble error={error} /> : <p className="row muted" role="status"><Spinner /> Loading</p>;
}
