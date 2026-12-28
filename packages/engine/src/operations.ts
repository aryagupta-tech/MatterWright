import { releaseBlockers } from "@matterwright/catalog";
import { colorName, minCaseWall, CASE_STYLES, rupees, affectedNodes, measures, keyboardLayout, type Design, type Operation, type Part, type ProposalView } from "@matterwright/ir";
import { PROCESSES } from "./profiles.ts";
import { estimateMetrics, requirementProblems } from "./metrics.ts";
import { DEFAULT_ENCODER, extract, Infeasible, synthesize, type Catalog, type DesignInputs } from "./synthesize.ts";

export interface Preview {
  design: Design | null;
  feasible: boolean;
  problems: string[];
  diff: ProposalView["diff"];
  impact: ProposalView["impact"];
  deltas: ProposalView["deltas"];
  requirementEffects: ProposalView["requirementEffects"];
}

const CATEGORY_CHOICE = { "mcu-module": "mcu", switch: "switchPart", encoder: "encoderPart", display: "displayPart", sensor: "sensorPart", led: "ledPart", buzzer: "buzzerPart" } as const;

/** Best verified default when an edit introduces a block the design did not have. */
function defaultPart(catalog: Catalog, category: Part["category"], fits: (p: Part) => boolean = () => true): string | null {
  return [...catalog.values()].filter((p) => p.category === category && fits(p) && !releaseBlockers(p).length && !(category === "led" && p.electrical.forwardVoltageV === undefined)).sort((a, b) => price(a) - price(b) || (a.id < b.id ? -1 : 1))[0]?.id ?? null;
}
const price = (p: Part) => Math.min(Infinity, ...p.pricing.filter((x) => x.basis === "listed" && x.currency === "USD").map((x) => x.unitPrice));

const FALLBACK_KEYS = ["A", "B", "C", "D", "E", "F", "G", "H", "I", "J", "K", "L"];

function applyOne(inp: DesignInputs, op: Operation, catalog: Catalog): void {
  const s = inp.spec;
  const setMetric = (name: string, value: number) => {
    // A direct instruction about a count is a new user decision, so the matching requirement follows it, visibly.
    inp.requirements = inp.requirements.map((r) => (r.metric?.name === name && r.metric.op === "==" && r.metric.value !== value ? { ...r, statement: describeCount(name, value), source: { type: "clarification" as const, question: "Changed in the studio", answer: String(value) }, metric: { ...r.metric, value } } : r));
  };
  switch (op.op) {
    case "set_button_count":
      if (s.keyboard) throw new Infeasible(["The number of keys follows from the keyboard layout. Choose another layout instead"]);
      s.buttons = Array.from({ length: op.value }, (_, i) => s.buttons[i] ?? { label: `Key ${i + 1}`, action: { type: "key" as const, mods: ["ctrl", "shift"] as ("ctrl" | "shift")[], key: FALLBACK_KEYS[i]! } });
      setMetric("button_count", op.value);
      break;
    case "set_keyboard_layout": {
      const l = keyboardLayout(op.layout)!;
      s.buttons = structuredClone(l.keys);
      s.keyboard = { rows: l.rows, cols: l.cols, layers: structuredClone(l.layers) };
      s.deviceClass = "keyboard";
      setMetric("button_count", l.keys.length);
      break;
    }
    case "set_encoder_count":
      s.encoders = op.value;
      inp.encoderBindings = Array.from({ length: op.value }, (_, i) => inp.encoderBindings[i] ?? DEFAULT_ENCODER);
      setMetric("encoder_count", op.value);
      break;
    case "set_led_count": s.leds = op.value; inp.ledModes = inp.ledModes.slice(0, op.value); setMetric("led_count", op.value); break;
    case "set_display": s.display = op.partId !== null; inp.choices.displayPart = op.partId; setMetric("display_count", op.partId ? 1 : 0); break;
    case "set_env_sensor": s.envSensor = op.present; setMetric("temperature_sensor_count", op.present ? 1 : 0); setMetric("humidity_sensor_count", op.present ? 1 : 0); break;
    case "set_light_sensor": s.lightSensor = op.present; setMetric("light_sensor_count", op.present ? 1 : 0); break;
    case "set_buzzer": s.buzzer = op.present; setMetric("buzzer_count", op.present ? 1 : 0); break;
    case "swap_part": {
      const to = catalog.get(op.toPartId), from = catalog.get(op.fromPartId);
      if (!to || !from) throw new Infeasible([`${op.toPartId} is not in the catalog`]);
      if (to.category !== from.category) throw new Infeasible([`${to.name} cannot replace ${from.name}: they do different jobs`]);
      const light = measures(from, "light");
      if (from.category === "sensor" && light !== measures(to, "light")) throw new Infeasible([`${to.name} cannot replace ${from.name}: they measure different things`]);
      const key = light ? "lightPart" : CATEGORY_CHOICE[to.category as keyof typeof CATEGORY_CHOICE];
      if (!key) throw new Infeasible([`${from.name} is chosen by the module it belongs to and cannot be swapped alone`]);
      inp.choices[key] = to.id;
      // Naming another board is a new decision about the board that was asked for.
      if (key === "mcu") inp.requirements = inp.requirements.map((r) => (r.metric?.name === "named_board" ? { ...r, statement: `Controller board: ${to.name}`, source: { type: "clarification" as const, question: "Changed in the studio", answer: to.name } } : r));
      break;
    }
    case "set_panel": inp.panel = op.panel ?? undefined; break;
    case "set_decal":
      if (op.decal) inp.mechanical.decal = op.decal;
      else delete inp.mechanical.decal;
      break;
    case "set_layout": inp.choices.layout = op.style; break;
    case "set_mechanical": inp.mechanical = { ...inp.mechanical, ...op.patch }; break;
    case "set_binding": {
      const m = /^(SW|ENC)(\d+)$/.exec(op.ref);
      const i = m ? Number(m[2]) - 1 : -1;
      if (op.action.type === "layer" && op.action.layer > (s.keyboard?.layers.length ?? 0)) throw new Infeasible([s.keyboard ? `This keyboard has no layer ${op.action.layer}` : "Only a keyboard has layers"]);
      if (op.layer !== undefined) {
        const layer = s.keyboard?.layers[op.layer - 1];
        if (!layer || m?.[1] !== "SW" || !s.buttons[i] || op.event !== "press") throw new Infeasible([`There is no key named ${op.ref} on layer ${op.layer}`]);
        layer.keys = [...layer.keys.filter((k) => k.key !== i), { key: i, action: op.action }].sort((a, b) => a.key - b.key);
      } else if (m?.[1] === "SW" && s.buttons[i] && op.event === "press") s.buttons[i] = { ...s.buttons[i]!, action: op.action };
      else if (m?.[1] === "ENC" && inp.encoderBindings[i]) inp.encoderBindings[i] = { ...inp.encoderBindings[i]!, [op.event]: op.action };
      else throw new Infeasible([`There is no control named ${op.ref} with that event`]);
      if (op.action.type === "led_toggle" && Number(op.action.ref.replace("LED", "")) > s.leds) throw new Infeasible([`There is no light named ${op.action.ref}`]);
      break;
    }
    case "set_label": {
      const m = /^(SW|ENC)(\d+)$/.exec(op.ref);
      const i = m ? Number(m[2]) - 1 : -1;
      if (m?.[1] === "SW" && s.buttons[i]) s.buttons[i] = { ...s.buttons[i]!, label: op.label };
      else if (m?.[1] === "ENC" && inp.encoderBindings[i]) inp.encoderBindings[i] = { ...inp.encoderBindings[i]!, label: op.label };
      else throw new Infeasible([`There is no control named ${op.ref}`]);
      break;
    }
    case "set_display_title": inp.displayTitle = op.title; break;
    case "set_led_mode": {
      const i = Number(op.ref.replace("LED", "")) - 1;
      if (!(i >= 0 && i < s.leds)) throw new Infeasible([`There is no light named ${op.ref}`]);
      inp.ledModes[i] = op.mode;
      break;
    }
    case "rename_product": s.title = op.name; break;
    case "set_quantity": s.quantity = op.value; break;
    case "set_requirement_value":
      if (!inp.requirements.some((r) => r.id === op.requirementId && r.metric)) throw new Infeasible([`Requirement ${op.requirementId} has no numeric limit`]);
      inp.requirements = inp.requirements.map((r) => (r.id === op.requirementId ? { ...r, statement: r.metric!.unit === "USD" ? `Costs at most ${rupees(op.value)} in parts and materials` : restate(r.statement, r.metric!.value, op.value), source: { type: "clarification" as const, question: "Limit changed by you", answer: r.metric!.unit === "USD" ? rupees(op.value) : String(op.value) }, metric: { ...r.metric!, value: op.value } } : r));
      break;
  }
}
const restate = (s: string, from: number, to: number) => (s.includes(String(from)) ? s.replace(String(from), String(to)) : `${s} (now ${to})`);
const describeCount = (name: string, value: number) => {
  const noun: Record<string, string> = { button_count: "button", encoder_count: "knob", led_count: "light", display_count: "display", temperature_sensor_count: "temperature sensor", humidity_sensor_count: "humidity sensor", light_sensor_count: "light sensor", buzzer_count: "buzzer" };
  return value === 0 ? `No ${noun[name]}` : `${value} ${noun[name]}${value === 1 ? "" : "s"}`;
};

/** Apply operations to an IR. Never mutates the base; returns why it cannot be done instead of a compromised design. */
export function applyOperations(base: Design, ops: Operation[], live: Catalog): Design {
  const inp = structuredClone(extract(base));
  // Parts already in the revision keep their frozen data; new parts come from the live catalog.
  const catalog: Catalog = new Map([...live, ...Object.entries(base.parts)]);
  for (const op of ops) applyOne(inp, op, catalog);
  const need: [keyof DesignInputs["choices"], boolean, Part["category"], ((p: Part) => boolean)?][] = [
    ["switchPart", inp.spec.buttons.length > 0, "switch"], ["encoderPart", inp.spec.encoders > 0, "encoder"], ["displayPart", inp.spec.display, "display"], ["sensorPart", inp.spec.envSensor, "sensor", (p) => measures(p, "temperature")], ["ledPart", inp.spec.leds > 0, "led"],
    ["lightPart", !!inp.spec.lightSensor, "sensor", (p) => measures(p, "light")], ["buzzerPart", !!inp.spec.buzzer, "buzzer"],
  ];
  for (const [key, on, category, fits] of need) if (on && !inp.choices[key]) (inp.choices as unknown as Record<string, string | null>)[key] = defaultPart(live, category, fits);
  // A grooved wall must leave the process minimum behind each groove. Show
  // any extra material in the proposal, and never override an explicit size.
  const m = inp.mechanical;
  if (m.style === "ribbed") {
    const min = minCaseWall({ ...base.mechanical, style: m.style, process: PROCESSES[m.processId] });
    if (m.wallMm < min) {
      if (ops.some((o) => o.op === "set_mechanical" && o.patch.wallMm !== undefined))
        throw new Infeasible([`Ribbed sides need walls at least ${min} mm thick. Increase the wall thickness or choose a smooth case.`]);
      m.wallMm = min;
    }
  }
  return synthesize(inp, catalog);
}

export function preview(base: Design, ops: Operation[], live: Catalog): Preview {
  const b = estimateMetrics(base);
  const same = { unitCostUsd: [b.unitCostUsd, b.unitCostUsd], widthMm: [b.widthMm, b.widthMm], depthMm: [b.depthMm, b.depthMm], heightMm: [b.heightMm, b.heightMm] } as Preview["deltas"];
  let design: Design;
  try {
    design = applyOperations(base, ops, live);
  } catch (e) {
    if (e instanceof Infeasible) return { design: null, feasible: false, problems: e.problems, diff: [], impact: { rebuild: [], reuse: [] }, deltas: same, requirementEffects: [] };
    throw e;
  }
  const a = estimateMetrics(design);
  const hard = requirementProblems(design);
  const before = new Set(requirementProblems(base).map((p) => p.requirementId));
  const { direct, downstream, unaffected } = affectedNodes(base, design);
  const effects: Preview["requirementEffects"] = design.requirements.flatMap((r) => {
    const old = base.requirements.find((x) => x.id === r.id);
    const nowBad = hard.find((p) => p.requirementId === r.id);
    if (old && old.metric?.value !== r.metric?.value) return [{ requirementId: r.id, statement: r.statement, before: old.statement, after: r.statement }];
    if (nowBad && !before.has(r.id)) return [{ requirementId: r.id, statement: r.statement, before: "met", after: "not met" }];
    if (!nowBad && before.has(r.id)) return [{ requirementId: r.id, statement: r.statement, before: "not met", after: "met" }];
    return [];
  });
  const unverified = Object.values(design.parts).filter((p) => !base.parts[p.id]).flatMap((p) => { const x = releaseBlockers(p); return x.length ? [`${p.name} is not verified yet, so the design could not be released: ${x[0]}`] : []; });
  return {
    design, feasible: true, problems: [...hard.filter((p) => p.priority === "must").map((p) => p.message), ...unverified],
    diff: diffDesigns(base, design), impact: { rebuild: [...direct, ...downstream], reuse: unaffected },
    deltas: { unitCostUsd: [b.unitCostUsd, a.unitCostUsd], widthMm: [b.widthMm, a.widthMm], depthMm: [b.depthMm, a.depthMm], heightMm: [b.heightMm, a.heightMm] },
    requirementEffects: effects,
  };
}

/** Human-readable differences between two revisions. */
export function diffDesigns(a: Design, b: Design): ProposalView["diff"] {
  const out: ProposalView["diff"] = [];
  const put = (path: string, label: string, x: unknown, y: unknown) => { const p = show(x), q = show(y); if (p !== q) out.push({ path, label, before: p, after: q }); };
  put("product.name", "Name", a.product.name, b.product.name);
  const count = (d: Design, block: string) => d.architecture.blocks.find((x) => x.id === block)?.refs.filter((r) => !/^[RC]\d/.test(r)).length ?? 0;
  for (const [id, label] of [["buttons", "Buttons"], ["encoders", "Knobs"], ["display", "Displays"], ["climate", "Climate sensors"], ["brightness", "Light sensors"], ["sound", "Buzzers"], ["lights", "Lights"]] as const) put(`architecture.${id}`, label, count(a, id), count(b, id));
  const role = (d: Design, block: string) => { const c = d.components.find((x) => x.block === block); return c ? d.parts[c.partId]!.name : "none"; };
  for (const [id, label] of [["controller", "Controller"], ["buttons", "Switch part"], ["encoders", "Knob part"], ["display", "Display part"], ["climate", "Sensor part"], ["brightness", "Light sensor part"], ["sound", "Buzzer part"], ["lights", "Light part"]] as const) if (count(a, id) && count(b, id)) put(`components.${id}`, label, role(a, id), role(b, id));
  put("board.size", "Circuit board", `${a.board.widthMm} × ${a.board.heightMm} mm`, `${b.board.widthMm} × ${b.board.heightMm} mm`);
  if (a.board.panel || b.board.panel) {
    const xy = (p: { x: number; y: number }) => `${p.x}, ${p.y}`;
    for (const next of b.board.placements) {
      const old = a.board.placements.find((p) => p.ref === next.ref);
      if (old) put(`board.placements.${next.ref}`, `${next.ref} position (mm)`, xy(old), xy(next));
    }
    put("board.panel", "Placement", a.board.panel ? "Custom" : "Automatic", b.board.panel ? "Custom" : "Automatic");
  }
  const print = (d: Design) => {
    const v = d.mechanical.decal;
    return v ? `${v.ink}, ${v.widthMm} × ${v.heightMm} mm at ${v.x}, ${v.y}` : "None";
  };
  put("mechanical.decal", "Lid print", print(a), print(b));
  if (print(a) === print(b) && JSON.stringify(a.mechanical.decal?.rows) !== JSON.stringify(b.mechanical.decal?.rows))
    put("mechanical.decal.art", "Artwork", "Original", "New");
  put("board.layoutStyle", "Layout", a.board.layoutStyle, b.board.layoutStyle);
  const m = { style: "Case shape", wallMm: "Wall thickness (mm)", cornerRadiusMm: "Corner radius (mm)", tiltDeg: "Tilt (degrees)", openingClearanceMm: "Opening clearance (mm)", boardClearanceMm: "Board clearance (mm)", finish: "Finish" } as const;
  const named = (d: Design, k: keyof typeof m) => (k === "style" ? CASE_STYLES.find((s) => s.id === d.mechanical.style)!.name : d.mechanical[k]);
  for (const [k, label] of Object.entries(m) as [keyof typeof m, string][]) put(`mechanical.${k}`, label, named(a, k), named(b, k));
  for (const k of ["body", "base", "accent"] as const) put(`mechanical.color.${k}`, `${k[0]!.toUpperCase()}${k.slice(1)} colour`, a.mechanical.color[k], b.mechanical.color[k]);
  put("mechanical.process", "Process", a.mechanical.process.id, b.mechanical.process.id);
  const labels = (d: Design) => new Map(d.components.filter((c) => c.label).map((c) => [c.ref, c.label!]));
  const la = labels(a), lb = labels(b);
  for (const [ref, v] of lb) if (la.has(ref)) put(`components.${ref}.label`, `Label on ${ref}`, la.get(ref), v);
  for (const y of b.firmware.bindings) {
    const x = a.firmware.bindings.find((q) => q.ref === y.ref && q.event === y.event);
    if (x) put(`firmware.${y.ref}.${y.event}`, `${lb.get(y.ref) ?? y.ref} ${y.event === "press" ? "press" : y.event === "cw" ? "clockwise" : "counter-clockwise"}`, describeAction(x.action), describeAction(y.action));
  }
  for (const [n, y] of (b.firmware.layers ?? []).entries()) for (const k of y.bindings) {
    const x = a.firmware.layers?.[n]?.bindings.find((q) => q.ref === k.ref);
    if (x) put(`firmware.layer${n + 1}.${k.ref}`, `${lb.get(k.ref) ?? k.ref} on layer ${y.name}`, describeAction(x.action), describeAction(k.action));
  }
  put("firmware.display.title", "Display title", a.firmware.display?.title ?? "none", b.firmware.display?.title ?? "none");
  for (const r of b.requirements) { const o = a.requirements.find((x) => x.id === r.id); if (o) put(`requirements.${r.id}`, `Requirement ${r.id}`, o.statement, r.statement); }
  put("manufacturing.quantity", "Quantity", a.manufacturing.quantity, b.manufacturing.quantity);
  return out;
}
/** One plain line for people. Consequences such as the new board size are shown separately. */
export function summarize(diff: ProposalView["diff"]): string {
  const lower = (t: string) => t.replace(/ \(.*\)$/, "").replace(/^[A-Z]/, (c) => c.toLowerCase());
  // Keep individual coordinates and print dimensions in the detailed comparison.
  const moved = diff.filter((d) => d.path.startsWith("board.placements."));
  const panel = diff.find((d) => d.path === "board.panel");
  const reset = panel?.after === "Automatic";
  const resize = diff.some((d) => d.path === "board.size") && (panel || moved.length);
  const lines = diff.filter((d) => d.path !== "board.size" && d.path !== "board.panel" && !d.path.startsWith("board.placements.") && !d.path.startsWith("requirements.")).map((d) => {
    if (d.path === "mechanical.decal" || d.path === "mechanical.decal.art")
      return d.before === "None" ? "add a lid print" : d.after === "None" ? "remove the lid print" : "change the lid print";
    if (d.path === "mechanical.cornerRadiusMm") return Number(d.after) > Number(d.before) ? "round the corners" : "make the corners sharper";
    const colour = /^mechanical\.color\.(body|base|accent)$/.exec(d.path)?.[1];
    if (colour) return `make the ${{ body: "outer case", base: "base", accent: "controls" }[colour as "body"]} ${colorName(d.after)}`;
    if (d.path.startsWith("firmware.") && d.path !== "firmware.display.title") return `${d.label.replace(/^[A-Z][a-z]+ (?=position)/, "")} does ${d.after} instead of ${d.before}`;
    const unit = d.label.includes("(mm)") ? " mm" : d.label.includes("(degrees)") ? " degrees" : "";
    if (d.path.startsWith("architecture.")) return `${d.after === "0" ? "no" : d.after} ${lower(d.after === "1" ? d.label.replace(/s$/, "") : d.label)} instead of ${d.before === "0" ? "none" : d.before}`;
    return `${lower(d.label)} ${d.after}${unit} instead of ${d.before}${unit}`;
  });
  if (reset) lines.unshift("restore automatic placement");
  else if (moved.length) {
    const ref = moved[0]!.path.split(".").at(-1)!;
    const part = ref.startsWith("SW") ? "a button" : ref.startsWith("ENC") ? "a knob" : ref.startsWith("DS") ? "the screen" : ref.startsWith("LED") ? "a light" : "a part";
    lines.unshift(moved.length === 1 ? `move ${part}` : `move ${moved.length} parts`);
  } else if (panel && !resize) lines.unshift("use custom placement");
  if (resize) lines.unshift("resize the case and board");
  if (!lines.length) return diff.some((v) => v.path === "board.size") ? "Resize the board and case" : diff.length ? "A changed limit" : "No visible change";
  const text = lines.length > 4 ? `${lines.slice(0, 3).join(", ")} and ${lines.length - 3} more changes` : lines.length > 1 ? `${lines.slice(0, -1).join(", ")} and ${lines.at(-1)}` : lines[0]!;
  return text[0]!.toUpperCase() + text.slice(1);
}
const show = (v: unknown) => (typeof v === "string" ? v : String(v));

export function describeAction(a: Design["firmware"]["bindings"][number]["action"]): string {
  switch (a.type) {
    case "key": return [...a.mods.map((m) => ({ ctrl: "Ctrl", shift: "Shift", alt: "Alt", gui: "Cmd/Win" })[m]), a.key].join(" + ");
    case "media": return { volume_up: "Volume up", volume_down: "Volume down", mute: "Mute", play_pause: "Play or pause", next: "Next track", previous: "Previous track", stop: "Stop" }[a.usage];
    case "led_toggle": return `Toggle ${a.ref}`;
    case "next_page": return "Next display page";
    case "modifier": return { ctrl: "Ctrl", shift: "Shift", alt: "Alt", gui: "Cmd/Win" }[a.mod];
    case "layer": return a.mode === "hold" ? `Layer ${a.layer} while held` : `Layer ${a.layer} on or off`;
    case "none": return "Nothing";
  }
}
