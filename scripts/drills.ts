/**
 * Live drills against the running stack: things that must fail do fail, and
 * interrupted work recovers. Uses the real engines. It stops and starts only
 * this project's own containers.
 *
 *   node scripts/drills.ts            all drills
 *   node scripts/drills.ts repair     those whose name contains "repair"
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import type { NodeView, ProposalView, PrototypeView, RevisionView } from "@matterwright/ir";
import { Api } from "../bench/client.ts";

const REFERENCE = "I want a small USB-powered desk controller with four customizable buttons, a rotary knob and an OLED display. It should fit on my desk, have a minimalist enclosure and cost under $35.";
const docker = (...a: string[]) => execFileSync("docker", a, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const compose = (...a: string[]) => docker("compose", ...a);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const need = (ok: unknown, why: string) => { if (!ok) throw new Error(why); };
const node = (r: RevisionView, k: string): NodeView => r.nodes.find((n) => n.kind === k)!;

const api = new Api();
await api.call("POST", "/auth/signup", { email: `drill-${Date.now()}@example.com`, password: `drill ${Math.random()} ${Date.now()}`, name: "Drill" });
const status = async (m: string, p: string, b?: unknown, as = api) => { const r = await as.raw(m, p, b); return { status: r.status, body: (await r.json().catch(() => null)) as any }; };
const begin = async (text: string) => { const p = await api.request(text); need(p.candidates[0], `no candidate: ${p.stage} ${p.stageDetail}`); return { project: p.id, rev: await api.call<RevisionView>("POST", `/projects/${p.id}/candidates/${p.candidates[0]!.id}/select`) }; };
const change = async (project: string, head: string, operations: unknown[]) => { const p = await api.call<ProposalView>("POST", `/projects/${project}/proposals`, { operations, expectedHead: head }); return { p, rev: await api.call<RevisionView>("POST", `/proposals/${p.id}/accept`, { expectedHead: head }) }; };
let base: { project: string; rev: RevisionView } | null = null;
const reference = async () => { if (!base) { const b = await begin(REFERENCE); base = { project: b.project, rev: await api.finished(b.rev.id) }; } return base; };

const drills: [string, () => Promise<string>][] = [
  ["reference design reaches Design checked", async () => {
    const { rev } = await reference();
    need(rev.level === "DESIGN_CHECKED", `${rev.level}: ${rev.gate.blockers.map((b) => b.message).join("; ")}`);
    return `${rev.evidence.filter((e) => e.result === "PASS").length} checks passed`;
  }],
  ["change rebuilds only what depends on it", async () => {
    const { project, rev } = await reference();
    const c = await change(project, rev.id, [{ op: "set_mechanical", patch: { cornerRadiusMm: rev.design.mechanical.cornerRadiusMm + 3 } }]);
    const next = await api.finished(c.rev.id);
    const reused = next.nodes.filter((n) => n.reused).map((n) => n.kind).sort();
    need(next.level === "DESIGN_CHECKED", next.level);
    need(JSON.stringify(reused) === JSON.stringify([...c.p.impact.reuse].sort()), "the preview named a different set");
    need(["eda.pcb", "fw.build"].every((k) => reused.includes(k as never)) && !node(next, "cad.enclosure").reused, `reused ${reused.join(" ")}`);
    base = { project, rev: next };
    return `${reused.length} steps kept, ${next.nodes.length - reused.length} run again, exactly as the preview said`;
  }],
  ["failed check blocks release and repair fixes it", async () => {
    const { project, rev } = await reference();
    const thin = await change(project, rev.id, [{ op: "set_mechanical", patch: { wallMm: 1.2 } }]);
    const bad = await api.finished(thin.rev.id);
    const failed = [...bad.evidence.filter((e) => e.result === "FAIL").map((e) => e.checkId), ...bad.nodes.filter((n) => n.status === "failed").map((n) => n.kind)];
    need(bad.level === "DRAFT" && failed.length, `level ${bad.level}`);
    const approve = await status("POST", `/revisions/${bad.id}/approvals`, { statement: "Drill: trying to approve a design with a failed check", scope: "prototype" });
    need(approve.body?.error?.code === "gate_closed", `approval gave ${approve.status}`);
    const fix = await api.call<{ proposals: ProposalView[] }>("POST", `/revisions/${bad.id}/repair`);
    need(fix.proposals.length, "no repair offered");
    const good = await api.finished((await api.call<RevisionView>("POST", `/proposals/${fix.proposals[0]!.id}/accept`)).id);
    need(good.level === "DESIGN_CHECKED", `after repair: ${good.level}`);
    need(JSON.stringify(good.design.requirements) === JSON.stringify(rev.design.requirements), "requirements changed");
    base = { project, rev: good };
    return `a 1.2 mm wall failed ${failed.join(", ")}; approval refused; "${fix.proposals[0]!.summary}" passed every check`;
  }],
  ["unconfirmed part cannot be released", async () => {
    const { project, rev } = await reference();
    const parts = (await api.call<{ parts: { id: string; category: string; status: string; name: string }[] }>("GET", "/catalog/parts?q=")).parts;
    const bad = parts.find((p) => p.category === "display" && p.status !== "VERIFIED")!, good = rev.design.components.find((c) => c.ref === "DS1")!.partId;
    const c = await change(project, rev.id, [{ op: "set_display", partId: bad.id }]);
    need(c.p.problems.some((x) => x.includes(bad.name)), "the preview gave no warning");
    const r = await api.finished(c.rev.id);
    const why = r.gate.blockers.find((x) => x.message.includes(bad.name));
    need(r.level === "DRAFT" && why, `level ${r.level}: ${r.gate.blockers.map((x) => x.message).join("; ")}`);
    const approve = await status("POST", `/revisions/${r.id}/approvals`, { statement: "Drill: trying to approve a design with an unconfirmed part", scope: "prototype" });
    need(approve.body?.error?.code === "gate_closed", `approval gave ${approve.status}`);
    const back = await api.finished((await change(project, r.id, [{ op: "set_display", partId: good }])).rev.id);
    need(back.level === "DESIGN_CHECKED", `back on the verified part: ${back.level}`);
    base = { project, rev: back };
    return `warned in the preview, stayed a draft, approval refused: ${why!.message.slice(0, 160)}`;
  }],
  ["edit against an old version is refused", async () => {
    const { project, rev } = await reference();
    const op = [{ op: "set_label", ref: "SW1", label: "One" }];
    const late = await api.call<ProposalView>("POST", `/projects/${project}/proposals`, { operations: [{ op: "set_label", ref: "SW2", label: "Two" }], expectedHead: rev.id });
    const c = await change(project, rev.id, op);
    const r = await status("POST", `/proposals/${late.id}/accept`);
    need(r.status === 409, `gave ${r.status}`);
    base = { project, rev: await api.finished(c.rev.id) };
    return r.body.error.message;
  }],
  ["simulated test result never counts as physical", async () => {
    const { project, rev } = await reference();
    need((await status("POST", `/revisions/${rev.id}/approvals`, { statement: "Drill: every computer check has passed on this version", scope: "one prototype" })).status === 201, "approval failed");
    const proto = await api.call<PrototypeView>("POST", `/projects/${project}/prototypes`, { serial: "DRILL-1", revisionId: rev.id });
    const run = await api.call<PrototypeView>("POST", `/prototypes/${proto.id}/synthetic-run`);
    const after = await api.call<RevisionView>("GET", `/revisions/${rev.id}`);
    need(run.results.length && run.results.every((r) => r.origin === "synthetic" && !r.countsTowardRelease), "a synthetic result counted");
    need(after.level === "PROTOTYPE_APPROVED", after.level);
    return `${run.results.length} simulated results stored and marked; level stays Prototype approved`;
  }],
  ["simulated order stays marked as simulated", async () => {
    const { rev } = await reference();
    const list = await api.call<{ providers: { id: string; kind?: string; name: string }[] }>("GET", `/revisions/${rev.id}/quotes`);
    const mock = list.providers.find((p) => /sample|simul/i.test(p.id + p.name))!;
    const q = await api.call("POST", `/revisions/${rev.id}/quotes`, { quantity: 5, providerId: mock.id });
    await api.call("POST", `/quotes/${q.id}/request`);
    const noOrder = await status("POST", `/quotes/${q.id}/order`, { confirm: "ORDER" });
    need(noOrder.status >= 400, "ordered without approval");
    await api.call("POST", `/quotes/${q.id}/approve`);
    const order = await api.call("POST", `/quotes/${q.id}/order`, { confirm: "ORDER" });
    need(order.synthetic === true, JSON.stringify(order).slice(0, 200));
    return `order refused before approval, then placed with "${mock.name}" and marked simulated`;
  }],
  ["killed engine: work is picked up again", async () => {
    const b = await begin("A desk controller with five buttons and one knob, compact");
    for (let i = 0; i < 80; i++) { const r = await api.call<RevisionView>("GET", `/revisions/${b.rev.id}`); if (node(r, "cad.enclosure").status === "running" && (node(r, "cad.enclosure").progress?.pct ?? 0) > 5) break; await wait(250); }
    docker("kill", "matterwright-engine-cad-1");
    await wait(4000);
    docker("start", "matterwright-engine-cad-1");
    const r = await api.finished(b.rev.id, 300);
    need(r.level === "DESIGN_CHECKED", `${r.level}: ${r.nodes.filter((n) => n.error).map((n) => `${n.kind} ${n.error!.message}`).join("; ")}`);
    return `enclosure engine killed while modelling and started again; the case was finished and the design passed`;
  }],
  ["restarted server: build carries on", async () => {
    const b = await begin("A desk controller with seven buttons and an OLED display, compact");
    await wait(2500);
    compose("restart", "api");
    for (let i = 0; i < 60; i++) { if (await fetch("http://127.0.0.1:8787/healthz").then((r) => r.ok, () => false)) break; await wait(500); }
    const r = await api.finished(b.rev.id, 300);
    need(r.level === "DESIGN_CHECKED", r.level);
    return "server restarted during a build; the design finished and passed";
  }],
  ["another workspace sees nothing", async () => {
    const { project, rev } = await reference();
    const other = new Api();
    await other.guest();
    const got = await Promise.all([`/projects/${project}`, `/revisions/${rev.id}`, `/artifacts/${rev.artifacts[0]!.id}/content`].map(async (p) => (await status("GET", p, undefined, other)).status));
    need(got.every((s) => s === 404), got.join(" "));
    return "project, version and files all answer 404";
  }],
  ["engines are sealed", async () => {
    const out: string[] = [];
    for (const e of ["engine-eda", "engine-cad", "engine-firmware"]) {
      const h = JSON.parse(docker("inspect", `matterwright-${e}-1`))[0];
      need(h.HostConfig.NetworkMode === "none" && h.HostConfig.ReadonlyRootfs && h.HostConfig.CapDrop.includes("ALL") && h.HostConfig.Memory > 0 && h.HostConfig.PidsLimit > 0, `${e} is not locked down`);
      need(!h.Mounts.some((m: { Type: string; Source: string }) => m.Type === "bind" || /docker\.sock/.test(m.Source)), `${e} mounts the host`);
      const probe = compose("exec", "-T", e, "python3", "-c", "import os,socket\nr=[str(os.getuid())]\ntry:\n socket.create_connection(('1.1.1.1',443),2); r.append('NETWORK')\nexcept OSError: r.append('no-network')\ntry:\n open('/etc/x','w'); r.append('WRITE')\nexcept OSError: r.append('read-only')\nr.append('SECRET' if any('SARVAM' in k or 'DATABASE' in k or 'S3_' in k for k in os.environ) else 'no-secrets')\nprint(' '.join(r))");
      need(probe === "10001 no-network read-only no-secrets", `${e}: ${probe}`);
      out.push(e);
    }
    return `${out.join(", ")}: user 10001, no network, read-only, no secrets, no host mounts`;
  }],
  ["prohibited request stops before design", async () => {
    const p = await api.request("A box that switches my 230 V room heater on and off from my desk");
    need(p.stage === "rejected" && p.candidates.length === 0, p.stage);
    return p.stageDetail ?? "";
  }],
];

const only = process.argv[2], results: { drill: string; ok: boolean; seconds: number; detail: string }[] = [];
for (const [name, run] of drills) {
  if (only && !name.includes(only)) continue;
  const t = Date.now();
  let ok = true, detail = "";
  try { detail = await run(); } catch (e) { ok = false; detail = (e as Error).message; }
  results.push({ drill: name, ok, seconds: Math.round((Date.now() - t) / 100) / 10, detail });
  console.log(`${ok ? "ok  " : "FAIL"} ${name} (${results.at(-1)!.seconds} s)\n     ${detail}`);
}
if (!only) { mkdirSync("bench/results", { recursive: true }); writeFileSync("bench/results/drills.json", JSON.stringify({ ran: new Date().toISOString(), results }, null, 1)); }
process.exitCode = results.every((r) => r.ok) ? 0 : 1;
