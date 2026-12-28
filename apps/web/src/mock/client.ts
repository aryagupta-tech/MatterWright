import {
  affectedNodes, GRAPH, topological, type ArtifactView, type CandidateView, type Design, type EvidenceRecord, type GateView, type MessageView, type NodeKind, type NodeView, type Operation, type OrderStatus, type OrderView,
  type ProjectEvent, type ProjectView, type ProposalView, type PrototypeView, type QuoteView, type RevisionView,
} from "@matterwright/ir";
import { ApiFailure, type Api, type StreamHandlers } from "../lib/api";
import { sketchSize } from "../lib/geometry";
import type { ApiKeyView, Member } from "../lib/types";
import { applyOps, sampleDesign, SAMPLE_INTENT } from "./design";
import { boardSvg, schematicSvg } from "./drawings";

/** SYNTHETIC in-memory server for development. Never bundled in a production build (see lib/api.ts). */

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
let seq = 100;
const id = (p: string) => `${p}_${(seq++).toString(36)}`;
const now = () => new Date().toISOString();
const ago = (min: number) => new Date(Date.now() - min * 60000).toISOString();
const fakeHash = (s: string) => { let h = 0x811c9dc5; for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0; return Array.from({ length: 8 }, (_, i) => (Math.imul(h, i * 2654435761 + 1) >>> 0).toString(16).padStart(8, "0")).join(""); };

const projects = new Map<string, ProjectView>();
const revisions = new Map<string, RevisionView>();
const proposals = new Map<string, ProposalView>();
const texts = new Map<string, string>();
const listeners = new Map<string, Set<StreamHandlers>>();
const emit = (projectId: string, e: ProjectEvent) => listeners.get(projectId)?.forEach((l) => l.onEvent(structuredClone(e)));
const need = <T>(v: T | undefined, what: string): T => { if (v === undefined) throw new ApiFailure(404, "not_found", `This ${what} does not exist, or it was not shared with you.`); return v; };

const SAMPLE_MS: Partial<Record<NodeKind, number>> = { "eda.schematic": 3100, "eda.pcb": 38200, "eda.fab": 6400, "cad.enclosure": 11800, "fw.build": 24500, "verify.geometry": 7300, "verify.firmware": 9100, "sim.electrical": 2200 };

function nodesFor(state: NodeView["status"], reuse: NodeKind[] = []): NodeView[] {
  return topological().map((kind) => {
    const g = GRAPH.find((n) => n.kind === kind)!;
    const reused = reuse.includes(kind);
    const status = reused ? "succeeded" : state;
    return { kind, title: g.title, owner: g.owner, engine: g.engine, status, reused, inputKey: fakeHash(kind), progress: null, attempts: status === "succeeded" ? 1 : 0, durationMs: status === "succeeded" ? (reused ? 0 : SAMPLE_MS[kind] ?? 600) : null, tools: [{ name: `sample-${g.engine}`, version: "0" }], error: null };
  });
}

function evidenceFor(rev: { id: string; hash: string; design: Design }): EvidenceRecord[] {
  const d = rev.design, s = sketchSize(d);
  const base = { revisionId: rev.id, revisionHash: rev.hash, inputKey: fakeHash("in"), tool: { name: "Sample checker", version: "synthetic" }, artifactHashes: [], origin: "synthetic" as const, createdAt: ago(30), findings: [], assumptions: [], limitations: [], evidenceFiles: [], measurements: [] };
  const e = (checkId: string, title: string, result: EvidenceRecord["result"], method: EvidenceRecord["method"], explanation: string, requirementIds: string[], extra: Partial<EvidenceRecord> = {}): EvidenceRecord => ({ ...base, id: `ev_${rev.id}_${checkId}`, checkId, title, result, method, explanation, requirementIds, ...extra });
  const keys = d.components.filter((c) => c.ref.startsWith("SW")).length;
  const cost = d.manufacturing.costModel.unitUsd;
  return [
    e("req.R1", "Four buttons you can customise", "PASS", "static-analysis", `Counted ${keys} buttons that are wired to the controller.`, ["R1"], { measurements: [{ name: "button_count", value: keys, unit: "count", op: "==", threshold: keys }] }),
    e("req.R4", "Parts and making cost no more than $35", cost <= 35 ? "PASS" : "FAIL", "static-analysis", `The parts and making estimate adds up to $${cost.toFixed(2)}.`, ["R4"], { measurements: [{ name: "unit_cost_usd", value: cost, unit: "USD", op: "<=", threshold: 35 }], limitations: ["Estimate only. Shipping and tax are not included."] }),
    e("req.R5", "No wider than 110 mm", s.w <= 110 ? "PASS" : "FAIL", "geometry-kernel", `The case is ${s.w.toFixed(1)} mm wide.`, ["R5"], { measurements: [{ name: "width_mm", value: Math.round(s.w * 10) / 10, unit: "mm", op: "<=", threshold: 110 }, { name: "depth_mm", value: Math.round(s.d * 10) / 10, unit: "mm" }, { name: "height_mm", value: Math.round(s.h * 10) / 10, unit: "mm" }], evidenceFiles: ["assembly.glb"], suggestion: s.w > 110 ? "Use fewer keys in one row, or switch to the compact layout." : undefined }),
    e("fw.buttons", "Every button sends its action", "PASS", "firmware-emulation", "Pressed each button in the emulator and read the USB messages.", ["R1"], { limitations: ["Emulated. Switch bounce on a real key can differ."], evidenceFiles: ["firmware-test.log"] }),
    e("fw.encoder", "The knob turns volume up and down", "PASS", "firmware-emulation", "Turned the knob ten steps each way. All 20 steps were counted.", ["R2"], { measurements: [{ name: "Missed steps", value: 0, unit: "count", op: "==", threshold: 0 }] }),
    e("fw.display", "The screen shows the title", "PASS", "firmware-emulation", "The screen memory held the expected picture after start-up.", ["R3"]),
    e("elec.power_budget", "Enough power for every part", "PASS", "static-analysis", "All parts together draw less than the controller can supply.", ["R6"], { measurements: [{ name: "Current", value: 118, unit: "mA", op: "<=", threshold: 300 }], assumptions: ["All screen dots lit at once."] }),
    e("pcb.drc", "The board can be made", "PASS", "eda-rule-check", "No spacing, width or hole problems were found.", [], { measurements: [{ name: "Problems", value: 0, unit: "count", op: "==", threshold: 0 }], ruleProfile: "generic-2l-1oz" }),
    e("mech.interference", "Nothing collides inside the case", "PASS", "geometry-kernel", "Compared every part with the case walls. The smallest gap is 0.6 mm.", [], { measurements: [{ name: "Smallest gap", value: 0.6, unit: "mm", op: ">=", threshold: 0.4 }] }),
    e("sim.i2c_rise", "Screen signal is fast enough", "NOT_RUN", "circuit-simulation", "The circuit simulator was not available, so this was not checked.", ["R3"]),
    e("mech.drop", "Survives a fall from a desk", "UNSUPPORTED", "physical-measurement", "No tool here can predict this. It needs a real device.", []),
    e("parts.provenance", "Part data has been confirmed", "REVIEW_REQUIRED", "human-review", "Pin and size data for 5 parts still needs a person to confirm it against the datasheet.", [], { findings: [{ message: "Knob: pin table not confirmed", severity: "warning", refs: ["ENC1"] }, { message: "Screen: outline not confirmed", severity: "warning", refs: ["DS1"] }] }),
  ];
}
function gateFor(ev: EvidenceRecord[]): GateView {
  const blockers: GateView["blockers"] = ev.filter((e) => e.result === "FAIL" || e.result === "NOT_RUN" || e.result === "REVIEW_REQUIRED").map((e) => ({ code: e.result, checkId: e.checkId, message: e.result === "NOT_RUN" ? `${e.title}: this check has not run.` : e.result === "FAIL" ? `${e.title}: this check failed.` : `${e.title}: a person needs to review this.` }));
  blockers.push({ code: "SYNTHETIC", message: "All results here are sample data, and sample data never counts." });
  return { level: "DRAFT", next: "DESIGN_CHECKED", blockers };
}

function addRevision(p: ProjectView, design: Design, reason: string, author: string, done: boolean, reuse: NodeKind[] = [], createdAt = now()): RevisionView {
  const rid = id("rev"), hash = fakeHash(JSON.stringify(design) + rid);
  const r: RevisionView = { id: rid, number: p.revisions.length + 1, hash, parentId: p.headRevisionId, reason, author, createdAt, level: "DRAFT", status: done ? "incomplete" : "building", projectId: p.id, design, nodes: nodesFor(done ? "succeeded" : "waiting", reuse), artifacts: [], evidence: [], gate: { level: "DRAFT", next: "DESIGN_CHECKED", blockers: [{ code: "BUILDING", message: "Checks are still running." }] } };
  if (done) finish(r);
  revisions.set(rid, r);
  p.revisions.push(summary(r));
  p.headRevisionId = rid;
  return r;
}
const summary = (r: RevisionView) => ({ id: r.id, number: r.number, hash: r.hash, parentId: r.parentId, reason: r.reason, author: r.author, createdAt: r.createdAt, level: r.level, status: r.status });
function finish(r: RevisionView) {
  const files: [string, string, string, NodeKind, string | null][] = [
    ["schematic.svg", "schematic", "image/svg+xml", "eda.schematic", schematicSvg(r.design)],
    ["board.svg", "board", "image/svg+xml", "eda.pcb", boardSvg(r.design)],
    ["firmware-source.txt", "source", "text/plain", "fw.build", "// Synthetic sample. The real source comes from the firmware engine.\n"],
    ["firmware-test.log", "log", "text/plain", "verify.firmware", "synthetic sample log\n"],
  ];
  r.artifacts = files.map(([name, kind, mediaType, node, body]) => { const aid = id("art"); texts.set(`mock:${aid}`, body ?? ""); return { id: aid, name, kind, mediaType, node, sha256: fakeHash(name + r.id), size: body?.length ?? 0, url: `mock:${aid}` } satisfies ArtifactView; });
  r.evidence = evidenceFor(r);
  r.gate = gateFor(r.evidence);
  r.status = r.evidence.some((e) => e.result === "FAIL") ? "failed" : "incomplete";
}

async function runBuild(p: ProjectView, r: RevisionView) {
  await wait(500);
  for (;;) {
    if (r.status !== "building") return;
    const ready = r.nodes.filter((n) => n.status === "waiting" && GRAPH.find((g) => g.kind === n.kind)!.needs.every((k) => r.nodes.find((x) => x.kind === k)?.status === "succeeded")).slice(0, 2);
    if (!ready.length) break;
    for (const n of ready) { n.status = "running"; n.attempts = 1; n.progress = { pct: 10, message: "Working" }; emit(p.id, { type: "node", revisionId: r.id, node: n }); }
    await wait(1100);
    for (const n of ready) { n.status = "succeeded"; n.progress = null; n.durationMs = SAMPLE_MS[n.kind] ?? 600; emit(p.id, { type: "node", revisionId: r.id, node: n }); }
  }
  finish(r);
  p.revisions = p.revisions.map((x) => (x.id === r.id ? summary(r) : x));
  p.stage = "ready";
  emit(p.id, { type: "revision", revisionId: r.id });
  emit(p.id, { type: "project", projectId: p.id });
}

const candidate = (cid: string, name: string, tagline: string, w: number, d: number, h: number, cost: number, extra: Partial<CandidateView> = {}): CandidateView => ({
  id: cid, name, tagline, feasible: true, recommended: false, problems: [], tradeoffs: { good: [], bad: [] },
  metrics: { unitCostUsd: cost, widthMm: w, depthMm: d, heightMm: h, gpioUsed: 9, gpioAvailable: 26, partCount: 9, uniqueParts: 5 },
  scores: { cost: 0.7, size: 0.6, simplicity: 0.8, availability: 0.7, total: 0.7 },
  parts: [{ partId: "raspberry-pi-pico", name: "Controller", quantity: 1 }, { partId: "cherry-mx-red", name: "Key switch", quantity: 4 }, { partId: "alps-ec11e", name: "Knob", quantity: 1 }, { partId: "oled-096-i2c", name: "Screen", quantity: 1 }], ...extra,
});
const CANDIDATES = (): CandidateView[] => [
  candidate("c1", "Wide desk bar", "Keys in one row, screen and knob above", 102, 90, 27, 24.94, { recommended: true, tradeoffs: { good: ["Every key is under a finger", "Lowest cost"], bad: ["Takes the most desk space"] } }),
  candidate("c2", "Compact block", "Keys in a two by two square", 78, 92, 27, 26.1, { tradeoffs: { good: ["Smallest footprint", "Easy to move with one hand"], bad: ["Knob sits close to the keys"] }, scores: { cost: 0.6, size: 0.9, simplicity: 0.7, availability: 0.7, total: 0.69 } }),
  candidate("c3", "Low and slim", "Small controller, flat profile", 102, 74, 21, 27.4, { tradeoffs: { good: ["Lowest height"], bad: ["Costs a little more", "Less room inside for changes"] }, scores: { cost: 0.5, size: 0.8, simplicity: 0.6, availability: 0.6, total: 0.62 } }),
  candidate("c4", "Large screen", "A 2.4 inch colour screen", 128, 96, 30, 41.2, { feasible: false, problems: ["Costs $41.20, which is over your $35 limit.", "The screen needs more connections than this controller has free."], tradeoffs: { good: ["Much bigger screen"], bad: [] } }),
];
const QUESTIONS: ProjectView["questions"] = [
  { id: "q1", question: "How much desk space can it take?", why: "This decides whether the keys go in one row or a square.", options: [{ value: "small", label: "As small as possible" }, { value: "hand", label: "About a hand's width" }, { value: "any", label: "It does not matter" }], allowOther: true },
  { id: "q2", question: "What will you plug it into?", why: "Keyboard shortcuts differ between computers.", options: [{ value: "windows", label: "Windows" }, { value: "mac", label: "Mac" }, { value: "both", label: "Both" }], allowOther: false },
];
const spec = (d: Design): ProjectView["spec"] => ({ title: "Desk controller", summary: "A small USB controller with four keys, a volume knob and a screen.", requirements: d.requirements, assumptions: ["It is used indoors, on a desk.", "The computer is always on when the controller is used."], conflicts: [], unsupported: [], envelope: { verdict: "supported", reasons: ["Low voltage, USB powered, and every part is in the catalog."], decidedBy: ["sample"] } });

function blank(text: string, language: string, stage: ProjectView["stage"]): ProjectView {
  return { id: id("prj"), name: "New project", stage, stageDetail: null, createdAt: now(), updatedAt: now(), role: "owner", intent: { text, language, english: text === SAMPLE_INTENT.text ? SAMPLE_INTENT.english : text, channel: "text" }, spec: null, questions: [], candidates: [], selectedCandidateId: null, headRevisionId: null, revisions: [], messages: [] };
}

// Seed: one finished project, one waiting for a choice, one with questions, one rejected.
{
  const p = { ...blank(SAMPLE_INTENT.text, "hi-IN", "ready"), id: "sample", name: "Desk controller", intent: SAMPLE_INTENT, updatedAt: ago(18), candidates: CANDIDATES(), selectedCandidateId: "c1" };
  const d = sampleDesign();
  p.spec = spec(d);
  addRevision(p, d, "First design from your brief", "MatterWright", true, [], ago(95));
  const d2 = applyOps(d, [{ op: "set_mechanical", patch: { cornerRadiusMm: 8, color: { body: "#dfe5e3", base: "#26323c", accent: "#e2572b" } } }]);
  addRevision(p, d2, "Rounder corners and a cooler grey", "You", true, affectedNodes(d, d2).unaffected, ago(18));
  p.messages = [
    { id: "m1", role: "user", text: "किनारे थोड़े गोल कर दो", english: "Make the edges a little rounder", language: "hi-IN", createdAt: ago(20) },
    { id: "m2", role: "assistant", text: "कोनों को 6 से 8 मिमी कर दिया। बोर्ड और फ़र्मवेयर वही रहेंगे।", english: "I changed the corners from 6 to 8 mm. The board and firmware stay as they are.", language: "hi-IN", createdAt: ago(19) },
  ];
  projects.set(p.id, p);
  const c = { ...blank("ఒక గదిలో ఉష్ణోగ్రత, తేమ చూపించే చిన్న స్క్రీన్ కావాలి", "te-IN", "choosing"), id: "sample-choosing", name: "Desk controller, choosing", intent: SAMPLE_INTENT, spec: spec(d), questions: QUESTIONS.map((q, i) => ({ ...q, answer: ["hand", "both"][i] })), candidates: CANDIDATES(), updatedAt: ago(240) };
  projects.set(c.id, c);
  const q = { ...blank(SAMPLE_INTENT.text, "hi-IN", "clarifying"), id: "sample-questions", name: "Desk controller, questions", intent: SAMPLE_INTENT, questions: structuredClone(QUESTIONS), updatedAt: ago(300) };
  projects.set(q.id, q);
  const r = { ...blank("Make a smart switch that turns my 230 V water heater on and off", "en-IN", "rejected"), id: "sample-rejected", name: "Water heater switch", updatedAt: ago(1500), stageDetail: "This would switch mains electricity, which can injure someone if any part of it is wrong. MatterWright only makes low voltage devices powered by USB." };
  r.spec = { title: "Water heater switch", summary: "", requirements: [], assumptions: [], conflicts: [], unsupported: [{ message: "Switching 230 V mains power", alternative: "A USB desk display that shows room temperature, next to a certified smart plug that does the switching." }], envelope: { verdict: "unsupported", reasons: ["Mains voltage is never supported."], decidedBy: ["sample"] } };
  projects.set(r.id, r);

  // The other states a design can be in, so each screen can be looked at without engines.
  const more = (pid: string, name: string, shape: (r: RevisionView) => void) => {
    const x = { ...blank(SAMPLE_INTENT.english, "en-IN", "ready"), id: pid, name, spec: spec(d), updatedAt: ago(400) };
    const rev = addRevision(x, sampleDesign(), "First design from your brief", "MatterWright", true, [], ago(410));
    shape(rev);
    x.revisions = [summary(rev)];
    projects.set(x.id, x);
  };
  more("sample-ready", "Desk controller, checked", (v) => {
    v.evidence = v.evidence.filter((e) => e.result === "PASS");
    v.level = "DESIGN_CHECKED"; v.status = "passed";
    v.gate = { level: "DESIGN_CHECKED", next: "PROTOTYPE_APPROVED", blockers: [{ code: "approval", message: "A qualified reviewer has not approved this version." }] };
    const files: [string, NodeKind][] = [["engineering-package.zip", "package"], ["enclosure-top.stl", "cad.enclosure"], ["enclosure-base.stl", "cad.enclosure"], ["button-caps.stl", "cad.enclosure"], ["assembly.step", "cad.enclosure"], ["fabrication.zip", "eda.fab"], ["bom.csv", "eda.fab"], ["firmware.uf2", "fw.build"], ["schematic.pdf", "eda.schematic"]];
    v.artifacts.push(...files.map(([name, node]) => { const aid = id("art"); texts.set(`mock:${aid}`, "synthetic sample file\n"); return { id: aid, name, kind: name.split(".").at(-1)!, mediaType: "application/octet-stream", node, sha256: fakeHash(name), size: 22, url: `mock:${aid}` } satisfies ArtifactView; }));
  });
  more("sample-failed", "Desk controller, too wide", (v) => {
    v.evidence = v.evidence.map((e) => (e.checkId === "req.R5" ? { ...e, result: "FAIL" as const, explanation: "The case is 118.0 mm wide.", measurements: [{ name: "width_mm", value: 118, unit: "mm", op: "<=" as const, threshold: 110 }], suggestion: "Use fewer keys in one row, or switch to the compact layout." } : e));
    v.gate = gateFor(v.evidence); v.status = "failed";
  });
  const partly = (v: RevisionView, at: NodeView["status"]) => v.nodes.forEach((n, i) => { if (i < 5) return; n.status = i === 5 ? at : at === "running" ? "waiting" : "blocked"; n.durationMs = null; });
  more("sample-building", "Desk controller, building", (v) => { partly(v, "running"); v.status = "building"; v.evidence = []; v.artifacts = []; v.gate = { level: "DRAFT", next: "DESIGN_CHECKED", blockers: [{ code: "BUILDING", message: "Checks are still running." }] }; });
  more("sample-stopped", "Desk controller, stopped", (v) => { partly(v, "failed"); v.nodes[5]!.error = { code: "sample", message: "The sample engine ran out of time." } as NodeView["error"]; v.evidence = v.evidence.slice(0, 3); v.status = "incomplete"; });
}

function proposalFor(p: ProjectView, ops: Operation[], source: ProposalView["source"]): ProposalView {
  const base = need(revisions.get(p.headRevisionId ?? ""), "version").design, after = applyOps(base, ops);
  const a = sketchSize(base), b = sketchSize(after), nodes = affectedNodes(base, after);
  const diff: ProposalView["diff"] = [];
  const walk = (x: unknown, y: unknown, path: string) => {
    if (JSON.stringify(x) === JSON.stringify(y) || diff.length > 11) return;
    if (x && y && typeof x === "object" && typeof y === "object" && !Array.isArray(x)) for (const k of Object.keys({ ...x, ...y })) walk((x as never)[k], (y as never)[k], path ? `${path}.${k}` : k);
    else if (typeof x !== "object" && typeof y !== "object") diff.push({ path, label: path.split(".").slice(-2).join(" ").replace(/([A-Z])/g, " $1").toLowerCase().replace(/ mm$/, " (mm)"), before: String(x), after: String(y) });
  };
  walk(base.mechanical, after.mechanical, "mechanical");
  const n = (d: Design) => d.components.filter((c) => c.ref.startsWith("SW")).length;
  if (n(base) !== n(after)) diff.unshift({ path: "components", label: "buttons", before: String(n(base)), after: String(n(after)) });
  if (base.firmware.bindings !== after.firmware.bindings) for (const o of ops) if (o.op === "set_binding") diff.push({ path: "firmware.bindings", label: `${o.ref} action`, before: "current", after: o.action.type });
  const tooWide = b.w > 110;
  const prop: ProposalView = {
    id: id("prop"), projectId: p.id, baseRevisionId: p.headRevisionId!, source, status: "open",
    summary: ops.length === 1 ? "One change to the design" : `${ops.length} changes to the design`, rationale: "Only the steps that depend on this change run again.", operations: ops, feasible: b.w <= 220, problems: b.w > 220 ? ["The case would be too wide to print in one piece."] : [],
    diff, impact: { rebuild: [...nodes.direct, ...nodes.downstream], reuse: nodes.unaffected },
    deltas: { unitCostUsd: [base.manufacturing.costModel.unitUsd, after.manufacturing.costModel.unitUsd], widthMm: [a.w, b.w], depthMm: [a.d, b.d], heightMm: [a.h, b.h] },
    requirementEffects: [
      ...(n(base) !== n(after) ? [{ requirementId: "R1", statement: "Four buttons you can customise", before: `${n(base)} buttons`, after: `${n(after)} buttons` }] : []),
      ...(a.w !== b.w ? [{ requirementId: "R5", statement: "No wider than 110 mm", before: `${a.w.toFixed(1)} mm, met`, after: `${b.w.toFixed(1)} mm, ${tooWide ? "not met" : "met"}` }] : []),
    ],
  };
  proposals.set(prop.id, prop);
  return prop;
}

let signedIn = true;
const protos = new Map<string, PrototypeView[]>();
const quotes = new Map<string, QuoteView[]>();
const orders: OrderView[] = [];
const members: Member[] = [{ id: "u1", email: "you@example.com", name: "Sample user", role: "owner" }, { id: "u2", email: "reviewer@example.com", name: "Sample reviewer", role: "reviewer" }];
let keys: ApiKeyView[] = [{ id: "k1", name: "Laptop agent", scopes: ["read"], createdAt: ago(9000), lastUsedAt: ago(400) }];
const me = () => ({ user: { id: "u1", email: null, name: "Guest", guest: true, qualifiedReviewer: false }, org: { id: "o1", name: "Sample workspace", role: "owner" as const }, ai: { mode: "live" as const, spentInr: 12.4, budgetInr: 500 } });
const PROCEDURES = [
  { id: "t1", title: "Plug it in", requirementIds: ["R6"], steps: ["Look over the board for loose parts.", "Connect it to a USB port through a USB meter.", "Read the current after ten seconds."], measurement: { name: "Current", unit: "mA", max: 300 }, instrument: "USB power meter", safety: ["Unplug it at once if anything gets hot."] },
  { id: "t2", title: "Press every key", requirementIds: ["R1"], steps: ["Open a text editor.", "Press each key ten times.", "Count how many presses were seen."], measurement: { name: "Presses seen", unit: "of 40", min: 40, max: 40 }, instrument: null, safety: [] },
  { id: "t3", title: "Measure the case", requirementIds: ["R5"], steps: ["Close the case.", "Measure the widest point."], measurement: { name: "Width", unit: "mm", max: 110 }, instrument: "Calipers", safety: [] },
];
const NEXT: Partial<Record<OrderStatus, OrderStatus[]>> = { ORDERED: ["IN_PRODUCTION", "CANCELLED"], IN_PRODUCTION: ["INSPECTION", "FAILED"], INSPECTION: ["SHIPPED", "REWORK", "FAILED"], REWORK: ["INSPECTION"], SHIPPED: ["DELIVERED", "PARTIALLY_FULFILLED"] };
const findProto = (pid: string) => need([...protos.values()].flat().find((x) => x.id === pid), "prototype");
const findQuote = (qid: string) => need([...quotes.values()].flat().find((x) => x.id === qid), "quote");

const later = async <T>(v: T, ms = 160): Promise<T> => { await wait(ms); return structuredClone(v); };

export const mockApi: Api = {
  me: () => later(signedIn ? me() : null, 40),
  guest: () => { signedIn = true; return later(me()); },
  logout: async () => { signedIn = false; },
  capabilities: () => later({
    deviceClasses: ["desk-controller", "sensor-display", "environment-monitor", "led-accessory"], blocks: { buttons: { max: 12 }, encoders: { max: 2 }, displays: { max: 1 }, leds: { max: 6 }, climateSensors: { max: 1 }, lightSensors: { max: 1 }, buzzers: { max: 1 } }, electrical: { supply: "USB 5 V", logic: "3.3 V", layers: 2 },
    prohibited: [{ id: "mains", label: "Mains or high voltage", why: "Mains and high-voltage circuits can kill and need a qualified engineer and certification.", alternative: "A USB-powered controller that sends commands to an already certified smart plug." }, { id: "medical", label: "Medical devices", why: "Diagnosis and treatment devices are regulated and need clinical validation.", alternative: "A room temperature and humidity display." }],
    ai: { mode: "live", models: { chat: "sample" } }, outputs: ["KiCad 9 project", "Gerber and drill", "STEP", "STL", "UF2 firmware", "firmware source"], requiresPerson: ["prototype approval", "physical test entry", "quote approval", "ordering"], notProvided: ["certification", "real supplier integration", "strength, thermal or EMC simulation"],
  }),
  benchNote: () => later({ transcript: "one hundred and eighteen milliamps, steady", observation: "Current was steady after ten seconds.", value: 118, note: "Check the number before you save it." }, 900),
  datasheets: () => later([]),
  uploadDatasheet: () => Promise.reject(new ApiFailure(503, "ai_offline", "Sample mode does not read files")),
  reviewFact: () => Promise.reject(new ApiFailure(404, "not_found", "There is nothing to review in sample mode")),
  usage: () => later({ byService: [{ service: "chat", model: "sample", calls: 6, cached: 2, cost_inr: 9.1, failed: 0 }, { service: "translate", model: "sample", calls: 9, cached: 4, cost_inr: 2.2, failed: 0 }, { service: "speech", model: "sample", calls: 2, cached: 0, cost_inr: 1.1, failed: 0 }] }),
  retry: (pid) => later(need(projects.get(pid), "project")),
  deleteProject: async (pid) => { projects.delete(pid); },
  recordQuote: async (qid, b) => { const q = findQuote(qid); q.status = "quoted"; q.confirmed = true; q.lines = b.lines.map((l, i) => ({ id: `m${i}`, ...l, basis: "confirmed" as const, note: `Supplier reference ${b.reference}` })); q.totalUsd = q.lines.reduce((t, l) => t + l.amountUsd, 0); q.leadTimeDays = b.leadTimeDays; q.validUntil = b.validUntil; return later(q); },
  parts: (q) => later(Object.values(sampleDesign().parts).filter((p) => `${p.name} ${p.manufacturer} ${p.mpn}`.toLowerCase().includes(q.toLowerCase()))),
  transcribe: () => later({ text: SAMPLE_INTENT.text, language: SAMPLE_INTENT.language, english: SAMPLE_INTENT.english }, 900),
  speak: async () => { throw new ApiFailure(503, "sample", "Speech is not part of the sample data."); },
  projects: () => later([...projects.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map((p) => ({ id: p.id, name: p.name, stage: p.stage, updatedAt: p.updatedAt, level: p.headRevisionId ? "DRAFT" as const : null, revisionNumber: p.revisions.length || null, summary: p.spec?.summary || p.intent.english }))),
  createProject: async (b) => {
    if (/230|mains|heater/i.test(b.text)) return later(projects.get("sample-rejected")!);
    const p = blank(b.text, b.language ?? "en-IN", "compiling");
    p.stageDetail = "Understanding what you asked for";
    projects.set(p.id, p);
    void (async () => { await wait(2600); p.name = "Desk controller"; p.stage = "clarifying"; p.stageDetail = null; p.questions = structuredClone(QUESTIONS); emit(p.id, { type: "project", projectId: p.id }); })();
    return later(p);
  },
  project: (pid) => later(need(projects.get(pid), "project"), 60),
  answers: async (pid, a) => {
    const p = need(projects.get(pid), "project");
    for (const x of a) { const q = p.questions.find((y) => y.id === x.questionId); if (q) q.answer = x.value; }
    p.stage = "compiling"; p.stageDetail = "Writing the specification and comparing designs";
    void (async () => { await wait(1800); p.spec = spec(sampleDesign()); p.candidates = CANDIDATES(); p.stage = "choosing"; p.stageDetail = null; emit(p.id, { type: "project", projectId: p.id }); })();
    return later(p);
  },
  selectCandidate: async (pid, cid) => {
    const p = need(projects.get(pid), "project");
    p.selectedCandidateId = cid; p.stage = "designing";
    const r = addRevision(p, sampleDesign(), "First design from your brief", "MatterWright", false);
    void runBuild(p, r);
    return later(r);
  },
  message: async (pid, b) => {
    const p = need(projects.get(pid), "project");
    p.messages.push({ id: id("m"), role: "user", text: b.text, language: b.language, createdAt: now() });
    await wait(900);
    const six = /six|6|छह|छः/i.test(b.text);
    const proposal = proposalFor(p, six ? [{ op: "set_button_count", value: 6 }] : [{ op: "set_mechanical", patch: { cornerRadiusMm: 12, wallMm: 2.8 } }], "chat");
    const m: MessageView = { id: id("m"), role: "assistant", text: six ? "Six buttons need a wider case. Here is what would change." : "Here is what that would change. Nothing is applied until you say so.", language: "en-IN", createdAt: now(), proposalId: proposal.id };
    p.messages.push(m);
    return later({ message: m, proposal });
  },
  propose: async (pid, b) => later(proposalFor(need(projects.get(pid), "project"), b.operations, "control"), 420),
  accept: async (prid) => {
    const pr = need(proposals.get(prid), "change"), p = need(projects.get(pr.projectId), "project");
    pr.status = "accepted";
    const r = addRevision(p, applyOps(need(revisions.get(pr.baseRevisionId), "version").design, pr.operations), pr.summary, "You", false, pr.impact.reuse);
    p.stage = "designing";
    void runBuild(p, r);
    return later(r);
  },
  reject: async (prid) => { const pr = need(proposals.get(prid), "change"); pr.status = "rejected"; return later(pr); },
  duplicate: async (pid) => { const p = structuredClone(need(projects.get(pid), "project")); p.id = id("prj"); p.name += ", copy"; p.updatedAt = now(); projects.set(p.id, p); return later(p); },
  members: () => later(members),
  removeMember: async (_, u) => { const i = members.findIndex((m) => m.id === u); if (i >= 0) members.splice(i, 1); return later(undefined); },
  addMember: async (_, b) => { members.push({ id: id("u"), email: b.email, role: b.role }); return later(members); },
  revision: (rid) => later(need(revisions.get(rid), "version"), 80),
  build: (rid) => later(need(revisions.get(rid), "version")),
  cancel: async (rid) => { const r = need(revisions.get(rid), "version"); r.status = "incomplete"; for (const n of r.nodes) if (n.status !== "succeeded") n.status = "cancelled"; return later(r); },
  repair: async (rid) => { const r = need(revisions.get(rid), "version"); return later({ proposals: [], unrepairable: r.evidence.filter((e) => e.result === "NOT_RUN").map((e) => `${e.title}: nothing in the design can fix a check that did not run.`) }, 700); },
  compare: async (a, b) => {
    const x = need(revisions.get(a), "version"), y = need(revisions.get(b), "version"), sx = sketchSize(x.design), sy = sketchSize(y.design);
    const diff = (["cornerRadiusMm", "wallMm", "tiltDeg", "finish"] as const).filter((k) => x.design.mechanical[k] !== y.design.mechanical[k]).map((k) => ({ path: `mechanical.${k}`, label: { cornerRadiusMm: "Corner radius", wallMm: "Wall thickness", tiltDeg: "Tilt", finish: "Finish" }[k], before: String(x.design.mechanical[k]), after: String(y.design.mechanical[k]) }));
    if (x.design.mechanical.color.body !== y.design.mechanical.color.body) diff.push({ path: "mechanical.color.body", label: "Case colour", before: x.design.mechanical.color.body, after: y.design.mechanical.color.body });
    return later({ diff, deltas: { unitCostUsd: [x.design.manufacturing.costModel.unitUsd, y.design.manufacturing.costModel.unitUsd], widthMm: [sx.w, sy.w], depthMm: [sx.d, sy.d], heightMm: [sx.h, sy.h] }, checks: x.evidence.map((e) => ({ checkId: e.checkId, before: e.result, after: y.evidence.find((z) => z.checkId === e.checkId)?.result ?? null })) });
  },
  testPlan: () => later(PROCEDURES),
  approve: async () => { throw new ApiFailure(409, "gate_blocked", "Approval is not possible yet. Every required check has to pass first."); },
  prototypes: (pid) => later(protos.get(pid) ?? []),
  addPrototype: async (pid, b) => { const r = need(revisions.get(b.revisionId), "version"); const v: PrototypeView = { id: id("pt"), serial: b.serial, revisionId: r.id, revisionHash: r.hash, firmwareSha256: fakeHash("fw"), status: "registered", createdAt: now(), results: [] }; protos.set(pid, [...(protos.get(pid) ?? []), v]); return later(v); },
  addResult: async (ptid, b) => { const v = findProto(ptid); v.status = "testing"; v.results.push({ id: id("res"), procedureId: b.procedureId, origin: "physical", value: b.value ?? null, observation: b.observation, pass: b.pass ?? true, instrument: b.instrument ?? null, calibrationDue: b.calibrationDue ?? null, conditions: b.conditions, operator: "You", createdAt: now(), evidenceArtifactId: null, countsTowardRelease: !!b.instrument, exclusionReason: b.instrument ? null : "No instrument was named." }); return later(v); },
  syntheticRun: async (ptid) => { const v = findProto(ptid); for (const t of PROCEDURES) v.results.push({ id: id("res"), procedureId: t.id, origin: "synthetic", value: t.measurement?.max ?? null, observation: "Made-up result to show the flow", pass: true, instrument: null, calibrationDue: null, conditions: "None", operator: "Sample run", createdAt: now(), evidenceArtifactId: null, countsTowardRelease: false, exclusionReason: "Made-up results never count." }); return later(v); },
  quotes: (rid) => later({ quotes: quotes.get(rid) ?? [], providers: [{ id: "sample-fab", name: "Sample workshop (simulated)", mode: "mock" as const, limits: { quantity: [1, 100] as [number, number] }, note: "Simulated provider for trying the workflow. No order reaches a real workshop." }, { id: "manual-rfq", name: "Your own supplier, quoted by hand", mode: "manual" as const, limits: { quantity: [1, 1000] as [number, number] }, note: "Send the package yourself and enter the prices you receive." }] }),
  addQuote: async (rid, b) => {
    const r = need(revisions.get(rid), "version"), lines = r.design.manufacturing.costModel.lines.map((l) => ({ id: l.id, label: l.label, category: l.category, amountUsd: Math.round(l.unitUsd * b.quantity * 100) / 100, basis: "estimate" as const, note: "Sample rate" }));
    const q: QuoteView = { id: id("qt"), revisionId: rid, revisionHash: r.hash, quantity: b.quantity, status: "draft", provider: b.providerId === "manual-rfq" ? { id: "manual-rfq", name: "Your own supplier, quoted by hand", mode: "manual" } : { id: "sample-fab", name: "Sample workshop (simulated)", mode: "mock" }, lines, totalUsd: lines.reduce((s, l) => s + l.amountUsd, 0), confirmed: false, leadTimeDays: null, validUntil: null, disclaimer: "This is a planning estimate from a demo provider. No factory has seen it.", createdAt: now() };
    quotes.set(rid, [...(quotes.get(rid) ?? []), q]); return later(q);
  },
  quoteAction: async (qid, a) => { const q = findQuote(qid); if (a === "request" && q.provider.mode === "manual") q.status = "requested"; else if (a === "request") { q.status = "quoted"; q.leadTimeDays = 14; q.validUntil = new Date(Date.now() + 12096e5).toISOString(); } else q.status = "approved"; return later(q, 500); },
  orders: () => later(orders),
  order: async (qid) => { const q = findQuote(qid); const o: OrderView = { id: id("ord"), quoteId: q.id, projectId: "sample", status: "ORDERED", synthetic: true, packageSha256: fakeHash("pkg"), events: [{ at: now(), status: "ORDERED", note: "Demo order. Nothing was bought.", actor: "You" }], allowedNext: NEXT.ORDERED! }; orders.push(o); return later(o); },
  transition: async (oid, b) => { const o = need(orders.find((x) => x.id === oid), "order"); o.status = b.to; o.events.push({ at: now(), status: b.to, note: b.note, actor: "You" }); o.allowedNext = NEXT[b.to] ?? []; return later(o); },
  keys: () => later(keys),
  addKey: async (b) => { const k = { id: id("k"), ...b, createdAt: now(), lastUsedAt: null }; keys = [...keys, k]; return later({ ...k, key: "mwk_sample_not_a_real_key" }); },
  deleteKey: async (kid) => { keys = keys.filter((k) => k.id !== kid); },
  subscribe: (pid, h) => { const set = listeners.get(pid) ?? new Set(); set.add(h); listeners.set(pid, set); h.onState("live"); return () => set.delete(h); },
  bytes: async (url) => new TextEncoder().encode(need(texts.get(url), "file")).buffer as ArrayBuffer,
  text: async (url) => need(texts.get(url), "file"),
};
