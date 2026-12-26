import type { Design } from "@matterwright/ir";
import { buttonCaps, placedParts, sketchSize } from "../lib/geometry";
import s from "./DevicePlan.module.css";

/** Top view of a real design, to scale, with its controls as buttons. */
export function DevicePlan({ design, selected, onSelect, caption }: { design: Design; selected?: string | null; onSelect?: (ref: string) => void; caption?: (ref: string) => string }) {
  const { w, d } = sketchSize(design), ox = (w - design.board.widthMm) / 2, oy = (d - design.board.heightMm) / 2, pad = 3;
  const caps = buttonCaps(design);
  const parts = placedParts(design).filter((p) => p.opening);
  return (
    <div className={s.plan} style={{ aspectRatio: `${w + pad * 2} / ${d + pad * 2}` }}>
      <svg viewBox={`${-pad} ${-pad} ${w + pad * 2} ${d + pad * 2}`} aria-hidden="true">
        <rect className={s.case} width={w} height={d} rx={design.mechanical.cornerRadiusMm} />
        <g transform={`translate(${ox} ${oy})`}>
          {design.board.mountingHoles.map((h, i) => <path key={i} className={s.thin} d={`M${h.x - 2} ${h.y}h4M${h.x} ${h.y - 2}v4`} />)}
          {parts.map((p) => {
            const o = p.opening!, on = selected === p.component.ref, cls = on ? s.on : s.part;
            if (o.purpose === "screen") return <rect key={p.component.ref} className={`${s.glass} ${on ? s.glassOn : ""}`} x={o.x - o.w / 2} y={o.y - o.h / 2} width={o.w} height={o.h} rx=".8" />;
            if (o.shape === "circle") { const r = Math.max(caps.get(p.component.ref) ?? o.w, p.part.mechanical?.accessoryDiameter ?? 0) / 2; return <g key={p.component.ref}><circle className={cls} cx={o.x} cy={o.y} r={r} />{r > 6 && <circle className={s.thin} cx={o.x} cy={o.y} r={r - 2} />}</g>; }
            return <rect key={p.component.ref} className={cls} x={o.x - 9} y={o.y - 9} width="18" height="18" rx="2" />;
          })}
        </g>
      </svg>
      {onSelect && parts.map((p) => {
        const o = p.opening!, r = Math.max(caps.get(p.component.ref) ?? 0, p.part.mechanical?.accessoryDiameter ?? 0, o.w, o.purpose === "keycap" ? 18 : 0), h = Math.max(o.h, o.purpose === "keycap" ? 18 : r === o.w ? o.h : r);
        const pct = (v: number, of: number) => `${(v / (of + pad * 2)) * 100}%`;
        return (
          <button key={p.component.ref} type="button" className={s.hit} aria-pressed={selected === p.component.ref} onClick={() => onSelect(p.component.ref)}
            style={{ left: pct(ox + o.x - r / 2 + pad, w), top: pct(oy + o.y - h / 2 + pad, d), width: pct(r, w), height: pct(h, d) }}>
            <span className={o.purpose === "screen" ? s.light : undefined}>{caption ? caption(p.component.ref) : p.component.label ?? p.component.ref}</span>
          </button>
        );
      })}
    </div>
  );
}
