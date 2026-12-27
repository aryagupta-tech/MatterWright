"use client";
import dynamic from "next/dynamic";
import { useEffect, useMemo, useState } from "react";
import type { ViewAngle } from "../../three/ProductScene";
import { mm, rupees } from "../../lib/format";
import { caseSize, placedParts } from "../../lib/geometry";
import { LEVEL } from "../../lib/words";
import { Icon } from "../icons";
import { Segmented, Slider, Spinner } from "../ui";
import { useWorkspace } from "./context";
import s from "./ProductView.module.css";

const PanelEditor = dynamic(() => import("./PanelEditor"), { ssr: false });
export const ProductScene = dynamic(() => import("../../three/ProductScene"), { ssr: false, loading: () => <div className={s.wait} role="status"><Spinner /> Preparing the 3D view</div> });

/** The finished CAD model, if this version has one. */
export function useAssembly() {
  const { revision } = useWorkspace();
  return revision.artifacts.find((a) => a.name === "assembly.glb")?.url ?? null;
}

export function ProductView() {
  const w = useWorkspace();
  const [editing, setEditing] = useState(false);
  const [explode, setExplode] = useState(0);
  const [xray, setXray] = useState(false);
  const [sizes, setSizes] = useState(true);
  const [angle, setAngle] = useState<[ViewAngle, number]>(["corner", 0]);
  const [broken, setBroken] = useState(false);
  const glb = useAssembly();
  const url = w.shapeEdited || broken ? null : glb;
  // The verifier records the first screen of this exact binary. A draft that
  // needs different firmware has no corresponding picture until it is built.
  const screen = w.shown.firmware.display && !w.proposal?.impact.rebuild.includes("fw.build")
    ? w.revision.artifacts.find((a) => a.node === "verify.firmware" && a.name === "oled-start.png" && a.mediaType === "image/png")?.url ?? null
    : null;
  const size = caseSize(w.shown, w.shapeEdited ? [] : w.revision.evidence);
  const building = w.revision.status === "building", engineer = w.mode === "engineer";

  // Parts under the lid cannot be seen from outside, so choosing one opens the case up.
  const inside = useMemo(() => new Set(placedParts(w.design).filter((p) => !p.opening).map((p) => p.component.ref).concat("pcb")), [w.design]);
  useEffect(() => { if (w.selected && inside.has(w.selected)) setXray(true); }, [w.selected, inside]);

  const canEdit = !w.design.board.keyGrid && w.editable && !building && !w.proposal;
  useEffect(() => { if (!canEdit) setEditing(false); }, [canEdit]);
  if (editing && canEdit) return <PanelEditor close={() => setEditing(false)} />;
  const visible = placedParts(w.design).filter((p) => p.part.category !== "resistor" && p.part.category !== "capacitor");
  return (
    <div className={s.stage}>
      <ProductScene design={w.shown} glbUrl={url} screenUrl={screen} explode={explode} xray={engineer ? xray : !!w.selected && inside.has(w.selected)} sizes={sizes || !engineer} angle={angle[0]} angleKey={angle[1]} selected={w.selected} onSelect={w.select} onLoadError={() => setBroken(true)}
        label={`3D view of ${w.design.product.name}, ${mm(size.w)} by ${mm(size.d)} by ${mm(size.h)} millimetres`} />

      {!url && <p className={s.sketch}>{w.shapeEdited ? "Sketch of your change" : building ? "Sketch while the case is being modelled" : broken ? "Sketch. The finished 3D file could not be opened" : "Sketch. This version has no finished 3D file"}</p>}

      {canEdit && <button className={`btn btn-sm ${s.edit}`} onClick={() => { w.select(null); setEditing(true); }}>Edit shape</button>}
      <div className={`${s.angles} ${engineer ? "" : s.onFocus}`} role="group" aria-label="Point of view">
        {(["corner", "top", "front"] as const).map((a) => <button key={a} type="button" onClick={() => setAngle([a, angle[1] + 1])} aria-pressed={angle[0] === a}>{{ corner: "Corner", top: "Top", front: "Front" }[a]}</button>)}
      </div>

      <div className={`dock ${s.tools}`}>
        <div className={s.explode}><Slider label="Take apart" value={explode} min={0} max={1} step={0.01} format={(v) => `${Math.round(v * 100)}%`} onChange={setExplode} /></div>
        {engineer && <button type="button" className={s.toggle} aria-pressed={xray} onClick={() => setXray(!xray)}><Icon name="eye" /> See through</button>}
        {engineer && <button type="button" className={s.toggle} aria-pressed={sizes} onClick={() => setSizes(!sizes)}><Icon name="dim" /> Sizes</button>}
        <label className={`${s.find} ${engineer ? "" : s.onFocus}`}><span className="sr">Pick a part</span>
          <select className="input" value={w.selected ?? ""} onChange={(e) => w.select(e.target.value || null)}>
            <option value="">Pick a part</option>
            {visible.map((p) => <option key={p.component.ref} value={p.component.ref}>{p.component.label ? `${p.component.label} (${p.part.name})` : p.part.name}</option>)}
            <option value="pcb">Circuit board</option>
          </select>
        </label>
      </div>

      {engineer && <dl className={s.block} aria-label="Title block">
        <div className={s.wide}><dt>Size{size.measured ? "" : ", planned"}</dt><dd>{mm(size.w)} × {mm(size.d)} × {mm(size.h)} mm</dd></div>
        <div><dt>Cost, est.</dt><dd>{rupees(w.shown.manufacturing.costModel.unitUsd)}</dd></div>
        <button type="button" onClick={() => w.go("checks")}><span>Status</span><strong>{building ? "Building" : LEVEL[w.revision.level].label}</strong></button>
      </dl>}
    </div>
  );
}
