import type { CheckOutcome, Design } from "@matterwright/ir";
import { checkKeySpacing, isKeyboard } from "./keyboard.ts";

/** Reads the exported artifacts themselves and compares them with the IR. */
export interface ArtifactTexts { netlist?: string; placementCsv?: string; bomCsv?: string; configHeader?: string; geometry?: unknown }

type Finding = CheckOutcome["findings"][number];

function done(checkId: string, title: string, file: string, findings: Finding[] | null, pass: string): CheckOutcome {
  const base = { checkId, title, method: "static-analysis" as const, measurements: [], assumptions: [], limitations: [], evidenceFiles: [file] };
  if (findings === null) return { ...base, result: "NOT_RUN", findings: [], explanation: `${file} was not available to read.` };
  return { ...base, result: findings.length ? "FAIL" : "PASS", findings, explanation: findings.length ? findings.slice(0, 3).map((f) => f.message).join(" ") : pass };
}
const err = (message: string, refs: string[] = []): Finding => ({ message, severity: "error", refs });

/** Minimal S-expression reader, enough for KiCad's netlist export. */
export type Sexp = string | Sexp[];
export function parseSexp(text: string): Sexp[] {
  const stack: Sexp[][] = [[]];
  const re = /\s+|\(|\)|"((?:[^"\\]|\\.)*)"|[^\s()"]+/gy;
  let m: RegExpExecArray | null;
  while (re.lastIndex < text.length && (m = re.exec(text))) {
    const t = m[0];
    if (t === "(") stack.push([]);
    else if (t === ")") { const top = stack.pop(); if (!top || !stack.length) throw new Error("unbalanced netlist"); stack.at(-1)!.push(top); }
    else if (t[0] === '"') stack.at(-1)!.push(m[1]!.replace(/\\(.)/g, "$1"));
    else if (t.trim()) stack.at(-1)!.push(t);
  }
  if (stack.length !== 1) throw new Error("unbalanced netlist");
  return stack[0]!;
}
const child = (s: Sexp, name: string): Sexp[] | undefined => (Array.isArray(s) ? (s.find((x) => Array.isArray(x) && x[0] === name) as Sexp[] | undefined) : undefined);
const children = (s: Sexp, name: string): Sexp[][] => (Array.isArray(s) ? (s.filter((x) => Array.isArray(x) && x[0] === name) as Sexp[][]) : []);

export function checkConsistency(d: Design, a: ArtifactTexts): CheckOutcome[] {
  const out: CheckOutcome[] = [];

  let net: Finding[] | null = null;
  if (a.netlist !== undefined) {
    net = [];
    try {
      const root = parseSexp(a.netlist)[0]!;
      const got = new Map<string, string>();
      for (const n of children(child(root, "nets") ?? [], "net")) {
        const name = String(child(n, "name")?.[1] ?? "").replace(/^\//, "");
        for (const node of children(n, "node")) got.set(`${child(node, "ref")?.[1]}.${child(node, "pin")?.[1]}`, name);
      }
      const want = new Map<string, string>(d.nets.flatMap((n) => n.pins.map((p) => [`${p.ref}.${p.pin}`, n.name] as const)));
      for (const [pin, name] of want) if (got.get(pin) !== name) net.push(err(`${pin} should be on ${name} but the schematic has ${got.get(pin) ?? "no connection"}.`, [pin.split(".")[0]!]));
      for (const [pin, name] of got) if (!want.has(pin) && !/^unconnected-/.test(name)) net.push(err(`The schematic connects ${pin} to ${name}, which the design does not.`, [pin.split(".")[0]!]));
      const refs = new Set(children(child(root, "components") ?? [], "comp").map((c) => String(child(c, "ref")?.[1])));
      for (const c of d.components) if (!refs.has(c.ref)) net.push(err(`${c.ref} is missing from the schematic.`, [c.ref]));
    } catch (e) { net.push(err(`The netlist could not be read: ${(e as Error).message}`)); }
  }
  out.push(done("x.netlist", "Schematic matches the design", "netlist.net", net, `All ${d.nets.reduce((s, n) => s + n.pins.length, 0)} connections in the exported netlist match.`));

  let place: Finding[] | null = null;
  if (a.placementCsv !== undefined) {
    const text = a.placementCsv;
    place = d.components.filter((c) => !new RegExp(`(^|[\\n,"])${c.ref}["',]`).test(text)).map((c) => err(`${c.ref} is missing from the placement file.`, [c.ref]));
  }
  out.push(done("x.placement", "Placement file covers every part", "placement.csv", place, `All ${d.components.length} parts are in the placement file.`));

  if (isKeyboard(d)) out.push(checkKeySpacing(d, a.placementCsv));

  let fw: Finding[] | null = null;
  if (a.configHeader !== undefined) {
    const numbers = new Set([...a.configHeader.matchAll(/\b\d+\b/g)].map((m) => Number(m[0])));
    fw = d.firmware.pins.filter((p) => !numbers.has(p.gpio)).map((p) => err(`GPIO ${p.gpio} (${p.role}) does not appear in the firmware configuration.`, ["U1"]));
  }
  out.push(done("x.firmware_config", "Firmware configuration covers every pin", "config.h", fw, "Every pin in the design appears in the generated configuration. The emulator checks what the binary does with them."));

  let geo: Finding[] | null = null;
  if (a.geometry !== undefined) {
    const text = JSON.stringify(a.geometry);
    geo = d.components.filter((c) => d.parts[c.partId]!.mechanical && !text.includes(`"${c.ref}"`)).map((c) => err(`${c.ref} is missing from the enclosure model.`, [c.ref]));
  }
  out.push(done("x.enclosure", "Enclosure model includes every part", "geometry.json", geo, "Every part on the board is present in the enclosure model."));
  return out;
}
