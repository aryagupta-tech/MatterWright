import { htmlLang, textDir, type Language } from "../lib/languages";
import s from "./LanguagePicker.module.css";

// Small, layered travel prints. The left half stays clear for the script sample.
const scenes = {
  en: "clock", hi: "gate", bn: "bridge", ta: "beacon", te: "arches", kn: "palace",
  ml: "lagoon", mr: "harbour", gu: "kites", pa: "fields", od: "tower", as: "hills",
  brx: "fields", doi: "peaks", kok: "beacon", ks: "lake", mai: "kites", mni: "lake",
  ne: "peaks", sa: "tower", sat: "hills", sd: "kites", ur: "arches",
} as const;

type Scene = typeof scenes[keyof typeof scenes];

function Palm({ x, y, scale = 1 }: { x: number; y: number; scale?: number }) {
  return <g transform={`translate(${x} ${y}) scale(${scale})`}>
    <path d="M-5 0Q4-19 0-39Q8-22 0 0" fill="#9e5737" />
    <path fill="#186256" d="M0-37q-17-7-19 8l7-5 1 2 11-5q-12 1-10 13l10-11q4 8 14 9l-6-9 12 4q-5-12-19-7 9-5 10-10-9 0-12 9-6-12-15-8z" />
  </g>;
}

function City({ scene }: { scene: Scene }) {
  return <>
    <path fill="#829fa6" d="M128 85v-6h11v-5h12V62h2v12h6v-7h13v-6h11v10h12V54h10v15h16v-8h38V51h14v9h10V46h9v19h10v22Z" />
    <path fill="#486979" d="M159 85V73h13l7-7 7 7h15V59h4v-4h3v8h35v9h17V57h12v16h9V61h11v6h9v18Z" />
    {scene === "clock" && <g>
      <path fill="#415463" d="M181 84V60l4-13 4 13v6h14v-7l4-9 4 9v25h-30M256 84V66h12V55l4-14 4 14v29Z" />
      <path fill="#dda066" d="M178 84V68h82v16zM218 84V28h25v56z" />
      <path fill="#a65a36" d="M236 30h7v54h-7zM216 45h29v4h-29zM216 29h29v-3h-29z" />
      <path fill="#153749" d="M216 26l9-10 5-16 5 16 10 10zM219 23V13l3 9m16 0 3-9v11" />
      <path fill="#33807b" d="M230 4v13l8 8h-18l7-9Z" />
      <g fill="#ffefbc" stroke="#453d3c" strokeWidth="1.5"><circle cx="228" cy="37" r="7" /><path d="M228 32v5l4 2" fill="none" /></g>
      <path stroke="#714634" strokeWidth="2" strokeDasharray="2 3" d="M221 54h15m-15 4h15m-15 4h15m-15 4h15M182 74h31m32 0h14" />
    </g>}
    {(scene === "gate" || scene === "harbour") && <g fill="#db7748">
      <path fillRule="evenodd" d="M191 85V45h9V32h-4v-5h9v-6h42v6h9v5h-4v13h9v40h-22V60a13 13 0 0 0-26 0v25Zm12-50v9h46v-9Z" />
      <path fill="#ad4e36" d="M247 32h5v13h9v38h-10V49h-4ZM186 81h30v5h-30zm50 0h29v5h-29zM197 31h58v3h-58z" />
      <path fill="#ffbb69" d="M191 45h70v4h-70zM196 27h60v3h-60zM200 34h50v10h-50z" />
      <path fill="none" stroke="#a94830" strokeWidth="2" d="M209 81V60a17 17 0 0 1 34 0v21M205 38h42" />
      {scene === "harbour" && [188, 253].map(x => <g key={x} transform={`translate(${x} 0)`}>
        <path d="M0 83V34h15v49Z" /><path fill="#753e32" d="M-2 34Q0 24 7 24q9 1 10 10ZM4 77V57q3-7 7 0v20Z" />
        <path stroke="#ffe29b" strokeWidth="3" d="M0 38h15M0 47h15" />
      </g>)}
    </g>}
    {(scene === "arches" || scene === "palace") && <g>
      <path fill="#d58850" fillRule="evenodd" d="M193 83V37h72v46h-23V65q-1-8-13-14-13 6-13 14v18ZM204 40v6h50v-6z" />
      {scene === "palace" && <path fill="#ad4436" d="M207 37q-1-13 9-14 1-10 13-15 11 4 13 15 10 1 9 14Z" />}
      {[190, 252].map(x => <g key={x} transform={`translate(${x} 0)`}>
        <path fill="#f7c379" d="M0 83V34h4V22h2V12h6v10h2v12h4v49Z" />
        <path fill="#923f28" d="M3 15q-1-5 6-10 7 5 6 10ZM6 78V51q3-7 6 0v27Z" />
        <path stroke="#a6532f" strokeWidth="3" d="M2 23h14M0 35h18M0 43h18" />
      </g>)}
      <path stroke="#744437" strokeWidth="5" strokeDasharray="3 3" d="M211 43h40" />
    </g>}
    {scene === "tower" && <g>
      {[0, 1, 2, 3, 4, 5, 6].map(i => <g key={i} transform={`translate(${201 + 3.5 * i} ${75 - i * 9})`}>
        <rect y="-6" width={60 - i * 7} height="11" fill="#df8245" />
        <path stroke="#713d36" strokeWidth="4" strokeDasharray="3 4" d={`M3 0h${54 - i * 7}`} />
        <path stroke="#ffc569" strokeWidth="3" d={`M-3-5h${66 - i * 7}`} />
      </g>)}
      <path fill="#aa4432" d="M221 16l4-7h12l4 7ZM224 84V72a7 7 0 0 1 14 0v12" />
    </g>}
    {[160, 181, 274, 291].map((x, i) => <g key={x} fill={i % 2 ? "#1b5d57" : "#418477"}>
      <rect x={x} y="66" width="2" height="20" /><circle cx={x} cy={i % 2 ? 72 : 67} r={i % 2 ? 10 : 13} />
    </g>)}
  </>;
}

function Landscape({ scene }: { scene: Scene }) {
  const snowy = scene === "peaks" || scene === "lake";
  return <>
    <path fill="#88b5b7" d="M72 88q60-11 92-30l30-17 19 17 35-30 54 39v21Z" />
    {snowy && <g>
      <path fill="#4e7893" d="M137 83l81-72 41 46 17-24 35 38v16Z" />
      <path fill="#295974" d="M218 11l-7 29 9 18-28 20 67-21Z" />
      <path fill="#fff9e5" d="M182 43l36-32 28 32-22-14-3 8-6-13-13 17 2-9zM259 57l17-24 18 20-16-9-4 6-1-6Z" />
    </g>}
    <path fill="#4b9174" d="M65 86q72-17 138-17t106-23v42Z" />
    <path fill="#20675e" d="M91 86c71-1 85-40 153-17l55 13v5Z" />
    {snowy && [157, 171, 187, 267, 287, 295].map((x, i) => <path key={x} fill="#143f4d" transform={`translate(${x} 82) scale(${0.5 + i / 9})`} d="M-9 0l6-12h-4l5-11h-3l5-18 6 18H3l5 11H4L10 0Z" />)}
    {scene === "beacon" && <g>
      <path fill="#fff0ca" d="M218 82l7-56h14l8 56Z" />
      <path fill="#d85034" d="M219 68l2-12h22l2 12ZM223 44l2-11h15l2 11ZM221 17l11-9 11 9Z" />
      <path stroke="#173c4e" strokeWidth="3" fill="#ffd21f" d="M225 17h14v10h-14zM220 27h24m-12 10v4m0 17v4" />
    </g>}
    {(scene === "lagoon" || scene === "beacon") && <><Palm x={185} y={83} scale={0.75} /><Palm x={275} y={83} scale={1.3} /><Palm x={293} y={81} scale={0.9} /></>}
    {scene === "bridge" && <g stroke="#2a485d" fill="none">
      <path strokeWidth="3" d="M131 71h172M160 81l14-55 8 55m80 0 8-55 14 55M129 68l45-42 37 19h23l36-19 36 27" />
      <path strokeWidth="1.4" d="M138 70l20-23 10 23 9-38 13 38 10-30 11 30 10-25 12 25 9-30 13 30 13-38 12 38 9-26 10 26" />
    </g>}
    {scene === "hills" && <g>
      <path fill="#9fbe63" d="M140 84q38-39 79-22t81-14v39Z" />
      <path stroke="#367357" fill="none" strokeWidth="3" d="M170 84q29-16 57-9t84-16m-121 26q91-6 121-17m-51 16 45-6" />
      <Palm x={245} y={72} scale={0.8} /><Palm x={263} y={68} scale={1.15} />
    </g>}
    {["fields", "kites"].includes(scene) && <g>
      <path fill="#d6b536" d="M-2 86q66-16 126-7t182-22v30Z" />
      <path fill="#f7d86b" d="M123 86q83-26 180-9v10Z" />
      <path fill="#fff2be" d="M207 74V57l14-11 14 11v17Z" />
      <path fill="#994832" d="M201 58l20-16 20 16ZM218 74V63h7v11Z" />
      <path fill="#155b52" d="M182 78q6-20 22-8 12 13 40-1t68 1v15H177Z" />
      <path fill="#1a534c" d="M251 75V36h3v39Z" /><circle fill="#367461" cx="252" cy="44" r="14" />
      {scene === "kites" && <g className={s.kite}><path fill="none" stroke="#8d5533" d="M205 31q-15 4-8 13t-12 9" /><path fill="#c03f32" d="M193 16l14-5 8 12-10 10Z" /><path fill="#ffb332" d="M193 16l22 7-10 10Z" /></g>}
    </g>}
  </>;
}

export function Postcard({ language, confirmed, scenery = false }: { language: Language; confirmed: boolean; scenery?: boolean }) {
  const scene = scenes[language.code.split("-")[0] as keyof typeof scenes] ?? "hills";
  const water = ["bridge", "beacon", "lagoon", "lake", "harbour"].includes(scene);
  const city = ["clock", "gate", "arches", "harbour", "palace", "tower"].includes(scene);
  return <div className={s.print} data-scenery={scenery} aria-hidden="true" key={language.code}>
    <svg viewBox="0 0 300 100" preserveAspectRatio="none">
      <circle cx={scene === "clock" ? 198 : 259} cy="35" r="24" fill="#ffbc38" />
      <path className={s.cloud} fill="#fff" opacity=".7" d="M109 36q0-5 9-5 9-16 21-2 12-3 17 7Zm139-15q5-6 12-5 11-14 20 0 10-1 14 5Z" />
      <path className={s.birds} fill="none" stroke="#25455e" strokeWidth="1.4" d="M157 24q4-1 7 3 1-4 6-5m3-9q3 0 5 3 2-3 5-3m-41 6q4 0 5 2 2-4 5-3" />
      <g className={s.skyline}>{city ? <City scene={scene} /> : <Landscape scene={scene} />}</g>
      {water ? <>
        <path fill="#479caa" d="M0 82h300v18H0z" />
        <path stroke="#a9e2d4" strokeWidth="1.5" d="M0 87h41m7 0h27m-59 7h56m97-6h44m-13 5h18m10 0h34m-3-6h45m-32 9h23" />
        <g className={s.boat}>
          <path fill="#143649" d="M81 83h71l-7 7H92Z" />
          <path fill="#ffbb44" d="M95 83V72h39l8 11Z" />
          <path stroke="#304958" strokeWidth="5" strokeDasharray="5 3" d="M99 78h35" />
          <path stroke="#ca4d32" strokeWidth="3" d="M92 72h44" />
          <path stroke="white" d="M71 91h82" />
        </g>
      </> : <>
        <path fill="#15394a" d="M0 84h300v16H0z" />
        <path stroke="#b8c6c3" strokeDasharray="12 8" d="M0 94h300" />
        <g className={s.train}>
          <path fill="#ffdf67" stroke="#16394a" strokeWidth="1.4" d="M24 88V74q0-4 4-4h78q10 0 20 15v3Z" />
          <path stroke="#164155" strokeWidth="7" strokeDasharray="6 3" d="M29 78h72" />
          <path fill="#164155" d="M105 74h7l7 8h-14Z" />
          <path stroke="#d55132" strokeWidth="3" d="M25 85h99" />
          <path stroke="#0f2333" strokeWidth="4" strokeDasharray="7 16" d="M30 89h88" />
        </g>
      </>}
    </svg>
    {!scenery && <div className={s.caption}>
      <span>{confirmed ? "Writing in" : "Input language"}</span>
      <bdi lang={htmlLang(language.code)} dir={textDir(language.code)}>{language.own}</bdi>
    </div>}
  </div>;
}
