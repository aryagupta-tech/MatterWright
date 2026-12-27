import type { CheckOutcome, Design } from "@matterwright/ir";

/** Checks of a keyboard, worked out from the nets and the exported placement file, not from the firmware's own table. */

type Finding = CheckOutcome["findings"][number];
const err = (message: string, refs: string[] = []): Finding => ({ message, severity: "error", refs });

/** Distance between two neighbouring 1u keys that keycaps for MX switches are made for. */
const KEY_UNIT_MM = 19.05;
const SPACING_TOL_MM = 0.1;

export const isKeyboard = (d: Design): boolean => !!d.firmware.matrix || !!d.board.keyGrid || d.product.deviceClass === "keyboard";

/** Every key sits between one column and one row, with its own diode the right way round. */
export function checkMatrix(d: Design): CheckOutcome {
  const f: Finding[] = [];
  const partOf = new Map(d.components.map((c) => [c.ref, d.parts[c.partId]!]));
  const netsOf = (ref: string) => d.nets.filter((n) => n.pins.some((p) => p.ref === ref));
  const u = d.components.find((c) => partOf.get(c.ref)?.category === "mcu-module")?.ref ?? "U1";
  const gpios = (name: string) => d.nets.find((n) => n.name === name)?.pins.filter((p) => p.ref === u).flatMap((p) => partOf.get(u)!.pins.filter((x) => x.number === p.pin && x.gpio !== undefined).map((x) => x.gpio!)) ?? [];
  const m = d.firmware.matrix;
  const seen = new Map<string, string>(), usedDiodes = new Map<string, string>(), lines = new Set<string>();
  const grounded = (ref: string) => netsOf(ref).some((n) => n.class === "ground");
  const keys = d.components.filter((c) => partOf.get(c.ref)?.category === "switch" && !grounded(c.ref));
  let toRow = 0, toCol = 0;

  for (const { ref } of keys) {
    const mine = netsOf(ref);
    const near = mine.filter((n) => gpios(n.name).length), inner = mine.filter((n) => !gpios(n.name).length);
    if (mine.length !== 2 || near.length !== 1 || inner.length !== 1) { f.push(err(near.length === 2 ? `${ref} connects two controller lines without a diode.` : `${ref} is not wired between one controller line and one diode.`, [ref])); continue; }
    const others = inner[0]!.pins.filter((p) => p.ref !== ref), end = others[0];
    if (others.length !== 1 || !end || partOf.get(end.ref)?.category !== "diode") { f.push(err(`${ref} does not lead to exactly one diode.`, [ref, ...others.map((p) => p.ref)])); continue; }
    const diode = partOf.get(end.ref)!, nameOf = (pin: string) => diode.pins.find((p) => p.number === pin)?.name.toUpperCase();
    const far = d.nets.find((n) => n !== inner[0] && n.pins.some((p) => p.ref === end.ref));
    const farPin = far?.pins.find((p) => p.ref === end.ref)?.pin;
    const line = far && gpios(far.name).length === 1 ? far.name : null;
    if (!line || !farPin || new Set([nameOf(end.pin), nameOf(farPin)]).size !== 2 || !["A", "K"].includes(nameOf(end.pin) ?? "")) { f.push(err(`${end.ref} does not lead from ${ref} to a controller line.`, [end.ref, ref])); continue; }
    if (gpios(near[0]!.name).length !== 1) f.push(err(`${near[0]!.name} is on more than one controller pin.`, [u]));
    if (usedDiodes.has(end.ref)) f.push(err(`${ref} and ${usedDiodes.get(end.ref)} share the diode ${end.ref}.`, [ref, end.ref]));
    usedDiodes.set(end.ref, ref);
    const pair = [near[0]!.name, line].sort().join(" and ");
    if (seen.has(pair)) f.push(err(`${ref} and ${seen.get(pair)} sit between the same two lines, ${pair}, so they cannot be told apart.`, [ref, seen.get(pair)!]));
    seen.set(pair, ref);
    lines.add(near[0]!.name).add(line);

    // What the firmware was told, against the wires.
    const told = m?.keys.find((k) => k.ref === ref);
    if (!m || !told) { f.push(err(`${ref} is wired into the matrix, but the firmware does not know it.`, [ref])); continue; }
    const row = d.firmware.pins.find((p) => p.role === m.rows[told.row])?.net, col = d.firmware.pins.find((p) => p.role === m.cols[told.col])?.net;
    if ([row, col].sort().join(" and ") !== pair) { f.push(err(`The firmware expects ${ref} between ${row ?? "nothing"} and ${col ?? "nothing"}, but it is wired between ${pair}.`, [ref])); continue; }
    if (told.diode !== end.ref) f.push(err(`The firmware lists ${told.diode} for ${ref}, but ${end.ref} is wired to it.`, [ref, end.ref]));
    // Current runs from the anode to the cathode.
    const cathodeLine = nameOf(farPin) === "K" ? line : near[0]!.name;
    const direction = cathodeLine === row ? "col2row" : "row2col";
    if (direction === "col2row") toRow++; else toCol++;
    if (direction !== m.diodes) f.push(err(`${end.ref} is the wrong way round: the firmware needs its cathode towards the ${m.diodes === "col2row" ? "row" : "column"}.`, [end.ref, ref]));
  }
  if (!keys.length) f.push(err("This is a keyboard, but no key is wired into a matrix."));
  for (const k of m?.keys ?? []) if (!keys.some((c) => c.ref === k.ref)) f.push(err(`The firmware scans ${k.ref}, which is not wired into the matrix.`, [k.ref]));
  return {
    checkId: "elec.matrix", title: "Every key has its own place and diode in the matrix", method: "static-analysis", result: f.length ? "FAIL" : "PASS", findings: f,
    explanation: f.length ? f.slice(0, 3).map((x) => x.message).join(" ") : `${keys.length} keys sit on ${keys.length} different crossings of ${lines.size} lines. Each has its own diode, and all ${toRow || toCol} diodes point the way the firmware scans.`,
    measurements: [{ name: "Keys in the matrix", value: keys.length, unit: "count" }, { name: "Controller lines", value: lines.size, unit: "count" }, { name: "Diodes", value: usedDiodes.size, unit: "count", op: "==", threshold: keys.length }],
    assumptions: [], limitations: ["Follows the design's connections. That the copper matches them is checked separately, on the board file"], evidenceFiles: [],
  };
}

/** Where the exported placement file puts every switch, against the grid keycaps are made for. */
export function checkKeySpacing(d: Design, placementCsv: string | undefined): CheckOutcome {
  const base = { checkId: "x.key_spacing", title: "Keys sit on the standard grid", method: "static-analysis" as const, assumptions: [`Keycaps for MX switches are made for ${KEY_UNIT_MM} mm between neighbours`], limitations: ["Nominal positions; the board maker's tolerance comes on top"], evidenceFiles: ["placement.csv"] };
  if (placementCsv === undefined) return { ...base, result: "NOT_RUN", measurements: [], findings: [], explanation: "placement.csv was not available to read." };
  const f: Finding[] = [];
  const grid = new Map(d.board.keyGrid?.keys.map((k) => [k.ref, k]) ?? []);
  const at = new Map<string, { x: number; y: number }>();
  for (const line of placementCsv.split(/\r?\n/).slice(1)) {
    const cell = line.match(/("([^"]|"")*"|[^,]*)(,|$)/g)?.map((c) => c.replace(/,$/, "").replace(/^"|"$/g, "")) ?? [];
    const [ref, , , x, y, turn] = cell;
    const body = d.parts[d.components.find((c) => c.ref === ref)?.partId ?? ""]?.mechanical?.body;
    if (!ref || !body || !grid.has(ref)) continue;
    // The file gives the footprint's anchor with y up; the middle of the switch is off by the body's offset, which turns with the part.
    const a = (Number(turn) * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a), up = -body.y;
    at.set(ref, { x: Number(x) + body.x * cos - up * sin, y: Number(y) + body.x * sin + up * cos });
  }
  const switches = d.firmware.matrix?.keys.map((k) => k.ref) ?? [];
  for (const ref of switches) if (!grid.has(ref)) f.push(err(`${ref} has no place on the key grid.`, [ref]));
  for (const ref of grid.keys()) if (!at.has(ref)) f.push(err(`${ref} is missing from the placement file.`, [ref]));
  const want = (ref: string) => { const k = grid.get(ref)!; return { x: (k.x + k.w / 2) * KEY_UNIT_MM, y: -(k.y + 0.5) * KEY_UNIT_MM }; };
  const refs = [...at.keys()];
  let worst = 0, closest = Infinity;
  if (refs.length) {
    const first = at.get(refs[0]!)!, home = want(refs[0]!);
    for (const ref of refs) {
      const p = at.get(ref)!, w = want(ref), off = Math.hypot(p.x - first.x - (w.x - home.x), p.y - first.y - (w.y - home.y));
      worst = Math.max(worst, off);
      if (!(off <= SPACING_TOL_MM)) f.push(err(`${ref} is ${off.toFixed(2)} mm away from its place on the grid.`, [ref]));
    }
    for (let i = 0; i < refs.length; i++) for (let j = 0; j < i; j++) {
      const p = at.get(refs[i]!)!, q = at.get(refs[j]!)!, a = grid.get(refs[i]!)!, b = grid.get(refs[j]!)!;
      closest = Math.min(closest, Math.hypot(p.x - q.x, p.y - q.y));
      // Two keycaps overlap when they are too close in both directions at once.
      if (Math.abs(p.x - q.x) < ((a.w + b.w) / 2) * KEY_UNIT_MM - SPACING_TOL_MM && Math.abs(p.y - q.y) < KEY_UNIT_MM - SPACING_TOL_MM) f.push(err(`The keycaps of ${refs[j]} and ${refs[i]} would touch.`, [refs[j]!, refs[i]!]));
    }
  } else f.push(err("No key was found in the placement file."));
  return {
    ...base, result: f.length ? "FAIL" : "PASS", findings: f.slice(0, 20),
    measurements: [{ name: "Keys measured", value: refs.length, unit: "count" }, { name: "Largest distance from the grid", value: Number(worst.toFixed(3)), unit: "mm", op: "<=", threshold: SPACING_TOL_MM }, ...(Number.isFinite(closest) ? [{ name: "Closest two keys", value: Number(closest.toFixed(3)), unit: "mm" }] : [])],
    explanation: f.length ? f.slice(0, 3).map((x) => x.message).join(" ") : `All ${refs.length} keys in the exported placement file sit ${KEY_UNIT_MM} mm apart, as keycaps need.`,
  };
}
