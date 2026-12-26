import assert from "node:assert/strict";
import { rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import type { NodeView, ProposalView } from "@matterwright/ir";
import { unzipSync } from "fflate";
import { outcome } from "./fake-engine.ts";
import { boot, Client, type Box } from "./harness.ts";

const quiet = console.log;
before(() => { console.log = () => {}; });
after(() => { console.log = quiet; });

describe("one design from request to order", () => {
  let box: Box, ann: Client;
  before(async () => { box = await boot(); ann = await new Client(box).signup("ann"); });
  after(() => box.close());
  let revId = "", projectId = "";

  test("a request becomes a checked design with evidence for every mandatory check", async () => {
    const { project, revision } = await ann.built();
    projectId = project.id; revId = revision.id;
    assert.equal(revision.level, "DESIGN_CHECKED", JSON.stringify(revision.gate.blockers));
    assert.ok(revision.evidence.every((e) => e.revisionHash === revision.hash && e.inputKey));
    assert.ok(revision.nodes.every((n) => n.status === "succeeded" && !n.reused));
    assert.equal(project.stage, "ready");
  });
  test("the package names this revision and carries a hash for each file", async () => {
    const r = await ann.rev(revId), zip = r.artifacts.find((a) => a.kind === "engineering-package")!;
    const res = await ann.call("GET", `/artifacts/${zip.id}/content`);
    const files = unzipSync(new Uint8Array(await res.res.arrayBuffer()));
    const manifest = JSON.parse(new TextDecoder().decode(files["manifest.json"]));
    assert.equal(manifest.revisionHash, r.hash);
    assert.ok(manifest.files.length > 8);
    assert.match(new TextDecoder().decode(files["README.md"]), /not a certified product/);
  });
  test("a stored revision cannot be edited, even with direct database access", async () => {
    await assert.rejects(box.db.query("update revisions set hash = 'x' where id = $1", [revId]), /immutable/);
    await assert.rejects(box.db.query("update evidence set check_id = 'x' where revision_id = $1", [revId]), /append-only/);
  });
  test("a prototype cannot be registered and a quote cannot be sent before approval", async () => {
    assert.equal((await ann.call("POST", `/projects/${projectId}/prototypes`, { serial: "MW-001", revisionId: revId })).body.error.code, "not_approved");
    const q = (await ann.call("POST", `/revisions/${revId}/quotes`, { quantity: 5, providerId: "sample-fab" })).body;
    assert.equal(q.confirmed, false);
    assert.equal((await ann.call("POST", `/quotes/${q.id}/request`)).body.error.code, "gate_closed");
  });
  test("an API key can design but cannot approve, measure or spend", async () => {
    const k = (await ann.call("POST", "/keys", { name: "agent", scopes: ["read", "design", "quote"] })).body;
    const bot = new Client(box); bot.key = k.key;
    assert.equal((await bot.call("GET", `/revisions/${revId}`)).status, 200);
    assert.equal((await bot.call("POST", `/revisions/${revId}/approvals`, { statement: "I looked at all of it carefully", scope: "all" })).status, 403);
    assert.equal((await bot.call("POST", "/keys", { name: "x", scopes: ["read"] })).status, 403);
    const head = (await bot.call("GET", `/projects/${projectId}`)).body.headRevisionId;
    assert.equal((await bot.call("POST", `/projects/${projectId}/proposals`, { operations: [{ op: "set_requirement_value", requirementId: "R1", value: 1 }], expectedHead: head })).status, 403);
    const ro = (await ann.call("POST", "/keys", { name: "reader", scopes: ["read"] })).body;
    const reader = new Client(box); reader.key = ro.key;
    assert.equal((await reader.call("POST", `/projects/${projectId}/duplicate`)).status, 403);
  });
  test("synthetic results are stored, marked and never open the physical gate", async () => {
    const ok = await ann.call("POST", `/revisions/${revId}/approvals`, { statement: "Reviewed schematic, board and enclosure files", scope: "one prototype" });
    assert.equal(ok.body.level, "PROTOTYPE_APPROVED");
    const p = (await ann.call("POST", `/projects/${projectId}/prototypes`, { serial: "MW-001", revisionId: revId })).body;
    const s = (await ann.call("POST", `/prototypes/${p.id}/synthetic-run`)).body;
    assert.ok(s.results.length > 5);
    assert.ok(s.results.every((r: { countsTowardRelease: boolean; origin: string }) => !r.countsTowardRelease && r.origin === "synthetic"));
    const gate = (await ann.rev(revId)).gate;
    assert.equal(gate.level, "PROTOTYPE_APPROVED");
    assert.ok(gate.blockers.every((b) => b.code === "synthetic"));
  });
  test("measured values decide the result, and expired calibration does not count", async () => {
    const p = (await ann.call("GET", `/projects/${projectId}/prototypes`)).body.prototypes[0];
    const base = { procedureId: "rail-voltage", observation: "Read on the bench", instrument: "Multimeter", conditions: "22 °C" };
    const bad = (await ann.call("POST", `/prototypes/${p.id}/results`, { ...base, value: 2.9, pass: true })).body;
    assert.equal(bad.results.at(-1).pass, false, "the operator cannot overrule the limit");
    const old = (await ann.call("POST", `/prototypes/${p.id}/results`, { ...base, value: 3.3, calibrationDue: "2020-01-01" })).body;
    assert.equal(old.results.at(-1).countsTowardRelease, false);
    assert.equal((await ann.call("POST", `/prototypes/${p.id}/results`, { procedureId: "rail-voltage", observation: "x", conditions: "y", value: 3.3 })).body.error.code, "instrument_required");
  });
  test("simulated manufacturing: quote, approval, one order, legal transitions only", async () => {
    const q = (await ann.call("GET", `/revisions/${revId}/quotes`)).body.quotes[0];
    assert.equal((await ann.call("POST", `/quotes/${q.id}/order`, { confirm: "ORDER" })).status, 409, "not approved yet");
    const quoted = (await ann.call("POST", `/quotes/${q.id}/request`)).body;
    assert.equal(quoted.status, "quoted"); assert.equal(quoted.confirmed, false); assert.match(quoted.disclaimer, /Simulated/);
    await ann.call("POST", `/quotes/${q.id}/approve`);
    assert.equal((await ann.call("POST", `/quotes/${q.id}/order`, { confirm: "yes" })).status, 422);
    const o = (await ann.call("POST", `/quotes/${q.id}/order`, { confirm: "ORDER" })).body;
    assert.equal(o.synthetic, true); assert.match(o.packageSha256, /^[0-9a-f]{64}$/);
    assert.equal((await ann.call("POST", `/quotes/${q.id}/order`, { confirm: "ORDER" })).body.error.code, "already_ordered");
    assert.equal((await ann.call("POST", `/orders/${o.id}/transition`, { to: "DELIVERED", note: "skip" })).body.error.code, "bad_transition");
    for (const to of ["IN_PRODUCTION", "INSPECTION", "REWORK", "INSPECTION", "SHIPPED", "DELIVERED"]) assert.equal((await ann.call("POST", `/orders/${o.id}/transition`, { to, note: "ok" })).body.status, to);
  });
});

describe("changes", () => {
  let box: Box, ann: Client;
  before(async () => { box = await boot(); ann = await new Client(box).signup("ann"); });
  after(() => box.close());
  const propose = async (projectId: string, head: string, operations: unknown[]) => (await ann.call<ProposalView>("POST", `/projects/${projectId}/proposals`, { operations, expectedHead: head })).body;
  const by = (nodes: NodeView[], k: string) => nodes.find((n) => n.kind === k)!;

  test("only affected work is rebuilt, and the preview said so", async () => {
    const { project, revision } = await ann.built();
    const p = await propose(project.id, revision.id, [{ op: "set_mechanical", patch: { wallMm: revision.design.mechanical.wallMm + 0.6 } }]);
    assert.ok(p.feasible);
    const jobs = box.engines.jobs.length;
    const next = (await ann.call("POST", `/proposals/${p.id}/accept`, { expectedHead: revision.id })).body;
    await box.settle();
    const r = await ann.rev(next.id);
    assert.equal(r.parentId, revision.id);
    assert.equal(r.level, "DESIGN_CHECKED", JSON.stringify(r.gate.blockers));
    assert.deepEqual(box.engines.jobs.slice(jobs).map((x) => x.kind).sort(), ["cad.enclosure", "verify.geometry"]);
    assert.deepEqual(r.nodes.filter((n) => n.reused).map((n) => n.kind).sort(), [...p.impact.reuse].sort());
    assert.ok(r.evidence.every((e) => e.revisionHash === r.hash));
    assert.equal((await ann.rev(revision.id)).hash, revision.hash, "the old version is untouched");
  });
  test("colour rebuilds no engineering files but the package is new", async () => {
    const { project, revision } = await ann.built("a desk controller with 3 buttons and an oled display");
    const p = await propose(project.id, revision.id, [{ op: "set_mechanical", patch: { color: { body: "#101010", base: "#202020", accent: "#303030" } } }]);
    const jobs = box.engines.jobs.length;
    const next = (await ann.call("POST", `/proposals/${p.id}/accept`)).body;
    await box.settle();
    const r = await ann.rev(next.id);
    assert.equal(box.engines.jobs.length, jobs);
    assert.equal(by(r.nodes, "package").reused, false);
  });
  test("an edit against an old version is refused", async () => {
    const { project, revision } = await ann.built("a desk controller with 2 buttons");
    const a = await propose(project.id, revision.id, [{ op: "set_label", ref: "SW1", label: "One" }]);
    const b = await propose(project.id, revision.id, [{ op: "set_label", ref: "SW2", label: "Two" }]);
    assert.equal((await ann.call("POST", `/proposals/${a.id}/accept`)).status, 201);
    const late = await ann.call("POST", `/proposals/${b.id}/accept`);
    assert.equal(late.status, 409);
    assert.equal((await ann.call("POST", `/projects/${project.id}/proposals`, { operations: [{ op: "set_label", ref: "SW2", label: "Two" }], expectedHead: revision.id })).body.error.code, "stale_head");
  });
  test("chat works offline with typed edits and changes nothing by itself", async () => {
    const { project, revision } = await ann.built("a desk controller with 2 buttons and an oled display");
    const m = (await ann.call("POST", `/projects/${project.id}/messages`, { text: "make the walls thicker", language: "en-IN" })).body;
    assert.ok(m.proposal, m.message.text);
    assert.equal((await ann.call("GET", `/projects/${project.id}`)).body.headRevisionId, revision.id);
  });
  test("a failed check blocks release, and a repair is proposed, applied and checked", async () => {
    box.engines.behave = (j) => j.kind === "verify.geometry" && j.design.mechanical.wallMm < j.design.mechanical.process.minWallMm
      ? { checks: ["mech.solid_valid", "mech.mesh", "mech.interference", "mech.clearance", "mech.openings", "mech.build_volume", "mech.assembly_access"].map((c) => outcome(c)).concat(outcome("mech.min_wall", "FAIL", { measurements: [{ name: "wall", value: j.design.mechanical.wallMm, unit: "mm", op: ">=", threshold: j.design.mechanical.process.minWallMm }], explanation: "too thin" })) } : undefined;
    const { project, revision } = await ann.built("a desk controller with 5 buttons");
    const thin = await propose(project.id, revision.id, [{ op: "set_mechanical", patch: { wallMm: 1.2 } }]);
    const bad = (await ann.call("POST", `/proposals/${thin.id}/accept`)).body;
    await box.settle();
    const r = await ann.rev(bad.id);
    assert.equal(r.level, "DRAFT");
    assert.ok(r.gate.blockers.some((b) => b.checkId === "mech.min_wall" && b.code === "fail"));
    assert.equal((await ann.call("POST", `/revisions/${bad.id}/approvals`, { statement: "Looks fine to me, please ship it", scope: "x" })).body.error.code, "gate_closed");
    const fix = (await ann.call("POST", `/revisions/${bad.id}/repair`)).body;
    assert.ok(fix.proposals.length);
    const next = (await ann.call("POST", `/proposals/${fix.proposals[0].id}/accept`)).body;
    await box.settle();
    assert.equal((await ann.rev(next.id)).level, "DESIGN_CHECKED");
    assert.deepEqual(next.design.requirements, revision.design.requirements);
    box.engines.behave = () => undefined;
  });
  test("a repeated request with the same idempotency key creates one project", async () => {
    const h = { "idempotency-key": "abc" }, body = { text: "a desk light with 3 leds" };
    const a = await ann.call("POST", "/projects", body, h), b = await ann.call("POST", "/projects", body, h);
    assert.equal(a.body.id, b.body.id); assert.equal(b.res.headers.get("idempotent-replay"), "true");
  });
});

describe("interruption and hostile engines", () => {
  let box: Box, ann: Client;
  before(async () => { box = await boot(); ann = await new Client(box).signup("ann"); });
  after(() => box.close());
  const begin = async (text: string) => { const p = await ann.project(text); return (await ann.call("POST", `/projects/${p.id}/candidates/${p.candidates[0]!.id}/select`)).body; };

  test("a new API process finishes what the old one started, without repeating finished work", async () => {
    const r = await begin("a desk controller with 6 buttons");
    await box.orch.tick(); await box.engines.step(); await box.orch.tick();
    const done = (await ann.rev(r.id)).nodes.filter((n) => n.status === "succeeded").length;
    assert.ok(done > 0);
    const second = box.replace();
    await box.settle(second.orch);
    const after = await ann.rev(r.id);
    assert.equal(after.level, "DESIGN_CHECKED", JSON.stringify(after.gate.blockers));
    const kinds = box.engines.jobs.map((j) => j.kind);
    assert.equal(new Set(kinds).size, kinds.length, "no step ran twice");
  });
  test("work an engine loses is submitted again, and gives up after three attempts", async () => {
    let lost = 0;
    box.engines.behave = (j) => (j.kind === "fw.build" && lost++ < 2 ? "vanish" : undefined);
    const r = await begin("a desk controller with 7 buttons");
    await box.settle();
    const v = await ann.rev(r.id);
    assert.equal(v.nodes.find((n) => n.kind === "fw.build")!.attempts, 3);
    assert.equal(v.level, "DESIGN_CHECKED");
    box.engines.behave = (j) => (j.kind === "fw.build" ? "vanish" : undefined);
    const s = await begin("a desk controller with 8 buttons");
    await box.settle();
    const w = await ann.rev(s.id);
    assert.equal(w.nodes.find((n) => n.kind === "fw.build")!.status, "failed");
    assert.equal(w.nodes.find((n) => n.kind === "verify.firmware")!.status, "blocked");
    assert.equal(w.level, "DRAFT");
    box.engines.behave = () => undefined;
    await ann.call("POST", `/revisions/${s.id}/build`);
    await box.settle();
    assert.equal((await ann.rev(s.id)).level, "DESIGN_CHECKED", "resume completes it");
  });
  test("a design failure is not retried", async () => {
    box.engines.behave = (j) => (j.kind === "eda.pcb" ? { status: "failed", error: { code: "unrouted", message: "2 connections could not be routed" }, checks: [] } : undefined);
    const r = await begin("a desk controller with 9 buttons");
    await box.settle();
    const n = (await ann.rev(r.id)).nodes.find((x) => x.kind === "eda.pcb")!;
    assert.equal(n.attempts, 1); assert.equal(n.error!.code, "unrouted");
    box.engines.behave = () => undefined;
  });
  test("cancel stops a running build and leaves the release blocked", async () => {
    box.engines.behave = (j) => (j.kind === "cad.enclosure" ? "hang" : undefined);
    const r = await begin("a desk controller with 10 buttons");
    await box.settle(box.orch, 6);
    const v = (await ann.call("POST", `/revisions/${r.id}/cancel`)).body;
    assert.equal(v.nodes.find((n: NodeView) => n.kind === "cad.enclosure").status, "cancelled");
    assert.equal(v.level, "DRAFT");
    box.engines.behave = () => undefined;
  });
  test("altered, linked and escaping outputs are refused", async () => {
    const { Spool } = await import("../src/spool.ts"), { mkdir } = await import("node:fs/promises"), { sha256 } = await import("../src/store.ts");
    const spool = new Spool(box.config.spoolRoot);
    const put = async (id: string, name: string, over: Record<string, unknown> = {}, link?: string) => {
      const base = join(box.config.spoolRoot, "eda/out", id);
      await mkdir(join(base, "files"), { recursive: true });
      const bytes = new TextEncoder().encode("hello");
      if (link) await symlink(link, join(base, "files", "a.txt")); else await writeFile(join(base, "files", "a.txt"), bytes);
      await writeFile(join(base, "result.json"), JSON.stringify({ protocol: "mw-engine/1", jobId: id, status: "succeeded", tools: [], outputs: [{ name, kind: "t", mediaType: "text/plain", sha256: sha256(bytes), size: 5, ...over }], startedAt: "", finishedAt: "" }));
    };
    await put("job-good1", "a.txt"); assert.equal((await spool.collect("eda", "job-good1")).files.size, 1);
    await put("job-hash1", "a.txt", { sha256: "0".repeat(64) }); await assert.rejects(spool.collect("eda", "job-hash1"), /hash check/);
    await put("job-size1", "a.txt", { size: 6 }); await assert.rejects(spool.collect("eda", "job-size1"), /declaration/);
    await put("job-path1", "../result.json"); await assert.rejects(spool.collect("eda", "job-path1"));
    await put("job-link1", "a.txt", {}, "/etc/hosts"); await assert.rejects(spool.collect("eda", "job-link1"), /link/);
    await put("job-link2", "a.txt"); await rm(join(box.config.spoolRoot, "eda/out/job-link2/files"), { recursive: true }); await symlink("/etc", join(box.config.spoolRoot, "eda/out/job-link2/files")); await assert.rejects(spool.collect("eda", "job-link2"));
  });
});

describe("access", () => {
  let box: Box, ann: Client, bob: Client;
  before(async () => { box = await boot(); ann = await new Client(box).signup("ann"); bob = await new Client(box).signup("bob"); });
  after(() => box.close());

  test("another workspace sees nothing and cannot tell that anything exists", async () => {
    const { project, revision } = await ann.built("a desk controller with 2 buttons");
    const q = (await ann.call("POST", `/revisions/${revision.id}/quotes`, { quantity: 1, providerId: "manual-rfq" })).body;
    const p = (await ann.call("POST", `/projects/${project.id}/proposals`, { operations: [{ op: "set_label", ref: "SW1", label: "A" }], expectedHead: revision.id })).body;
    const paths: [string, string, unknown?][] = [["GET", `/projects/${project.id}`], ["GET", `/projects/${project.id}/events`], ["DELETE", `/projects/${project.id}`], ["GET", `/revisions/${revision.id}`], ["GET", `/revisions/${revision.id}/test-plan`], ["POST", `/revisions/${revision.id}/cancel`], ["POST", `/revisions/${revision.id}/repair`],
      ["GET", `/artifacts/${revision.artifacts[0]!.id}/content`], ["GET", `/proposals/${p.id}`], ["POST", `/proposals/${p.id}/accept`], ["POST", `/quotes/${q.id}/request`], ["GET", `/projects/${project.id}/orders`], ["GET", `/revisions/${revision.id}/compare/${revision.id}`], ["POST", `/projects/${project.id}/duplicate`], ["POST", `/projects/${project.id}/messages`, { text: "hi" }]];
    for (const [m, path, body] of paths) { const r = await bob.call(m, path, body); assert.equal(r.status, 404, `${m} ${path} gave ${r.status}`); }
    assert.equal((await bob.call("GET", "/projects")).body.projects.length, 0);
    const missing = await bob.call("GET", "/projects/prj_doesnotexist"), hidden = await bob.call("GET", `/projects/${project.id}`);
    assert.deepEqual(missing.body, hidden.body);

    await ann.call("POST", `/projects/${project.id}/members`, { email: "bob@example.com", role: "viewer" });
    assert.equal((await bob.call("GET", `/projects/${project.id}`)).status, 200);
    assert.equal((await bob.call("POST", `/proposals/${p.id}/accept`)).status, 403);
    assert.equal((await bob.call("POST", `/revisions/${revision.id}/approvals`, { statement: "I am only a viewer of this", scope: "x" })).status, 403);
    await ann.call("POST", `/projects/${project.id}/members`, { email: "bob@example.com", role: "reviewer" });
    assert.equal((await bob.call("POST", `/revisions/${revision.id}/approvals`, { statement: "Reviewed the board and the enclosure", scope: "x" })).status, 201);
    assert.equal((await bob.call("POST", `/proposals/${p.id}/accept`)).status, 403, "a reviewer does not edit");
  });
  test("no identity, no data; other sites cannot act for a signed-in user", async () => {
    assert.equal((await new Client(box).call("GET", "/projects")).status, 401);
    assert.equal((await ann.call("POST", "/projects", { text: "a desk light with 3 leds" }, { origin: "https://evil.example", "sec-fetch-site": "cross-site" })).status, 403);
    const wrong = new Client(box); wrong.key = "mwk_" + "a".repeat(43);
    assert.equal((await wrong.call("GET", "/projects")).status, 401);
    assert.equal((await new Client(box).call("POST", "/auth/login", { email: "ann@example.com", password: "nope nope nope" })).status, 401);
  });
  test("malformed input is explained, not a crash", async () => {
    assert.equal((await ann.call("POST", "/projects", { text: "" })).status, 422);
    const r = await box.app.request("/api/v1/projects", { method: "POST", headers: { cookie: ann.cookie, "content-type": "application/json" }, body: "{" });
    assert.equal(r.status, 400);
  });
  test("prohibited requests stop before any design work", async () => {
    const p = await ann.project("a heater controller switching 230V mains");
    assert.equal(p.stage, "rejected"); assert.equal(p.candidates.length, 0);
  });
});
