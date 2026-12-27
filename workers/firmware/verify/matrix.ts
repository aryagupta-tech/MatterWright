/** Checks of a keyboard whose switches sit between row and column lines. The wiring comes from the nets, see wiring.ts. */
import type { Action, Design } from "@matterwright/ir";
import type { Device, HidEvent, LogEvent, MatrixKey } from "../../../packages/emulator/src/index.ts";
import { describe, expectedUsages } from "./expect.ts";

export interface Rig { device: Device; logs: LogEvent[]; hid: HidEvent[] }
export interface MatrixReport { errors: { message: string; refs: string[] }[]; combinations: number; layerPresses: number; rollover: number; groups: number }

const usagesOf = (e: HidEvent | undefined) => [...new Set(e?.usages.map((u) => `${u.page}:${u.usage}`) ?? [])].sort();
const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
const union = (...sets: (string[] | null)[]) => [...new Set(sets.flatMap((s) => s ?? []))].sort();
const list = (refs: string[]) => refs.join(", ") || "nothing";

/**
 * Three keys on the corners of a rectangle, per key at the fourth corner.
 * Without diodes, the fourth key would look pressed as well.
 */
export function ghostCombinations(keys: MatrixKey[]): { held: MatrixKey[]; ghost: MatrixKey }[] {
  const at = new Map(keys.map((k) => [`${k.row}|${k.col}`, k]));
  return keys.flatMap((ghost, n) => {
    const all = keys.filter((d) => d.row !== ghost.row && d.col !== ghost.col).flatMap((d) => {
      const a = at.get(`${ghost.row}|${d.col}`), b = at.get(`${d.row}|${ghost.col}`);
      return a && b ? [{ held: [a, b, d], ghost }] : [];
    });
    return all.length ? [all[(n * 7) % all.length]!] : []; // spread over the board instead of always the nearest
  });
}

export function checkMatrix(design: Design, keys: MatrixKey[], main: Rig, powerOn: (keys: MatrixKey[]) => Rig): MatrixReport {
  const fw = design.firmware, wait = fw.debounceMs + 30;
  const errors: MatrixReport["errors"] = [];
  const fail = (message: string, refs: string[]) => { errors.push({ message, refs }); };
  const base = new Map(fw.bindings.filter((b) => b.event === "press").map((b) => [b.ref, b.action]));
  const layers = (fw.layers ?? []).map((l) => new Map(l.bindings.map((b) => [b.ref, b.action])));
  const { device } = main;
  const pressed = (r: Rig, from: number) => r.logs.slice(from).filter((l) => l.fields.ev === "press").map((l) => l.fields.ref ?? "?").sort();
  const down = (refs: string[], d: Device = device) => { for (const r of refs) d.press(r); d.step(wait); };
  const up = (refs: string[], d: Device = device) => { for (const r of refs) d.release(r); d.step(wait); };
  const now = (r: Rig = main) => usagesOf(r.hid.at(-1));

  // --- layers: every key on every layer ---
  let layerPresses = 0;
  /** What a key does while `active` layers are on: the highest one that lists it decides. */
  const effective = (ref: string, active: number[]): Action | undefined => {
    for (const n of [...active].sort((a, b) => b - a)) { const a = layers[n - 1]?.get(ref); if (a) return a; }
    return base.get(ref);
  };
  /** Keys to hold or tap, one after another, to get to a layer. */
  const pathTo = (target: number): { ref: string; mode: "hold" | "toggle" }[] | null => {
    const queue: { active: number[]; path: { ref: string; mode: "hold" | "toggle" }[] }[] = [{ active: [], path: [] }], seen = new Set([""]);
    for (let s = queue.shift(); s; s = queue.shift()) {
      if (s.active.includes(target)) return s.path;
      for (const { ref } of keys) {
        const a = effective(ref, s.active);
        if (a?.type !== "layer" || s.active.includes(a.layer) || s.path.some((p) => p.ref === ref)) continue;
        const active = [...s.active, a.layer].sort(), id = active.join();
        if (seen.has(id)) continue;
        seen.add(id);
        queue.push({ active, path: [...s.path, { ref, mode: a.mode }] });
      }
    }
    return null;
  };
  layers.forEach((_, i) => {
    const n = i + 1, name = fw.layers![i]!.name, path = pathTo(n);
    if (!path) { fail(`No key leads to layer ${n} (${name})`, []); return; }
    const active: number[] = [];
    for (const p of path) { const a = effective(p.ref, active); if (a?.type === "layer") active.push(a.layer); }
    const enter = () => { for (const p of path) { down([p.ref]); if (p.mode === "toggle") up([p.ref]); } };
    const leave = () => { for (const p of [...path].reverse()) { if (p.mode === "toggle") { down([p.ref]); } up([p.ref]); } };
    enter();
    const free = keys.filter((k) => !path.some((p) => p.mode === "hold" && p.ref === k.ref));
    for (const { ref } of free) {
      const action = effective(ref, active);
      if (action?.type === "layer") continue; // tried on its own path
      const want = expectedUsages(action), h = main.hid.length, l = main.logs.length;
      down([ref]); up([ref]);
      layerPresses++;
      const got = main.hid.slice(h).map(usagesOf), right = want && fw.usb.hid ? got.length === 2 && same(got[0]!, want) && !got[1]!.length : !got.length;
      if (!right || !same(pressed(main, l), [ref])) fail(`${ref} should send ${describe(action)} on layer ${n} (${name}), but the computer received ${main.hid.slice(h).map((e) => (e.keys.length ? e.keys.join("+") : "release")).join(", ") || "nothing"}`, [ref]);
    }
    // Leaving the layer first must not change or strand a key that is still held.
    const kept = free.find((k) => effective(k.ref, active)?.type === "key" && !path.some((p) => p.ref === k.ref));
    if (kept && fw.usb.hid) {
      const want = expectedUsages(effective(kept.ref, active))!;
      down([kept.ref]);
      leave();
      const during = now();
      up([kept.ref]);
      if (!same(during, want) || now().length) fail(`${kept.ref} changed or got stuck when layer ${n} was left while it was held`, [kept.ref]);
    } else leave();
  });

  // --- ghosting ---
  const combos = ghostCombinations(keys);
  const plain = (ref: string) => { const a = base.get(ref); return a?.type === "key" || a?.type === "modifier" ? a : null; };
  for (const { held, ghost } of combos) {
    const refs = held.map((k) => k.ref), l = main.logs.length;
    down(refs);
    const report = now(), seen = pressed(main, l);
    up(refs);
    if (!same(seen, [...refs].sort())) fail(`Holding ${list(refs)} was read as ${list(seen)}${seen.includes(ghost.ref) ? `: ${ghost.ref} is a ghost` : ""}`, [...refs, ghost.ref]);
    else if (fw.usb.hid && refs.every(plain)) {
      const want = union(...refs.map((r) => expectedUsages(plain(r)!)));
      if (!same(report, want)) fail(`Holding ${list(refs)} did not reach the computer as exactly these keys`, refs);
    }
    if (fw.usb.hid && now().length) fail(`A key stayed down after ${list(refs)} were released`, refs);
    // A toggle among them was pressed once: put it back.
    for (const r of refs) if (base.get(r)?.type === "layer" && (base.get(r) as { mode: string }).mode === "toggle") { down([r]); up([r]); }
  }
  // The same test must be able to fail: without diodes the ghost appears, with reversed diodes the keys are dead.
  const probe = combos[Math.floor(combos.length / 2)];
  if (probe) {
    const refs = probe.held.map((k) => k.ref);
    const trial = (change: (k: MatrixKey) => MatrixKey["diode"]) => {
      const r = powerOn(keys.map((k) => ({ ...k, diode: change(k) })));
      r.device.step(600);
      const l = r.logs.length;
      down(refs, r.device);
      return pressed(r, l);
    };
    if (!trial(() => "none").includes(probe.ghost.ref)) fail(`The ghost test cannot be trusted: without diodes, holding ${list(refs)} did not make ${probe.ghost.ref} appear`, [probe.ghost.ref]);
    if (trial((k) => (k.diode === "col2row" ? "row2col" : "col2row")).length) fail("The diode test cannot be trusted: keys still answer with every diode reversed", refs);
  } else if (new Set(keys.map((k) => k.row)).size > 1 && new Set(keys.map((k) => k.col)).size > 1) fail("No three keys of this matrix form a corner, so ghosting was not tried", []);

  // --- many keys at once ---
  let rollover = 0, groups = 0;
  if (fw.usb.hid) {
    const ordinary: string[] = [], used = new Set<string>();
    for (const { ref } of keys) {
      const a = base.get(ref);
      if (a?.type !== "key" || a.mods.length) continue;
      const u = expectedUsages(a)![0]!;
      if (!used.has(u)) { used.add(u); ordinary.push(ref); }
    }
    const mods = keys.map((k) => k.ref).filter((r) => base.get(r)?.type === "modifier");
    const size = Math.min(6, ordinary.length);
    for (let i = 0; i < ordinary.length; i += size) {
      const six = Array.from({ length: size }, (_, k) => ordinary[(i + k) % ordinary.length]!), refs = [...mods, ...six];
      const seventh = ordinary.length > size ? ordinary[(i + size) % ordinary.length]! : null;
      const wantOf = (r: string[]) => union(...r.map((x) => expectedUsages(base.get(x))));
      groups++;
      down(refs);
      const ok = same(now(), wantOf(refs));
      if (ok) rollover = Math.max(rollover, size);
      else fail(`Holding ${list(refs)} together did not reach the computer as all of them`, refs);
      if (seventh && size === 6) {
        down([seventh]);
        if (!same(now(), wantOf(refs))) fail(`Pressing ${seventh} while six other keys are held disturbed them`, [seventh, ...six]);
        up([six[0]!]);
        if (!same(now(), wantOf([...mods, ...six.slice(1), seventh]))) fail(`${seventh} was lost although one of the six keys before it was released`, [seventh]);
        up([...mods, ...six.slice(1), seventh]);
      } else up(refs);
      if (now().length) fail(`A key stayed down after ${list(refs)} were released`, refs);
    }
  }
  return { errors, combinations: combos.length, layerPresses, rollover, groups };
}
