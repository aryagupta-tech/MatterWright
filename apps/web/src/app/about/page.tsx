"use client";
import useSWR from "swr";
import { Shell } from "../../components/Shell";
import { StatusMark, Trouble } from "../../components/ui";
import { call } from "../../lib/api";
import { LANGUAGES } from "../../lib/languages";
import { LEVEL, LEVELS, RESULT } from "../../lib/words";
import s from "./about.module.css";

const STEPS: [string, string][] = [
  ["You describe it", "Speak or type in your own language. Sarvam turns speech into text and translates it. Your original words are kept beside every requirement."],
  ["It becomes a specification", "Each wish becomes something that can be measured. Anything assumed is marked, and you are asked only what changes the design."],
  ["Parts are chosen and placed", "The design engine picks parts from a small library with sources, connects them and arranges the layout."],
  ["Real files are made", "Freerouting routes the KiCad board. CadQuery models the enclosure. Arm GCC builds firmware with the Pico SDK."],
  ["Separate code checks the files", "Checks read the finished files again with different code from the code that made them. A check that did not run says so."],
  ["People decide", "A qualified reviewer must approve the exact files before a prototype can be built. A lab operator records measurements. You place any real order yourself."],
];
const TOOLS: [string, string][] = [
  ["Sarvam AI", "Speech to text, translation, reading the brief, conversation and spoken replies"],
  ["KiCad 9", "Circuit drawing, circuit board, rule checks and factory files"],
  ["CadQuery and Open CASCADE", "The case as a solid model, measured for fit"],
  ["ngspice", "Simulation of lights and signal edges"],
  ["Raspberry Pi Pico SDK", "Compiles the firmware"],
  ["rp2040js", "Runs the compiled firmware in an emulator, in checks and in Try it"],
];

export default function About() {
  const cap = useSWR("capabilities", () => call((a) => a.capabilities()), { revalidateOnFocus: false });
  const c = cap.data, b = c?.blocks ?? {};
  const max = (k: string) => b[k]?.max;
  return (
    <Shell>
      <article className={`page ${s.about}`}>
        <header><h1>How it works, and where it stops</h1><p className="muted">MatterWright designs a small family of USB-powered devices, and tells you exactly what it has and has not proven about each one.</p></header>
        <section aria-labelledby="h"><h2 id="h">From words to files</h2><ol className={s.steps}>{STEPS.map(([t, d]) => <li key={t}><h3>{t}</h3><p>{d}</p></li>)}</ol></section>
        <section aria-labelledby="w"><h2 id="w">What it can make</h2>
          <Trouble error={cap.error} retry={() => void cap.mutate()} />
          <table className={s.table}><tbody>
            <tr><th scope="row">Devices</th><td>Desk controllers and macro pads, room climate displays, desk lights and indicators</td></tr>
            {c && <tr><th scope="row">Up to</th><td>{[["buttons", "keys"], ["encoders", "knobs"], ["leds", "lights"]].filter(([k]) => max(k!)).map(([k, w]) => `${max(k!)} ${w}`).join(", ")}{max("displays") ? ", one small screen" : ""}{max("climateSensors") ? " and one temperature and humidity sensor" : ""}</td></tr>}
            {c?.electrical && <tr><th scope="row">Power</th><td>{c.electrical.supply}, with {c.electrical.logic} signals on a {c.electrical.layers}-layer board</td></tr>}
            {c?.outputs && <tr><th scope="row">Files you get</th><td>{c.outputs.join(", ")}</td></tr>}
            <tr><th scope="row">Languages</th><td>{LANGUAGES.filter((l) => l.voice).map((l) => l.name).join(", ")} by voice or text. {LANGUAGES.filter((l) => !l.voice).map((l) => l.name).join(", ")} by text.</td></tr>
          </tbody></table>
        </section>
        {c?.prohibited && <section aria-labelledby="n"><h2 id="n">What it will not make</h2><table className={s.table}><thead><tr><th>Not this</th><th>Because</th><th>You could make</th></tr></thead><tbody>{c.prohibited.map((p) => <tr key={p.id}><th scope="row">{p.label}</th><td>{p.why}</td><td>{p.alternative}</td></tr>)}</tbody></table></section>}
        <section aria-labelledby="p"><h2 id="p">What is proven, and what is not</h2>
          <div className={s.two}>
            <div><h3>How to read a check</h3><ul className={s.marks}>{(["PASS", "FAIL", "NOT_RUN", "UNSUPPORTED", "REVIEW_REQUIRED"] as const).map((r) => <li key={r}><StatusMark result={r} /><span><strong>{RESULT[r].label}</strong><br />{{ PASS: "It ran on this exact version and the result is within the limit.", FAIL: "It ran and found a problem. You see the measurement and the limit.", NOT_RUN: "It has not run, so nothing is claimed.", UNSUPPORTED: "There is no tool here that can check it.", REVIEW_REQUIRED: "A person has to decide." }[r]}</span></li>)}</ul></div>
            <div><h3>How far a version has come</h3><ol className={s.levels}>{LEVELS.map((l) => <li key={l}><strong>{LEVEL[l].label}</strong><br />{LEVEL[l].means}</li>)}</ol></div>
          </div>
          <div className={s.not}><h3>Never claimed</h3><ul><li>Certification of any kind. A device you sell needs its own safety and radio testing.</li><li>Strength, heat, drop or radio interference. These are not simulated.</li><li>That emulated firmware is the same as a tested device. Only your own measurements count as physical tests.</li><li>That an estimate is a price. A price is confirmed only when a supplier has quoted it.</li></ul></div>
        </section>
        <section aria-labelledby="t"><h2 id="t">Tools used</h2><table className={s.table}><tbody>{TOOLS.map(([n, d]) => <tr key={n}><th scope="row">{n}</th><td>{d}</td></tr>)}</tbody></table></section>
      </article>
    </Shell>
  );
}
