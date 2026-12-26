import s from "./DeviceSketch.module.css";

export interface SketchSpec { w: number; d: number; r?: number; keys?: [cols: number, rows: number, x: number, y: number]; knob?: [number, number, number]; screen?: [x: number, y: number, w: number, h: number]; lights?: [number, number][]; vents?: [number, number]; notes: { text: string; at: [number, number]; to: [number, number]; side: "left" | "right" }[] }

/**
 * A plan-view line drawing that ties words in a brief to the thing they become.
 * It is an illustration, not a design, so it carries no measurements.
 */
export function DeviceSketch({ spec, lang }: { spec: SketchSpec; lang: string }) {
  const { w, d, r = 7 } = spec, ox = (240 - w) / 2, oy = 32 + (88 - d) / 2;
  return (
    <svg viewBox="0 0 240 152" className={s.svg} aria-hidden="true">
      <g transform={`translate(${ox} ${oy})`}>
        <rect className={s.body} width={w} height={d} rx={r} />
        <rect className={s.thin} x="3" y="3" width={w - 6} height={d - 6} rx={Math.max(1, r - 3)} />
        {spec.keys && Array.from({ length: spec.keys[0] * spec.keys[1] }, (_, i) => {
          const [cols, , x, y] = spec.keys!;
          const kx = x + (i % cols) * 21, ky = y + Math.floor(i / cols) * 21;
          return <g key={i} className={s.key}><rect x={kx} y={ky} width="18" height="18" rx="2.5" /><rect className={s.thin} x={kx + 3} y={ky + 2} width="12" height="12" rx="2" /></g>;
        })}
        {spec.knob && <g className={s.key}><circle cx={spec.knob[0]} cy={spec.knob[1]} r={spec.knob[2]} /><circle className={s.thin} cx={spec.knob[0]} cy={spec.knob[1]} r={spec.knob[2] - 3} /><path d={`M${spec.knob[0]} ${spec.knob[1] - spec.knob[2] + 1}v5`} /></g>}
        {spec.screen && <g className={s.screen}><rect x={spec.screen[0]} y={spec.screen[1]} width={spec.screen[2]} height={spec.screen[3]} rx="1" /><path d={`M${spec.screen[0] + 5} ${spec.screen[1] + spec.screen[3] / 2 - 3}h${spec.screen[2] * 0.5}M${spec.screen[0] + 5} ${spec.screen[1] + spec.screen[3] / 2 + 3}h${spec.screen[2] * 0.3}`} /></g>}
        {spec.lights?.map(([x, y], i) => <g key={i} className={s.light}><circle cx={x} cy={y} r="5.5" /><path d={`M${x - 9} ${y}h18M${x} ${y - 9}v18`} /></g>)}
        {spec.vents && Array.from({ length: 5 }, (_, i) => <path key={i} className={s.line} d={`M${spec.vents![0]} ${spec.vents![1] + i * 4.5}h20`} />)}
        <path className={s.centre} d={`M${w / 2} -8V${d + 8}M-8 ${d / 2}H${w + 8}`} />
      </g>
      {spec.notes.map((n) => {
        const x = n.at[0] + ox, y = n.at[1] + oy, end = n.side === "left" ? 4 : 236;
        return (
          <g key={n.text} className={s.note}>
            <path d={`M${x} ${y}L${n.to[0]} ${n.to[1]}H${end}`} /><circle cx={x} cy={y} r="1.8" />
            <text x={end} y={n.to[1] - 5} textAnchor={n.side === "left" ? "start" : "end"} lang={lang}>{n.text}</text>
          </g>
        );
      })}
    </svg>
  );
}
