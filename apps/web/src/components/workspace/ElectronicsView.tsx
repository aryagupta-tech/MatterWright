"use client";
import type { ArtifactView } from "@matterwright/ir";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import useSWR from "swr";
import { call } from "../../lib/api";
import { STEP } from "../../lib/words";
import { Icon } from "../icons";
import { Empty, Segmented, Spinner, Trouble } from "../ui";
import { useWorkspace } from "./context";
import s from "./ElectronicsView.module.css";

type Sheet = "schematic" | "board" | "bottom";
const FILE: Record<Sheet, string> = { schematic: "schematic.svg", board: "board.svg", bottom: "board-bottom.svg" };

export function ElectronicsView() {
  const { revision, mode } = useWorkspace();
  const [sheet, setSheet] = useState<Sheet>("board");
  const file = (k: Sheet) => revision.artifacts.find((a) => a.name === FILE[k]);
  const options = [{ value: "board" as const, label: file("bottom") ? "Board, top" : "Board" }, ...(file("bottom") ? [{ value: "bottom" as const, label: "Board, bottom" }] : []), { value: "schematic" as const, label: mode === "engineer" ? "Schematic" : "Circuit diagram" }];
  const art = file(sheet), node = revision.nodes.find((n) => n.kind === (sheet === "schematic" ? "eda.schematic" : "eda.pcb"));
  return (
    <div className={s.view}>
      <div className={s.pick}><Segmented label="Drawing" value={sheet} onChange={setSheet} options={options} /></div>
      {art ? <Drawing key={art.id} art={art} what={sheet} /> : (
        <div className={s.none}>{node && ["waiting", "queued", "running"].includes(node.status) ? <p className="row" role="status"><Spinner /> {STEP[node.kind].thing} on its way{node.progress ? `. ${node.progress.message}` : ""}</p> : <Empty title={`No ${sheet === "schematic" ? "circuit diagram" : "board drawing"} for this version`}>{node?.error?.message ?? "This step did not finish."}</Empty>}</div>
      )}
    </div>
  );
}

const LAYER: [RegExp, string][] = [[/F\.?_?Cu|copper-?top|top-?copper/i, "Copper, top"], [/B\.?_?Cu|copper-?bottom|bottom-?copper/i, "Copper, bottom"], [/F\.?_?Silk|silk/i, "Printed labels"], [/Edge/i, "Board edge"], [/mask/i, "Coating"], [/track|trace/i, "Tracks"], [/via/i, "Vias"], [/pad/i, "Pads"], [/pour|zone/i, "Ground fill"], [/hole|drill/i, "Holes"], [/ref|label|text/i, "Part names"], [/body|part|comp|court/i, "Part outlines"]];
const layerName = (id: string) => LAYER.find(([re]) => re.test(id))?.[1] ?? id.replace(/[._-]+/g, " ");

/** Drawings come from our own engine, but they are still files: strip anything that could run. */
function parseSvg(text: string): { svg: SVGSVGElement; layers: string[] } | null {
  const doc = new DOMParser().parseFromString(text, "image/svg+xml");
  const svg = doc.documentElement as unknown as SVGSVGElement;
  if (svg.nodeName.toLowerCase() !== "svg" || doc.querySelector("parsererror")) return null;
  svg.querySelectorAll("script,foreignObject,iframe,object,embed,animate,set").forEach((n) => n.remove());
  svg.querySelectorAll("*").forEach((n) => { for (const a of [...n.attributes]) if (/^on/i.test(a.name) || (/href$/i.test(a.name) && !a.value.startsWith("#")) || /url\(\s*['"]?(?!#)/i.test(a.value)) n.removeAttribute(a.name); });
  if (!svg.getAttribute("viewBox")) svg.setAttribute("viewBox", `0 0 ${parseFloat(svg.getAttribute("width") ?? "100")} ${parseFloat(svg.getAttribute("height") ?? "100")}`);
  svg.removeAttribute("width"); svg.removeAttribute("height"); svg.removeAttribute("style");
  svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
  const layers = [...svg.querySelectorAll<SVGGElement>("g[data-layer], g[id]")].filter((g) => !g.parentElement?.closest("g[data-layer], g[id], defs, [data-ref]") && !g.closest("defs")).map((g) => g.dataset.layer ?? g.id);
  return { svg, layers: [...new Set(layers)] };
}

function Drawing({ art, what }: { art: ArtifactView; what: Sheet }) {
  const { select, selected, design } = useWorkspace();
  const { data, error, mutate } = useSWR(["text", art.id], () => call((a) => a.text(art.url)), { revalidateOnFocus: false });
  const parsed = useMemo(() => (data ? parseSvg(data) : null), [data]);
  const frame = useRef<HTMLDivElement>(null), host = useRef<HTMLDivElement>(null);
  const view = useRef({ x: 0, y: 0, k: 1 });
  const [zoom, setZoom] = useState(1);
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());

  const paint = useCallback((smooth = false) => {
    const el = host.current; if (!el) return;
    el.style.transition = smooth && !matchMedia("(prefers-reduced-motion: reduce)").matches ? "transform 0.22s cubic-bezier(0.2,0.7,0.2,1)" : "none";
    el.style.transform = `translate(${view.current.x}px, ${view.current.y}px) scale(${view.current.k})`;
    setZoom(view.current.k);
  }, []);
  const zoomAt = useCallback((factor: number, cx?: number, cy?: number, smooth = false) => {
    const f = frame.current; if (!f) return;
    const r = f.getBoundingClientRect(), v = view.current, px = (cx ?? r.left + r.width / 2) - r.left, py = (cy ?? r.top + r.height / 2) - r.top;
    const k = Math.min(24, Math.max(0.5, v.k * factor)), g = k / v.k;
    view.current = { k, x: px - (px - v.x) * g, y: py - (py - v.y) * g };
    paint(smooth);
  }, [paint]);
  const fit = useCallback(() => { view.current = { x: 0, y: 0, k: 1 }; paint(true); }, [paint]);

  useEffect(() => { const h = host.current; if (h && parsed) { h.replaceChildren(document.importNode(parsed.svg, true)); fit(); } }, [parsed, fit]);
  useEffect(() => {
    host.current?.querySelectorAll<SVGGElement>("g[data-layer], g[id]").forEach((g) => { const id = g.dataset.layer ?? g.id; if (parsed?.layers.includes(id)) g.style.display = hidden.has(id) ? "none" : ""; });
  }, [hidden, parsed]);
  useEffect(() => { host.current?.querySelectorAll<SVGElement>("[data-ref]").forEach((g) => g.toggleAttribute("data-on", g.dataset.ref === selected)); }, [selected, parsed]);

  // React attaches wheel listeners as passive, which cannot stop the page from scrolling.
  useEffect(() => {
    const f = frame.current; if (!f) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey || Math.abs(e.deltaY) >= 40 || e.deltaMode === 1) zoomAt(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0022)), e.clientX, e.clientY);
      else { view.current.x -= e.deltaX; view.current.y -= e.deltaY; paint(); }
    };
    const points = new Map<number, { x: number; y: number }>();
    let moved = 0;
    const down = (e: PointerEvent) => { points.set(e.pointerId, { x: e.clientX, y: e.clientY }); moved = 0; };
    const move = (e: PointerEvent) => {
      const old = points.get(e.pointerId); if (!old) return;
      const other = [...points].find(([id]) => id !== e.pointerId)?.[1];
      if (other) { const was = Math.hypot(old.x - other.x, old.y - other.y), is = Math.hypot(e.clientX - other.x, e.clientY - other.y); if (was > 0) zoomAt(is / was, (e.clientX + other.x) / 2, (e.clientY + other.y) / 2); }
      else { view.current.x += e.clientX - old.x; view.current.y += e.clientY - old.y; paint(); }
      moved += Math.abs(e.clientX - old.x) + Math.abs(e.clientY - old.y);
      if (moved > 5 && !f.hasPointerCapture(e.pointerId)) f.setPointerCapture(e.pointerId);
      points.set(e.pointerId, { x: e.clientX, y: e.clientY });
    };
    const up = (e: PointerEvent) => { if (points.delete(e.pointerId) && moved <= 5 && e.type === "pointerup") { const t = (e.target as Element).closest?.<SVGElement>("[data-ref]")?.dataset.ref; select(t ?? null); } };
    f.addEventListener("wheel", wheel, { passive: false }); f.addEventListener("pointerdown", down); f.addEventListener("pointermove", move); f.addEventListener("pointerup", up); f.addEventListener("pointercancel", up);
    return () => { f.removeEventListener("wheel", wheel); f.removeEventListener("pointerdown", down); f.removeEventListener("pointermove", move); f.removeEventListener("pointerup", up); f.removeEventListener("pointercancel", up); };
  }, [zoomAt, paint, select, parsed]);

  if (error) return <div className={s.none}><Trouble error={error} retry={() => void mutate()} /></div>;
  if (data && !parsed) return <div className={s.none}><Empty title="This drawing could not be opened" action={<a className="btn" href={art.url} download={art.name}>Download the file</a>}>The file is there, but the browser cannot read it as a picture.</Empty></div>;
  const pan = (x: number, y: number) => { view.current.x += x; view.current.y += y; paint(true); };
  return (
    <>
      <div ref={frame} className={s.frame} tabIndex={0} role="group" aria-label={`${what === "schematic" ? "Circuit diagram" : "Circuit board"} of ${design.product.name}. Arrow keys move, plus and minus zoom, zero fits.`}
        onKeyDown={(e) => { const m: Record<string, () => void> = { ArrowLeft: () => pan(60, 0), ArrowRight: () => pan(-60, 0), ArrowUp: () => pan(0, 60), ArrowDown: () => pan(0, -60), "+": () => zoomAt(1.4, undefined, undefined, true), "=": () => zoomAt(1.4, undefined, undefined, true), "-": () => zoomAt(1 / 1.4, undefined, undefined, true), "0": fit }; if (m[e.key]) { e.preventDefault(); m[e.key]!(); } }}>
        {!parsed && <div className={s.none} role="status"><p className="row"><Spinner /> Opening the drawing</p></div>}
        <div ref={host} className={`${s.host} ${what === "schematic" ? s.paper : ""}`} />
      </div>
      <div className={`dock ${s.bar}`}>
        <div className={s.zoom}><button type="button" aria-label="Zoom out" onClick={() => zoomAt(1 / 1.4, undefined, undefined, true)}><Icon name="minus" /></button><output className="dim">{Math.round(zoom * 100)}%</output><button type="button" aria-label="Zoom in" onClick={() => zoomAt(1.4, undefined, undefined, true)}><Icon name="plus" /></button><button type="button" aria-label="Fit to view" onClick={fit}><Icon name="fit" /></button></div>
        {parsed && parsed.layers.length > 1 && what !== "schematic" && <div className={s.layers} role="group" aria-label="Layers">{parsed.layers.map((l) => <button key={l} type="button" aria-pressed={!hidden.has(l)} onClick={() => setHidden((h) => { const n = new Set(h); if (!n.delete(l)) n.add(l); return n; })}>{layerName(l)}</button>)}</div>}
        <a className={`btn btn-sm ${s.dl}`} href={art.url} download={art.name}><Icon name="download" /> Drawing</a>
      </div>
    </>
  );
}
