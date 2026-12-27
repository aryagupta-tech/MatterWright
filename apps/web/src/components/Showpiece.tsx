"use client";
import type { Design } from "@matterwright/ir";
import dynamic from "next/dynamic";
import { useEffect, useMemo, useState } from "react";
import useSWR from "swr";
import { PALETTES } from "../lib/palettes";
import { Icon } from "./icons";
import s from "./Showpiece.module.css";

const ProductScene = dynamic(() => import("../three/ProductScene"), { ssr: false });
const same = { revalidateOnFocus: false, revalidateIfStale: false, revalidateOnReconnect: false };

/**
 * A device the engines really made from one of the example briefs: its design
 * file and CAD model, saved from a build. A picture stands in until the 3D view
 * is ready, and stays where there is no 3D.
 */
export function Showpiece({ slug, name }: { slug: string; name: string }) {
  const [live, setLive] = useState(false);
  const [ready, setReady] = useState<string | null>(null);
  const [apart, setApart] = useState(0);
  const [paint, setPaint] = useState<number | null>(null);
  // The 3D code is large, so the page settles first.
  useEffect(() => {
    if (!document.createElement("canvas").getContext("webgl2")) return;
    const t = setTimeout(() => setLive(true), 350);
    return () => clearTimeout(t);
  }, []);
  const { data } = useSWR<Design>(live ? `/devices/${slug}.json` : null, async (u: string) => { const r = await fetch(u); if (!r.ok) throw new Error(u); return r.json(); }, same);
  const design = useMemo(() => (data && paint !== null ? { ...data, mechanical: { ...data.mechanical, color: PALETTES[paint]!.color } } : data), [data, paint]);
  const shown = ready === slug;
  return (
    <figure className={s.piece} aria-label={`${name}, made by MatterWright`}>
      <div className={s.view} data-ready={shown || undefined}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img key={slug} src={`/devices/${slug}.webp?v=2`} alt={shown ? "" : name} width={1240} height={1000} fetchPriority="high" />
        {design && <div className={s.model}><ProductScene key={slug} design={design} glbUrl={`/devices/${slug}.glb?v=2`} screenUrl={`/devices/${slug}.screen.png`} bare sizes={false} explode={apart} onReady={() => setReady(slug)} onSelect={() => setApart((v) => (v > 0.5 ? 0 : 1))} label={`3D view of ${name}. Drag to turn it, click to take it apart.`} /></div>}
      </div>
      <figcaption className={`dock ${s.dial}`}>
        <div className={s.head}>
          <strong>{name}</strong><span className="muted small">{shown && <span className={s.turn}>Drag to rotate</span>}</span>
          {shown && (apart > 0 || paint !== null) && <button type="button" className="link small" onClick={() => { setApart(0); setPaint(null); }}>Reset</button>}
        </div>
        {shown && (
          <div className={s.row}>
            <label className={s.scrub} style={{ "--fill": `${apart * 100}%` } as React.CSSProperties}>
              <Icon name="layers" /> Take apart <output className="dim">{Math.round(apart * 100)}%</output>
              <input type="range" min={0} max={1} step={0.01} value={apart} aria-valuetext={`${Math.round(apart * 100)}%`} onChange={(e) => setApart(Number(e.target.value))} />
            </label>
            <div className={s.paints} role="group" aria-label="Case colours">
              {PALETTES.map((p, i) => <button key={p.name} type="button" aria-label={p.name} title={p.name} aria-pressed={paint === i} onClick={() => setPaint(paint === i ? null : i)}><i style={{ background: `linear-gradient(135deg, ${p.color.body} 50%, ${p.color.accent} 50%)` }} /></button>)}
            </div>
          </div>
        )}
      </figcaption>
    </figure>
  );
}
