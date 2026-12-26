"use client";
import type { ProjectView } from "@matterwright/ir";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState, useRef } from "react";
import { ApiFailure, type StreamState } from "../../lib/api";
import { useMedia, usePref, useProject, useProjectEvents, useRevision } from "../../lib/hooks";
import { canEdit, LEVEL, ROLE } from "../../lib/words";
import { Icon } from "../icons";
import { Members } from "../Members";
import { Account, Logo, ModeTags, ThemeButton } from "../Shell";
import { Empty, Notice, Segmented, Sheet, Spinner, Trouble } from "../ui";
import { ChecksView } from "./ChecksView";
import { useWorkspace, WorkspaceProvider, type Mode, type View } from "./context";
import { CostView } from "./CostView";
import { DataView } from "./DataView";
import { ElectronicsView } from "./ElectronicsView";
import { Flow } from "./Flow";
import { HistoryView } from "./HistoryView";
import { Inspector } from "./Inspector";
import { KeysView } from "./KeysView";
import { MakeView } from "./MakeView";
import { ProductView } from "./ProductView";
import { Talk } from "./Talk";
import { TryView } from "./TryView";
import s from "./Workspace.module.css";

const VIEWS: { id: View; creator: string; engineer: string; only?: Mode }[] = [
  { id: "product", creator: "Product", engineer: "Product" },
  { id: "try", creator: "Try it", engineer: "Try it" },
  { id: "keys", creator: "Keys", engineer: "Firmware" },
  { id: "electronics", creator: "Electronics", engineer: "Schematic and board" },
  { id: "checks", creator: "Checks", engineer: "Checks" },
  { id: "cost", creator: "Cost", engineer: "Cost" },
  { id: "history", creator: "History", engineer: "History" },
  { id: "make", creator: "Make", engineer: "Make" },
  { id: "data", creator: "Data", engineer: "Data", only: "engineer" },
];
const isView = (v: string | null): v is View => VIEWS.some((x) => x.id === v);

export function Workspace({ id }: { id: string }) {
  const project = useProject(id);
  const stream = useProjectEvents(id, !!project.data);
  const params = useSearchParams(), router = useRouter(), path = usePathname();
  const rev = params.get("version");
  const revisionId = rev && project.data?.revisions.some((r) => r.id === rev) ? rev : project.data?.headRevisionId;
  const revision = useRevision(revisionId);
  const [mode, setMode] = usePref<Mode>("mode", "creator");
  const asked = params.get("view");
  const view: View = isView(asked) && !(asked === "data" && mode === "creator") ? asked : "product";
  const p = project.data;
  useEffect(() => { if (p) document.title = `${p.name} · MatterWright`; }, [p?.name, p]);

  const setParam = (key: string, value: string | null) => {
    const q = new URLSearchParams(params.toString());
    if (value) q.set(key, value); else q.delete(key);
    router.push(q.size ? `${path}?${q}` : path, { scroll: false });
  };
  // On a phone the row of views is wider than the screen, so the open one is brought into sight.
  const tabs = useRef<HTMLUListElement>(null), ready = !!revision.data;
  useEffect(() => {
    const row = tabs.current, on = row?.querySelector<HTMLElement>("[aria-current]");
    if (row && on) row.scrollTo({ left: on.offsetLeft - (row.clientWidth - on.offsetWidth) / 2 });
  }, [view, ready]);

  if (project.error && !p) return <Bare><Missing error={project.error} retry={() => void project.mutate()} /></Bare>;
  if (!p) return <Bare><div className={s.loading} role="status"><Spinner /> Opening the project</div></Bare>;
  if (!revisionId) return <div className={s.app}><Header project={p} stream={stream} /><main id="main" className={s.flow}><Flow project={p} /></main></div>;
  if (!revision.data) return <div className={s.app}><Header project={p} stream={stream} /><main id="main" className={s.flow}>{revision.error ? <div className="page"><Trouble error={revision.error} retry={() => void revision.mutate()} /></div> : <div className={s.loading} role="status"><Spinner /> Opening the design</div>}</main></div>;

  return (
    <WorkspaceProvider project={p} revision={revision.data} mode={mode} view={view} go={(v) => setParam("view", v === "product" ? null : v)} openRevision={(r) => setParam("version", r === p.headRevisionId ? null : r)}>
      <div className={s.app}>
        <Header project={p} stream={stream} />
        <nav className={s.tabs} aria-label="Views of this project">
          <ul ref={tabs}>{VIEWS.filter((v) => !v.only || v.only === mode).map((v) => <li key={v.id}><button type="button" aria-current={v.id === view ? "page" : undefined} onClick={() => setParam("view", v.id === "product" ? null : v.id)}>{v[mode]}</button></li>)}</ul>
          <div className={s.mode}><Segmented label="How much detail to show" value={mode} onChange={setMode} options={[{ value: "creator", label: "Creator", title: "Plain words and visual controls" }, { value: "engineer", label: "Engineer", title: "Adds nets, pins, hashes and raw files" }]} /></div>
        </nav>
        <Body />
      </div>
    </WorkspaceProvider>
  );
}

const WITH_PANEL: View[] = ["product", "electronics"];

function Body() {
  const w = useWorkspace();
  const wide = useMedia("(min-width: 1240px)");
  const [tab, setTab] = useState<"design" | "talk">("design");
  const panel = WITH_PANEL.includes(w.view);
  const talk = <Talk onProposal={() => { setTab("design"); if (!panel) w.go("product"); }} />;
  const centre = { product: <ProductView />, electronics: <ElectronicsView />, keys: <KeysView />, try: <TryView />, checks: <ChecksView />, cost: <CostView />, history: <HistoryView />, make: <MakeView />, data: <DataView /> }[w.view];
  useEffect(() => { if (w.selected || w.proposal) setTab("design"); }, [w.selected, w.proposal]);
  return (
    <main id="main" className={`${s.body} ${panel ? s.withPanel : s.full} ${wide ? s.wide : ""}`}>
      {wide && panel && <aside className={s.talk} aria-label="Conversation">{talk}</aside>}
      <section className={panel ? s.centre : s.scroll} aria-label={VIEWS.find((v) => v.id === w.view)![w.mode]}>
        {w.readOnlyReason && <div className={s.banner}><Notice action={!w.isHead && <button type="button" className="btn btn-sm" onClick={() => w.openRevision(null)}>Go to latest</button>}><p>{w.readOnlyReason}</p></Notice></div>}
        {centre}
      </section>
      {panel && (
        <aside className={s.side} aria-label={wide || tab === "design" ? "Design controls" : "Conversation"}>
          {!wide && <div className={s.sideTabs} role="tablist"><button type="button" role="tab" aria-selected={tab === "design"} onClick={() => setTab("design")}><Icon name="adjust" /> Adjust</button><button type="button" role="tab" aria-selected={tab === "talk"} onClick={() => setTab("talk")}><Icon name="talk" /> Talk</button></div>}
          {wide || tab === "design" ? <Inspector /> : talk}
        </aside>
      )}
    </main>
  );
}

function Header({ project, stream }: { project: ProjectView; stream: StreamState }) {
  const [people, setPeople] = useState(false);
  const head = project.revisions.find((r) => r.id === project.headRevisionId);
  return (
    <header className={s.header}>
      <Logo compact />
      <div className={s.name}>
        <h1>{project.name}</h1>
        {head && <span className="muted small dim">Version {head.number}<span className={s.wideOnly}>, {LEVEL[head.level].label.toLowerCase()}</span></span>}
      </div>
      <div className={s.headRight}>
        {stream === "reconnecting" && <span className="tag" role="status"><Spinner size={12} /> Reconnecting</span>}
        {!canEdit(project.role) && <span className="tag" title={ROLE[project.role].can}>{ROLE[project.role].label}</span>}
        <ModeTags />
        <Link href="/library" className={`btn btn-quiet btn-sm ${s.wideOnly}`}>Projects</Link>
        <button type="button" className="btn btn-quiet btn-icon btn-sm" aria-label="People on this project" onClick={() => setPeople(true)}><Icon name="people" /></button>
        <span className={s.wideOnly}><ThemeButton /></span>
        <Account />
      </div>
      <Sheet title="People on this project" open={people} onClose={() => setPeople(false)}><Members projectId={project.id} role={project.role} /></Sheet>
    </header>
  );
}

function Bare({ children }: { children: React.ReactNode }) {
  return <div className={s.app}><header className={s.header}><Logo /><div className={s.headRight}><ModeTags /><ThemeButton /><Account /></div></header><main id="main" className={s.flow}>{children}</main></div>;
}
function Missing({ error, retry }: { error: ApiFailure; retry: () => void }) {
  const denied = error.status === 401 || error.status === 403, gone = error.status === 404;
  return (
    <div className="page">
      <Empty title={denied ? "You do not have access to this project" : gone ? "This project is not here" : "The project could not be opened"} action={<div className="row wrap">{!denied && !gone && <button type="button" className="btn btn-main" onClick={retry}>Try again</button>}{denied && <Link className="btn btn-main" href="/login">Sign in with another account</Link>}<Link className="btn" href="/library">See your projects</Link></div>}>
        {denied ? "Ask its owner to add you, or sign in with the account they invited." : gone ? "It may have been a guest project that expired, or the link may be incomplete." : error.message}
      </Empty>
    </div>
  );
}
