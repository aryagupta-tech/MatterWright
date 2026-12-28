"use client";
import useSWR from "swr";
import { Shell } from "../../components/Shell";
import { StatusMark, Trouble } from "../../components/ui";
import { call } from "../../lib/api";
import { LANGUAGES } from "../../lib/languages";
import { LEVEL, LEVELS, RESULT } from "../../lib/words";
import s from "./about.module.css";

const STEPS: [string, string][] = [
  ["Describe it", "Speak or type in your own language. You are asked only what changes the design."],
  ["Choose a design", "Compare price and size, and pick one. You can change it later by talking or with the controls."],
  ["Get the files", "A circuit board, a printable case and firmware you can try in your browser. Separate code then checks the finished files."],
];
const TOOLS: [string, string][] = [
  ["Sarvam AI", "Speech to text, translation, reading the brief, conversation and spoken replies"],
  ["KiCad 9", "Circuit drawing, circuit board, rule checks and factory files. Freerouting routes the board"],
  ["CadQuery and Open CASCADE", "The case as a solid model, measured for fit"],
  ["ngspice", "Simulation of lights and signal edges"],
  ["Raspberry Pi Pico SDK", "Compiles the firmware, with Arm GCC"],
  ["rp2040js", "Runs the compiled firmware in an emulator, in checks and in Try it"],
];

export default function About() {
  const cap = useSWR("capabilities", () => call((a) => a.capabilities()), { revalidateOnFocus: false });
  const c = cap.data, b = c?.blocks ?? {};
  const parts = ([["buttons", "keys"], ["encoders", "knobs"], ["leds", "lights"], ["displays", "small screen"], ["climateSensors", "temperature and humidity sensor"], ["lightSensors", "light sensor"], ["buzzers", "buzzer"]] as const).flatMap(([k, w]) => (b[k]?.max ? [`${b[k].max} ${w}`] : []));
  const limits = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0];
  return (
    <Shell>
      <article className={`page ${s.about}`}>
        <h1>How it works</h1>
        <ol className={s.steps}>{STEPS.map(([t, d]) => <li key={t}><h2>{t}</h2><p>{d}</p></li>)}</ol>
        <Trouble error={cap.error} retry={() => void cap.mutate()} />
        <div className={s.two}>
          <section aria-labelledby="w"><h2 id="w">What it can make</h2>
            <p>Small devices powered by USB: desk controllers, macro pads, keyboards of up to 60 keys, room climate displays and desk lights.</p>
            {limits && <p className="muted">Up to {limits}.</p>}
          </section>
          {c?.prohibited && <section aria-labelledby="n"><h2 id="n">What it will not make</h2>
            <ul className={s.not}>{c.prohibited.map((p) => <li key={p.id}>{p.label}</li>)}</ul>
          </section>}
        </div>
        <section className={s.proof} aria-labelledby="p"><h2 id="p">What a check proves</h2>
          <p><strong>Passed</strong> means the finished files met a limit when separate code read them. A check that did not run says so.</p>
          <p>It does not mean anyone has built the device or that it is safe to sell. Strength, heat, drops and radio interference are not tested. Prices are estimates until a supplier quotes.</p>
          <p>Before a prototype can be built, a qualified reviewer must approve the exact files.</p>
        </section>
        <div>
          {c?.prohibited && <details className={s.more}><summary>Why some devices are refused</summary><table className={s.table}><thead><tr><th>Not this</th><th>Because</th><th>You could make</th></tr></thead><tbody>{c.prohibited.map((p) => <tr key={p.id}><th scope="row">{p.label}</th><td>{p.why}</td><td>{p.alternative}</td></tr>)}</tbody></table></details>}
          <details className={s.more}><summary>Limits to know before you order parts</summary><ul className={s.limits}>
            <li>Nothing is certified. A device you sell needs its own safety and radio testing.</li>
            <li>Strength, heat, drop and radio interference are not simulated.</li>
            <li>Emulated firmware is not a tested device. Only your own measurements count as physical tests, and a lab operator records them.</li>
            <li>An estimate is not a price. A price is confirmed only when a supplier has quoted it.</li>
            <li>You place any real order yourself.</li>
          </ul></details>
          <details className={s.more}><summary>What each check result means</summary><div className={s.two}>
            <div><h3>One check</h3><ul className={s.marks}>{(["PASS", "FAIL", "NOT_RUN", "UNSUPPORTED", "REVIEW_REQUIRED"] as const).map((r) => <li key={r}><StatusMark result={r} /><span><strong>{RESULT[r].label}</strong><br />{{ PASS: "It ran on this exact version and the result is within the limit.", FAIL: "It ran and found a problem. You see the measurement and the limit.", NOT_RUN: "It has not run, so nothing is claimed.", UNSUPPORTED: "There is no tool here that can check it.", REVIEW_REQUIRED: "A person has to decide." }[r]}</span></li>)}</ul></div>
            <div><h3>A whole version</h3><ol className={s.levels}>{LEVELS.map((l) => <li key={l}><strong>{LEVEL[l].label}</strong><br />{LEVEL[l].means}</li>)}</ol></div>
          </div></details>
          <details className={s.more}><summary>Files, languages and tools</summary><table className={s.table}><tbody>
            {c?.outputs && <tr><th scope="row">Files you get</th><td>{c.outputs.join(", ")}</td></tr>}
            {c?.electrical && <tr><th scope="row">Power</th><td>{c.electrical.supply}, with {c.electrical.logic} signals on a {c.electrical.layers}-layer board</td></tr>}
            <tr><th scope="row">Languages</th><td>{LANGUAGES.filter((l) => l.voice).map((l) => l.name).join(", ")} by voice or text. {LANGUAGES.filter((l) => !l.voice).map((l) => l.name).join(", ")} by text.</td></tr>
            {TOOLS.map(([n, d]) => <tr key={n}><th scope="row">{n}</th><td>{d}</td></tr>)}
          </tbody></table></details>
        </div>
      </article>
    </Shell>
  );
}
