"use client";
import { Decal, panelBoard, panelParts, panelProblem, planCase, type Design, type Panel } from "@matterwright/ir";
import { Canvas, useThree } from "@react-three/fiber";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { placedParts } from "../../lib/geometry";
import { buildSketch } from "../../three/sketch";
import { disposeModel } from "../../three/model";
import { attachPrint } from "../../three/decal";
import { useWorkspace } from "./context";
import s from "./PanelEditor.module.css";

const snap = (v: number) => Math.round(v * 2) / 2;
const clamp = (v: number, low: number, high: number) => Math.min(high, Math.max(low, v));
const mm = (v: number) => Number(v.toFixed(2));
const panelOf = (d: Design): Panel => d.board.panel ?? { widthMm: d.board.widthMm, heightMm: d.board.heightMm, moves: [] };

function Model({ design, zoom }: { design: Design; zoom: number }) {
  const { camera, invalidate } = useThree();
  useLayoutEffect(() => { camera.zoom = zoom; camera.updateProjectionMatrix(); invalidate(); }, [zoom, camera, invalidate]);
  const scene = useMemo(() => {
    const model = buildSketch(design);
    // Face the lid straight on even when the underside is sloped.
    model.children[0]!.rotation.x = 0;
    model.scale.setScalar(1000);
    return model;
  }, [design]);
  useLayoutEffect(() => {
    const detach = attachPrint(scene.getObjectByName("enclosure_top")!, design, true);
    invalidate();
    return () => { detach?.(); disposeModel(scene); };
  }, [design, scene, invalidate]);
  return <primitive object={scene} />;
}

/** Convert text or a small PNG into ink locally. Only a binary mask is saved. */
async function artwork(input: string | File) {
  const canvas = document.createElement("canvas");
  const g = canvas.getContext("2d")!;
  if (typeof input === "string") {
    g.font = "bold 32px sans-serif";
    const width = Math.ceil(g.measureText(input).width) + 4;
    canvas.width = Math.min(160, width); canvas.height = 40;
    g.font = "bold 32px sans-serif"; g.fillText(input, 2, 31, canvas.width - 4);
  } else {
    const header = new DataView(await input.slice(0, 24).arrayBuffer());
    if (input.size > 1048576 || header.byteLength < 24 || header.getUint32(0) !== 0x89504e47 || header.getUint32(4) !== 0x0d0a1a0a ||
        header.getUint32(12) !== 0x49484452 || header.getUint32(16) > 2048 || header.getUint32(20) > 2048) throw Error("Choose a PNG up to 1 MB and 2048 × 2048 pixels.");
    const image = await createImageBitmap(input);
    const scale = Math.min(160 / image.width, 48 / image.height);
    canvas.width = Math.max(1, Math.round(image.width * scale)); canvas.height = Math.max(1, Math.round(image.height * scale));
    g.drawImage(image, 0, 0, canvas.width, canvas.height); image.close();
  }
  const { width, height } = canvas, pixels = g.getImageData(0, 0, width, height).data;
  const rows = Array.from({ length: height }, (_, y) => Array.from({ length: width }, (_, x) => {
    const i = (y * width + x) * 4;
    return pixels[i + 3]! >= 100 && pixels[i]! + pixels[i + 1]! + pixels[i + 2]! < 520 ? "1" : "0";
  }).join(""));
  if (!rows.some((row) => row.includes("1"))) throw Error("Use dark artwork on white or transparent pixels.");
  const heightMm = typeof input === "string" ? 4 : 9;
  const widthMm = mm(clamp(width / height * heightMm, 3, 36));
  return { rows, widthMm, heightMm };
}

interface Drag { ref: string; x: number; y: number; zoom: number; design: Design }
export default function PanelEditor({ close }: { close: () => void }) {
  const w = useWorkspace(), d = w.shown, b = d.board, m = d.mechanical;
  const area = useRef<HTMLDivElement>(null), drag = useRef<Drag | null>(null);
  const [box, setBox] = useState({ width: 0, height: 0 });
  const [note, setNote] = useState(""), [text, setText] = useState(""), [printing, setPrinting] = useState(false);
  const [held, setHeld] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const observer = new ResizeObserver(([e]) => { if (e) setBox({ width: e.contentRect.width, height: e.contentRect.height }); });
    observer.observe(area.current!);
    return () => observer.disconnect();
  }, []);
  const plan = planCase(d), width = plan.widthMm, depth = b.heightMm + 2 * (plan.gapMm + plan.wallMm);
  const zoom = held && drag.current ? drag.current.zoom : Math.max(0.1, Math.min((box.width - 82) / width, (box.height - 78) / depth, 10));
  const parts = placedParts(d).filter((p) => p.opening && /^(SW|ENC|DS|LED)\d+$/.test(p.component.ref));
  const problem = (board: Design["board"], decal: Decal | undefined, radius: number) => panelProblem(board, panelParts(d), decal, radius);
  function move(start: Drag, dx: number, dy: number) {
    const { ref, design } = start;
    const base = design.board, old = design.mechanical;
    let panel = panelOf(design), decal = old.decal, radius = old.cornerRadiusMm;
    if (ref === "corner") radius = clamp(snap(radius + dx), 0.5, Math.min(20, Math.floor(Math.min(width, depth) / 3)));
    else if (ref === "width") panel = { ...panel, widthMm: clamp(snap(base.widthMm + dx), 20, 210) };
    else if (ref === "depth") panel = { ...panel, heightMm: clamp(snap(base.heightMm + dy), 20, 210) };
    else if (ref === "print" && decal) decal = { ...decal, x: mm(decal.x + snap(dx)), y: mm(decal.y + snap(dy)) };
    else {
      const p = base.placements.find((x) => x.ref === ref);
      if (!p) return;
      const next = { ref, x: mm(p.x + snap(dx)), y: mm(p.y + snap(dy)) };
      panel = { ...panel, moves: [...panel.moves.filter((p) => p.ref !== ref), next].sort((a, b) => a.ref.localeCompare(b.ref)) };
    }
    const board = ref === "corner" || ref === "print" ? base : panelBoard(base, panel);
    const issue = problem(board, decal, radius);
    setNote(issue ?? "");
    if (issue) return;
    if (ref === "corner") w.editCase({ cornerRadiusMm: radius });
    else if (ref === "print" && decal) w.edit({ op: "set_decal", decal });
    else w.edit({ op: "set_panel", panel });
  }
  function handle(ref: string, label: string, x: number, y: number, kind: string, wide = 0, tall = 0) {
    const finish = () => { drag.current = null; setHeld(false); };
    return <button key={ref} type="button" className={s.handle} data-kind={kind} aria-label={label} title={label}
      style={{ left: box.width / 2 + x * zoom, top: box.height / 2 + y * zoom, ...(wide ? { width: Math.max(24, wide * zoom), height: Math.max(24, tall * zoom) } : {}) }}
      onPointerDown={(e) => {
        if (drag.current || e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { ref, x: e.clientX, y: e.clientY, zoom, design: d }; setHeld(true); setNote("");
      }}
      onPointerMove={(e) => {
        const a = drag.current;
        if (!a || a.ref !== ref || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
        const size = ref === "width" || ref === "depth" ? 2 : 1;
        move(a, size * (e.clientX - a.x) / a.zoom, size * (e.clientY - a.y) / a.zoom);
      }}
      onPointerUp={finish} onLostPointerCapture={finish}
      onKeyDown={(e) => {
        if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
        e.preventDefault();
        const step = e.shiftKey ? 2 : 0.5;
        move({ ref, x: 0, y: 0, zoom, design: d }, e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0, e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0);
      }}>{kind === "width" ? "↔" : kind === "depth" ? "↕" : kind === "corner" ? "↷" : ""}</button>;
  }
  async function add(input: string | File) {
    try {
      const art = await artwork(input);
      if (!area.current) return;
      for (let y = 3; y <= b.heightMm; y++) for (let x = 3; x <= b.widthMm; x++) {
        const a = { ...art, x, y, ink: m.decal?.ink ?? "black" as const };
        if (problem(b, a, m.cornerRadiusMm)) continue;
        w.edit({ op: "set_decal", decal: Decal.parse(a) }); setPrinting(false); setNote(""); return;
      }
      setNote("No room on the lid. Enlarge the case or use a shorter label.");
    } catch (err) { setNote(err instanceof Error ? err.message : "Cannot read this image."); }
  }
  const a = m.decal;
  return <div className={s.editor}>
    <div className={s.head}><strong>Shape</strong><span className="dim">{mm(width)} × {mm(depth)} mm · R{m.cornerRadiusMm}</span><button className="btn btn-sm" onClick={close}>Done</button></div>
    <div ref={area} className={s.area}>
      {box.width > 0 && <Canvas orthographic frameloop="demand" camera={{ position: [0, 300, 0], rotation: [-Math.PI / 2, 0, 0], up: [0, 0, -1], near: 1, far: 700 }} dpr={[1, 2]}>
        <hemisphereLight intensity={1.7} /><directionalLight position={[-60, 100, -40]} intensity={2.1} />
        <Model design={d} zoom={zoom} />
      </Canvas>}
      {parts.map((p) => {
        const o = p.opening!, ref = p.component.ref;
        const dia = ref.startsWith("ENC") ? 16 : ref.startsWith("SW") ? 12 : 0;
        return handle(ref, `Move ${ref}`, o.x - b.widthMm / 2, o.y - b.heightMm / 2, o.shape, dia || o.w, dia || o.h);
      })}
      {a && handle("print", "Move lid print", a.x - b.widthMm / 2, a.y - b.heightMm / 2, "rect", a.widthMm, a.heightMm)}
      {handle("width", "Resize width", width / 2, 0, "width")}
      {handle("depth", "Resize depth", 0, depth / 2, "depth")}
      {handle("corner", "Round corners", m.cornerRadiusMm - width / 2, -depth / 2, "corner")}
    </div>
    <div className={s.foot}>
      <p role="status" data-warning={!!note}>{note || (printing ? "Single-colour decal · dark PNG on white or transparent" : "Drag a control or handle, or use the arrow keys.")}</p>
      <div className={s.row}>
        {printing ? <>
          <input aria-label="Lid text" className="input" maxLength={14} placeholder="Lid text" value={text} onChange={(e) => setText(e.target.value)} />
          <button className="btn btn-sm" disabled={!text.trim()} onClick={() => void add(text.trim())}>Add</button>
          <button className="btn btn-sm" onClick={() => file.current?.click()}>PNG</button>
          <input hidden ref={file} type="file" accept="image/png" onChange={(e) => { const selected = e.target.files?.[0]; if (selected) void add(selected); e.target.value = ""; }} />
          <button className="btn btn-sm" aria-label="Cancel print" onClick={() => setPrinting(false)}>×</button>
        </> : <>
          <button className="btn btn-sm" onClick={() => { setNote(""); setPrinting(true); }}>{a ? "Replace" : "Text or logo"}</button>
          {a && <><button className="btn btn-sm" onClick={() => w.edit({ op: "set_decal", decal: { ...a, ink: a.ink === "black" ? "white" : "black" } })}>Invert</button>
          <button className="btn btn-sm" onClick={() => { w.edit({ op: "set_decal", decal: null }); setNote(""); }}>Remove</button></>}
          {!a && b.panel && <button className="btn btn-sm" onClick={() => { w.edit({ op: "set_panel", panel: null }); close(); }}>Auto layout</button>}
        </>}
      </div>
    </div>
  </div>;
}
