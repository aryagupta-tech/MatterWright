"use client";
import type { ProjectView } from "@matterwright/ir";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState, useRef } from "react";
import { ApiFailure, type StreamState } from "../../lib/api";
import { useMedia, usePref, useProject, useProjectEvents, useRevision } from "../../lib/hooks";
import { canEdit, LEVEL, ROLE } from "../../lib/words";
import { Icon } from "../icons";
import { Logo, ModeTags, StudioMenu } from "../Shell";
import { Empty, Notice, Segmented, Spinner, Trouble } from "../ui";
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
import { StatusCard } from "./StatusCard";
import { Talk } from "./Talk";
import { TryView } from "./TryView";
import s from "./Workspace.module.css";

/** `basic` views are always in the row. In Creator mode the others join it only while they are open, so old links and the buttons that lead to them still work. */
const VIEWS: { id: View; creator: string; engineer: string; basic?: true }[] = [
  { id: "product", creator: "Product", engineer: "Product", basic: true },
  { id: "try", creator: "Try it", engineer: "Try it", basic: true },
  { id: "keys", creator: "Keys", engineer: "Firmware" },
  { id: "electronics", creator: "Electronics", engineer: "Schematic and board" },
  { id: "checks", creator: "Checks", engineer: "Checks" },
  { id: "cost", creator: "Cost", engineer: "Cost", basic: true },
  { id: "history", creator: "History", engineer: "History" },
  { id: "make", creator: "Download", engineer: "Make", basic: true },
  { id: "data", creator: "Data", engineer: "Data" },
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
  const view: View = isView(asked) ? asked : "product";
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

  const modes = <Segmented label="How much detail to show" value={mode} onChange={setMode} options={[{ value: "creator", label: "Creator", title: "Plain words and visual controls" }, { value: "engineer", label: "Engineer", title: "Adds nets, pins, hashes and raw files" }]} />;
  return (
    <WorkspaceProvider project={p} revision={revision.data} mode={mode} view={view} go={(v) => setParam("view", v === "product" ? null : v)} openRevision={(r) => setParam("version", r === p.headRevisionId ? null : r)}>
      <div className={s.app}>
        <Header project={p} stream={stream} onStatus={() => setParam("view", "checks")} />
        <nav className={s.tabs} aria-label="Views of this project">
          <ul ref={tabs}>{VIEWS.filter((v) => v.basic || mode === "engineer" || v.id === view).map((v) => <li key={v.id}><button type="button" aria-current={v.id === view ? "page" : undefined} onClick={() => setParam("view", v.id === "product" ? null : v.id)}>{v[mode]}</button></li>)}</ul>
          <div className={s.mode}>{modes}</div>
        </nav>
        <Body key={p.id} />
        <div className={s.modeBelow}><span className="muted small">Detail</span>{modes}</div>
      </div>
    </WorkspaceProvider>
  );
}

const WITH_PANEL: View[] = ["product", "electronics"];

function Body() {
  const w = useWorkspace();
  const [columns] = usePref<"2" | "3">("columns", "3");
  const wide = useMedia("(min-width: 1240px)") && columns === "3";
  const [tab, setTab] = useState<"design" | "talk">("design");
  const panel = WITH_PANEL.includes(w.view);
  const [message, setMessage] = useState("");
  // The state of the design steps aside while a part or a change is being looked at.
  const calm = !w.selected && !w.proposal, building = w.revision.status === "building";
  // Nothing can be adjusted during a build, so a narrow screen shows the conversation instead of an empty panel.
  const waiting = calm && building;
  // On a phone the panel is below the device. A proposal is brought to the top of the screen, and a build starts from the device.
  const phone = useMedia("(max-width: 860px)"), side = useRef<HTMLElement>(null), proposal = w.proposal?.id;
  const was = useRef({ proposal, building });
  useEffect(() => {
    const before = was.current;
    was.current = { proposal, building };
    if (!phone) return;
    if (building && !before.building) window.scrollTo({ top: 0 });
    else if (proposal && proposal !== before.proposal) side.current?.scrollIntoView({ block: "start" });
  }, [phone, proposal, building]);
  const talk = <Talk text={message} setText={setMessage} onProposal={() => { setTab("design"); if (!panel) w.go("product"); }} />;
  const centre = { product: <ProductView />, electronics: <ElectronicsView />, keys: <KeysView />, try: <TryView />, checks: <ChecksView />, cost: <CostView />, history: <HistoryView />, make: <MakeView />, data: <DataView /> }[w.view];
  useEffect(() => { if (w.selected || w.proposal) setTab("design"); }, [w.selected, w.proposal]);
  return (
    <main id="main" className={`${s.body} ${panel ? s.withPanel : s.full} ${wide ? s.wide : ""} ${w.view === "product" ? s.product : ""}`}>
      {wide && panel && <aside className={s.talk} aria-label="Conversation">{talk}</aside>}
      <section className={panel ? s.centre : s.scroll} aria-label={VIEWS.find((v) => v.id === w.view)![w.mode]}>
        {w.readOnlyReason && <div className={s.banner}><Notice action={!w.isHead && <button type="button" className="btn btn-sm" onClick={() => w.openRevision(null)}>Go to latest</button>}><p>{w.readOnlyReason}</p></Notice></div>}
        {centre}
      </section>
      {panel && (
        <aside ref={side} className={s.side} aria-label={wide || (tab === "design" && !waiting) ? "Design controls" : "Conversation"}>
          {calm && <StatusCard />}
          {calm && !building && <h2 className={s.change}>Change it</h2>}
          {!wide && !waiting && <div className={s.sideTabs} role="tablist"><button type="button" role="tab" aria-selected={tab === "design"} onClick={() => setTab("design")}><Icon name="adjust" /> Adjust</button><button type="button" role="tab" aria-selected={tab === "talk"} onClick={() => setTab("talk")}><Icon name="talk" /> Talk</button></div>}
          {wide || (tab === "design" && !waiting) ? <Inspector /> : talk}
        </aside>
      )}
    </main>
  );
}

function Header({ project, stream, onStatus }: { project: ProjectView; stream: StreamState; onStatus?: () => void }) {
  const head = project.revisions.find((r) => r.id === project.headRevisionId);
  return (
    <header className={s.header}>
      <Logo compact />
      <div className={s.name}>
        <h1>{project.name}</h1>
        {head && <button type="button" className={`muted small dim ${s.status}`} title="See the checks" disabled={!onStatus} onClick={onStatus}>Version {head.number}, {head.status === "building" ? "building" : LEVEL[head.level].label.toLowerCase()}</button>}
      </div>
      <div className={s.headRight}>
        {stream === "reconnecting" && <span className="tag" role="status"><Spinner size={12} /> Reconnecting</span>}
        {!canEdit(project.role) && <span className="tag" title={ROLE[project.role].can}>{ROLE[project.role].label}</span>}
        <ModeTags />
        <Link href="/library" className={`btn btn-quiet btn-sm ${s.wideOnly}`}>Projects</Link>
        <StudioMenu workspace />
      </div>
    </header>
  );
}

function Bare({ children }: { children: React.ReactNode }) {
  return <div className={s.app}><header className={s.header}><Logo /><div className={s.headRight}><ModeTags /><StudioMenu /></div></header><main id="main" className={s.flow}>{children}</main></div>;
}
function Missing({ error, retry }: { error: ApiFailure; retry: () => void }) {
  const denied = error.status === 401 || error.status === 403, gone = error.status === 404;
  return (
    <div className="page">
      <Empty title={denied ? "You do not have access to this project" : gone ? "This project is not here" : "The project could not be opened"} action={<div className="row wrap">{!denied && !gone && <button type="button" className="btn btn-main" onClick={retry}>Try again</button>}<Link className="btn" href="/library">See your projects</Link></div>}>
        {denied ? "It belongs to someone else. Projects are private to the browser they were made in." : gone ? "Projects are private to the browser they were made in and are kept for 30 days. The link may also be incomplete." : error.message}
      </Empty>
    </div>
  );
}
