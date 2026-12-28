import assert from "node:assert/strict";
import { readdir, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { deflateSync } from "node:zlib";
import type { NodeView, ProposalView, TestProcedure } from "@matterwright/ir";
import { unzipSync } from "fflate";
import { countPages } from "../src/pdf.ts";
import { outcome } from "./fake-engine.ts";
import { boot, Client, type Box } from "./harness.ts";

async function qualify(client: Client) {
  const user = (await client.call("GET", "/me")).body.user;
  await client.box.db.query("insert into reviewer_credentials (user_id, verified_by, evidence_ref, expires_at) values ($1, 'test operator', 'fixture', now() + interval '1 day')", [user.id]);
}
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
    assert.match(new TextDecoder().decode(files["test-plan.md"]), /## 1\. Look for assembly faults/);
    assert.match(res.res.headers.get("content-disposition")!, /-v1\.zip"$/);
  });
  test("the check report lists every recorded check with its result, and is private", async () => {
    const r = await ann.rev(revId), res = await ann.call("GET", `/revisions/${revId}/check-report`), text = await res.res.clone().text().catch(() => String(res.body));
    for (const e of r.evidence) assert.ok(text.includes(`Check \`${e.checkId}\``), e.checkId);
    assert.match(text, /digital checks only/);
    assert.ok(text.includes(`Rule profile: ${r.design.board.ruleProfile.id}`));
    const other = await new Client(box).signup("eve");
    assert.equal((await other.call("GET", `/revisions/${revId}/check-report`)).status, 404);
  });
  test("manual volume requests cannot use a single prototype approval", async () => {
    const q = (await ann.call("POST", `/revisions/${revId}/quotes`, { quantity: 5, providerId: "manual-rfq" })).body;
    assert.equal((await ann.call("POST", `/quotes/${q.id}/request`)).body.error.code, "prototype_only");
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
    await qualify(ann);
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

test("the report keeps the measured precision and excludes stale and synthetic passes", async () => {
  const box = await boot();
  try {
    const client = await new Client(box).signup("reports");
    const { revision } = await client.built();
    const check = revision.evidence.find((e) => e.checkId === "pcb.drc")!;
    const failed = {
      ...check, result: "FAIL", createdAt: "2099-01-01T00:00:00.000Z",
      measurements: [{ name: "Track width", value: 0.1999, unit: "mm", op: ">=", threshold: 0.2 }],
      explanation: "Narrow trace", assumptions: ["Test fixture"], suggestion: "Widen the trace",
    };
    for (const record of [
      { ...failed, id: "current" },
      { ...check, id: "obsolete", inputKey: "old", createdAt: "2099-01-02T00:00:00.000Z" },
      { ...check, id: "fixture", origin: "synthetic", createdAt: "2099-01-03T00:00:00.000Z" },
    ]) {
      await box.db.query("insert into evidence (id, revision_id, node, check_id, record) values ($1,$2,'verify.drc','pcb.drc',$3)", [record.id, revision.id, JSON.stringify(record)]);
    }
    const text = await (await client.call("GET", `/revisions/${revision.id}/check-report`)).res.text();
    assert.match(text, /Release level: draft/);
    assert.match(text, /- Failed: 1\n/);
    assert.match(text, /0\.1999 mm \| >= 0\.2 mm/);
    assert.match(text, /Assumptions: Test fixture/);
    assert.match(text, /Suggested change: Widen the trace/);
    assert.match(text, /revision or inputs do not match/);
    assert.match(text, /synthetic example data/);
  } finally { await box.close(); }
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
    assert.equal((await ann.call("POST", `/projects/${project.id}/members`, { email: "bob@example.com", role: "reviewer" })).body.error.code, "not_qualified");
    assert.equal((await bob.call("POST", `/revisions/${revision.id}/approvals`, { statement: "Reviewed the board and the enclosure", scope: "x" })).status, 403);
    await qualify(bob);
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

/** Problems an independent review found, each kept as a test. */
describe("limits, money and sharing", () => {
  const json = (o: unknown) => new Response(JSON.stringify(o), { headers: { "content-type": "application/json" } });
  let jobs = 0;
  const sarvam = (async (u: string | URL) => {
    const p = new URL(String(u)).pathname;
    if (p === "/v2/dictate") return json({ text: "note", output: { text: '{"value":1}' } });
    if (p.endsWith("/job/parse")) { jobs++; return json({ job_id: `j${jobs}` }); }
    if (p.endsWith("/status")) return json({ status: "completed" });
    if (p.endsWith("/results")) return json({ usage: { pages_processed: 10 }, documents: [{ pages: [{ page_num: 1, blocks: [{ text: "nothing" }] }] }] });
    return new Response("{}", { status: 400 });
  }) as typeof fetch;
  const send = async (c: Client, path: string, f: FormData) => { const r = await c.app.request(`/api/v1${path}`, { method: "POST", headers: { cookie: c.cookie }, body: f }); return { status: r.status, body: await r.json() as any }; };
  const spent = async (b: Box) => Number((await b.db.query("select coalesce(sum(cost_inr), 0) as s from ai_calls"))[0]!.s);
  const pdf = (n: number, note: string) => new File([`%PDF-1.4\n%${note}\n${"<< /Type /Page >>\n".repeat(n)}<< /Type /Pages /Count ${n} >>\n%%EOF${" ".repeat(200)}`], "a.pdf", { type: "application/pdf" });
  const doc = (f: File) => { const d = new FormData(); d.set("file", f); return d; };

  test("a caller cannot make a recording cost nothing or less", async () => {
    const box = await boot({ key: "k", fetch: sarvam });
    try {
      const a = await new Client(box).signup("ann"), f = new FormData();
      f.set("audio", new Blob([new Uint8Array(2000).fill(1)], { type: "audio/webm" })); f.set("seconds", "-1000000");
      assert.equal((await send(a, "/voice/note", f)).status, 200);
      assert.ok(await spent(box) > 0);
    } finally { await box.close(); }
  });
  test("datasheets sent together cannot spend more than the site ceiling, and unreadable ones are refused", async () => {
    const box = await boot({ key: "k", fetch: sarvam }); box.config.aiDailyInr = 12; jobs = 0;
    try {
      const a = await new Client(box).signup("bob");
      const hidden = await send(a, "/datasheets", doc(new File([`%PDF-1.7\n<</Type/ObjStm/N 100/Filter/FlateDecode>>stream\n${"x".repeat(300)}\nendstream`], "a.pdf")));
      assert.equal(hidden.body.error.code, "unreadable_pdf");
      await Promise.all(Array.from({ length: 8 }, (_, i) => send(a, "/datasheets", doc(pdf(10, `sheet ${i}`)))));
      await Promise.allSettled([...box.projects.background]);
      assert.ok(jobs >= 1 && jobs <= 2, `${jobs} paid jobs of 5 rupees under a ceiling of 12`);
      assert.ok(await spent(box) <= 12);
    } finally { await box.close(); }
  });
  test("a new API key is never written down, even when the request can be repeated", async () => {
    const box = await boot();
    try {
      const a = await new Client(box).signup("ann");
      const k = (await a.call("POST", "/keys", { name: "agent", scopes: ["read"] }, { "idempotency-key": "u-1" })).body;
      assert.match(k.key, /^mwk_/);
      assert.equal((await box.db.query("select body from idempotency")).some((r) => String(r.body).includes(k.key)), false);
    } finally { await box.close(); }
  });
  test("large bodies are refused, and strangers cannot send files at all", async () => {
    const box = await boot();
    try {
      const a = await new Client(box).signup("ann");
      assert.equal((await a.call("POST", "/projects", { text: "x".repeat(70_000) })).status, 413);
      assert.equal((await send(new Client(box), "/voice/note", doc(pdf(1, "x")))).status, 401);
    } finally { await box.close(); }
  });
  test("copies count toward the limit, and one busy workspace does not hold up another", async () => {
    const box = await boot();
    try {
      const g = new Client(box); await g.call("POST", "/auth/guest");
      const p = await g.project(), c = p.candidates.find((x) => x.recommended)!;
      await g.call("POST", `/projects/${p.id}/candidates/${c.id}/select`);
      const made = []; for (let i = 0; i < 12; i++) made.push((await g.call("POST", `/projects/${p.id}/duplicate`)).status);
      assert.equal(made.filter((s) => s === 201).length, 9, "ten projects for a guest");
      const v = await new Client(box).signup("vic"), q = await v.project("A small lamp with two LEDs");
      const r = (await v.call("POST", `/projects/${q.id}/candidates/${(q.candidates.find((x) => x.recommended) ?? q.candidates[0])!.id}/select`)).body;
      await box.orch.tick();
      assert.ok((await v.rev(r.id)).nodes.some((n) => n.status !== "waiting"), "the second workspace gets a turn in the first pass");
    } finally { await box.close(); }
  });
  test("a cancel that lands while a step is being prepared leaves nothing running", async () => {
    const box = await boot();
    try {
      const a = await new Client(box).signup("cara"), p = await a.project(), c = p.candidates.find((x) => x.recommended)!;
      const r = (await a.call("POST", `/projects/${p.id}/candidates/${c.id}/select`)).body;
      await box.orch.tick(); await box.engines.step();
      const get = box.store.get.bind(box.store); let fired = false;
      box.store.get = async (s: string) => { if (!fired) { fired = true; await a.call("POST", `/revisions/${r.id}/cancel`); } return get(s); };
      await box.orch.tick();
      assert.ok(fired);
      assert.deepEqual((await a.rev(r.id)).nodes.filter((n) => ["queued", "running"].includes(n.status)).map((n) => n.kind), []);
    } finally { await box.close(); }
  });
  test("results nobody will collect are removed from the spool", async () => {
    const box = await boot();
    try {
      const a = await new Client(box).signup("gil"), p = await a.project(), c = p.candidates.find((x) => x.recommended)!;
      await a.call("POST", `/projects/${p.id}/candidates/${c.id}/select`);
      await box.orch.tick(); await box.engines.step();
      await a.call("DELETE", `/projects/${p.id}`);
      const left = async () => (await Promise.all(["eda", "cad", "firmware"].map((e) => readdir(join(box.config.spoolRoot, e, "out"))))).flat();
      const old = new Date(Date.now() - 2 * 3_600_000);
      for (const e of ["eda", "cad", "firmware"]) for (const n of await readdir(join(box.config.spoolRoot, e, "out"))) await utimes(join(box.config.spoolRoot, e, "out", n), old, old);
      assert.ok((await left()).length > 0);
      await box.orch.sweep();
      assert.deepEqual(await left(), []);
    } finally { await box.close(); }
  });
  test("people can be removed or leave, and nobody else can remove them", async () => {
    const box = await boot();
    try {
      const a = await new Client(box).signup("dan"), p = await a.project();
      const eve = await new Client(box).signup("eve"), fay = await new Client(box).signup("fay");
      await a.call("POST", `/projects/${p.id}/members`, { email: "eve@example.com", role: "viewer" });
      const list = (await a.call("POST", `/projects/${p.id}/members`, { email: "fay@example.com", role: "engineer" })).body.members as { id: string; email: string }[];
      const id = (n: string) => list.find((m) => m.email === `${n}@example.com`)!.id;
      assert.equal((await eve.call("DELETE", `/projects/${p.id}/members/${id("fay")}`)).status, 403);
      assert.equal((await eve.call("DELETE", `/projects/${p.id}/members/${id("eve")}`)).status, 204);
      assert.equal((await eve.call("GET", `/projects/${p.id}`)).status, 404);
      assert.equal((await fay.call("GET", `/projects/${p.id}`)).status, 200);
      assert.equal((await a.call("DELETE", `/projects/${p.id}/members/${id("fay")}`)).status, 204);
      assert.equal((await fay.call("GET", `/projects/${p.id}`)).status, 404);
    } finally { await box.close(); }
  });
  test("a visitor can make a key but neither can approve a prototype", async () => {
    const box = await boot();
    try {
      const g = new Client(box); await g.call("POST", "/auth/guest");
      const { revision } = await g.built(), say = { statement: "Reviewed schematic, board and enclosure files", scope: "one prototype" };
      const k = await g.call("POST", "/keys", { name: "agent", scopes: ["read", "design"] });
      assert.equal(k.status, 201);
      const bot = new Client(box); bot.key = k.body.key;
      assert.equal((await bot.call("POST", `/revisions/${revision.id}/approvals`, say)).status, 403);
      assert.equal((await g.call("POST", `/revisions/${revision.id}/approvals`, say)).status, 403);
    } finally { await box.close(); }
  });
  test("a guest project needs a fresh, credentialed package review and a named operator", async () => {
    const box = await boot();
    try {
      const owner = new Client(box);
      const guest = (await owner.call("POST", "/auth/guest")).body.user;
      const { project, revision } = await owner.built();
      await box.db.query(`insert into approvals (id, revision_id, revision_hash, level, reviewer_id, reviewer_name, statement, scope, by_human)
        values ('legacy', $1, $2, 'PROTOTYPE_APPROVED', $3, 'Guest', 'legacy fixture', 'one', true)`, [revision.id, revision.hash, guest.id]);
      assert.equal((await box.projects.gate(revision.id)).level, "DESIGN_CHECKED");
      const expert = await new Client(box).signup("expert");
      await qualify(expert);
      const review = () => expert.call("POST", `/revisions/${revision.id}/approvals`, { statement: "Test review of this engineering package", scope: "one prototype" });
      assert.equal((await review()).status, 404);
      assert.equal((await owner.call("POST", `/projects/${project.id}/members`, { email: "expert@example.com", role: "reviewer" })).status, 200);
      assert.equal((await review()).body.level, "PROTOTYPE_APPROVED");
      const proto = (await owner.call("POST", `/projects/${project.id}/prototypes`, { serial: "LAB-TEST", revisionId: revision.id })).body;
      assert.equal((await owner.call("POST", `/prototypes/${proto.id}/results`, { procedureId: "visual", observation: "fixture", conditions: "fixture", pass: true })).status, 403);
      await box.db.query("update reviewer_credentials set verified_at = now() - interval '2 days', expires_at = now() - interval '1 day'");
      assert.equal((await box.projects.gate(revision.id)).level, "DESIGN_CHECKED");
      assert.equal((await review()).status, 403);
      assert.equal((await box.db.query("select id from approvals")).length, 2);
    } finally { await box.close(); }
  });
  test("a guest who signs up keeps the work, and the old guest session ends", async () => {
    const box = await boot();
    try {
      const g = new Client(box); await g.call("POST", "/auth/guest");
      const p = await g.project(), old = g.cookie;
      await new Client(box).signup("taken");
      assert.equal((await g.call("POST", "/auth/signup", { email: "taken@example.com", password: "correct horse battery", name: "Jo" })).body.error.code, "email_taken");
      await g.signup("jo");
      const me = (await g.call("GET", "/me")).body;
      assert.equal(me.user.guest, false); assert.equal(me.user.email, "jo@example.com");
      assert.equal((await g.call("GET", `/projects/${p.id}`)).status, 200);
      const before = new Client(box); before.cookie = old;
      assert.equal((await before.call("GET", `/projects/${p.id}`)).status, 401);
      const second = await g.signup("kim");
      assert.notEqual((await second.call("GET", "/me")).body.user.id, me.user.id, "an account is never overwritten by a second sign-up");
    } finally { await box.close(); }
  });
  test("a complete test plan must come from one serial and the approved firmware", async () => {
    const box = await boot();
    try {
      const a = await new Client(box).signup("lab"), { project, revision } = await a.built();
      await qualify(a);
      const review = { statement: "Reviewed the build in the test harness", scope: "test fixture" };
      const approve = () => a.call("POST", `/revisions/${revision.id}/approvals`, review);
      assert.equal((await approve()).status, 201);
      const units: string[] = [];
      for (const serial of ["MW-A", "MW-B"]) units.push((await a.call("POST", `/projects/${project.id}/prototypes`, { serial, revisionId: revision.id })).body.id);
      const plan: TestProcedure[] = (await a.call("GET", `/revisions/${revision.id}/test-plan`)).body.procedures;
      // Fixture readings live only in the disposable integration database.
      const measure = async (unit: string, proc: TestProcedure) => {
        const result = await a.call("POST", `/prototypes/${unit}/results`, {
          procedureId: proc.id, value: proc.measurement?.min ?? 0, pass: true, conditions: "fixture only", observation: "fixture only",
          instrument: proc.instrument, calibrationDue: "2099-01-01",
        });
        assert.equal(result.status, 201);
        assert.equal(result.body.results.at(-1).pass, true);
      };
      for (const [i, proc] of plan.entries()) await measure(units[i % 2]!, proc);
      const gate = () => box.projects.gate(revision.id);
      assert.match((await gate()).blockers[0]!.message, /single prototype/);
      await assert.rejects(box.db.query("update test_results set prototype_id = $1 where prototype_id = $2", units), /append-only/);
      await assert.rejects(box.db.query("update prototypes set firmware_sha256 = 'wrong' where id = $1", [units[0]]), /append-only/);
      for (const [i, proc] of plan.entries()) if (i % 2) await measure(units[0]!, proc);
      assert.equal((await gate()).level, "PHYSICALLY_TESTED");
      const report = await (await a.call("GET", `/revisions/${revision.id}/check-report`)).res.text();
      assert.match(report, /Release level: physically tested/);
      assert.doesNotMatch(report, /No physical device was tested/);
      await box.db.query("update artifacts set sha256 = repeat('b',64) where revision_id = $1 and node = 'fw.build' and name = 'firmware.uf2'", [revision.id]);
      assert.equal((await gate()).level, "PROTOTYPE_APPROVED");
      const stale = (await a.call("GET", `/projects/${project.id}/prototypes`)).body.prototypes.find((p: {id: string}) => p.id === units[0]);
      assert.equal(stale.status, "registered");
      assert.ok(stale.results.every((r: {countsTowardRelease: boolean}) => !r.countsTowardRelease));
      const q = (await a.call("POST", `/revisions/${revision.id}/quotes`, { providerId: "sample-fab", quantity: 1 })).body;
      assert.equal((await a.call("POST", `/quotes/${q.id}/request`)).body.status, "quoted");
      await box.db.query("update artifacts set sha256 = repeat('a',64) where revision_id = $1 and node = 'package'", [revision.id]);
      assert.equal((await gate()).level, "DESIGN_CHECKED");
      assert.equal((await approve()).status, 201);
      assert.equal((await a.call("POST", `/quotes/${q.id}/approve`)).body.error.code, "package_changed");
      await box.db.query("delete from reviewer_credentials");
      assert.equal((await gate()).level, "DESIGN_CHECKED");
    } finally { await box.close(); }
  });
  test("manual quotes expire even after approval", async () => {
    const box = await boot();
    try {
      const a = await new Client(box).signup("buyer");
      const { revision } = await a.built();
      await qualify(a);
      await a.call("POST", `/revisions/${revision.id}/approvals`, { statement: "Reviewed the package in the test harness", scope: "one" });
      const q = (await a.call("POST", `/revisions/${revision.id}/quotes`, { quantity: 1, providerId: "manual-rfq" })).body;
      const path = `/quotes/${q.id}`;
      assert.equal((await a.call("POST", path + "/request")).body.status, "requested");
      const quote = { reference: "fixture", validUntil: "2099-01-01", leadTimeDays: 3, lines: [{ label: "Fixture", category: "other", amountUsd: 1 }] };
      assert.equal((await a.call("POST", path + "/record", quote)).body.status, "quoted");
      assert.equal((await a.call("POST", path + "/approve")).body.status, "approved");
      await box.db.query(`update quotes set body = body || '{"validUntil":"2000-01-01"}'::jsonb where id = $1`, [q.id]);
      assert.equal((await a.call("POST", path + "/order", { confirm: "ORDER" })).body.error.code, "expired");
      assert.equal((await box.db.query("select * from orders")).length, 0);
    } finally { await box.close(); }
  });
  test("a measurement without a calibration date is kept but does not count", async () => {
    const box = await boot();
    try {
      const a = await new Client(box).signup("hal"), { project, revision } = await a.built();
      await qualify(a);
      await a.call("POST", `/revisions/${revision.id}/approvals`, { statement: "Reviewed schematic, board and enclosure files", scope: "one" });
      const p = (await a.call("POST", `/projects/${project.id}/prototypes`, { serial: "MW-001", revisionId: revision.id })).body;
      const base = { procedureId: "rail-voltage", observation: "Read on the bench", instrument: "Multimeter", conditions: "22 °C", value: 3.3 };
      assert.equal((await a.call("POST", `/prototypes/${p.id}/results`, base)).body.results.at(-1).countsTowardRelease, false);
      assert.equal((await a.call("POST", `/prototypes/${p.id}/results`, { ...base, calibrationDue: "2099-01-01" })).body.results.at(-1).countsTowardRelease, true);
    } finally { await box.close(); }
  });
  test("a photo stays with its reading, private and unchanged", async () => {
    const box = await boot();
    try {
      const a = await new Client(box).signup("ivy"), { project, revision } = await a.built();
      await qualify(a);
      await a.call("POST", `/revisions/${revision.id}/approvals`, { statement: "Reviewed schematic, board and enclosure files", scope: "one" });
      const p = (await a.call("POST", `/projects/${project.id}/prototypes`, { serial: "MW-001", revisionId: revision.id })).body;
      const reading = { procedureId: "rail-voltage", observation: "Read on the bench", instrument: "Multimeter", calibrationDue: "2099-01-01", conditions: "22 °C", value: 3.3 };
      // Phones may append bytes after the end of the image.
      const photo = Buffer.concat([Buffer.from("ffd8ffe000104a46494600", "hex"), Buffer.alloc(40), Buffer.from("ffd9", "hex"), Buffer.from("trailer")]);
      const upload = async (c: Client, bytes: Buffer, type = "image/jpeg", say: object = reading) => {
        const form = new FormData();
        form.set("reading", JSON.stringify(say)); form.set("file", new File([new Uint8Array(bytes)], "bench.jpg", { type }));
        const r = await c.app.request(`/api/v1/prototypes/${p.id}/results`, { method: "POST", headers: { cookie: c.cookie }, body: form });
        return { status: r.status, body: await r.json() as any };
      };
      const saved = await upload(a, photo);
      assert.equal(saved.status, 201, JSON.stringify(saved.body));
      const result = saved.body.results.at(-1), path = `/prototypes/${p.id}/results/${result.id}/capture`;
      assert.equal(result.countsTowardRelease, true);
      assert.deepEqual([result.capture.size, result.capture.mediaType], [photo.length, "image/jpeg"]);
      const got = await a.call("GET", path);
      assert.deepEqual(Buffer.from(await got.res.arrayBuffer()), photo);
      assert.equal(got.res.headers.get("content-type"), "image/jpeg");
      assert.equal(got.res.headers.get("x-content-type-options"), "nosniff");
      const stranger = await new Client(box).signup("jon");
      assert.equal((await stranger.call("GET", path)).status, 404);
      assert.equal((await upload(stranger, photo)).status, 404);
      assert.equal((await new Client(box).call("GET", path)).status, 401);
      // Nothing is stored when the file or the reading is refused.
      assert.equal((await upload(a, Buffer.from("<svg onload=alert(1)>".repeat(5)))).body.error.code, "invalid_capture");
      assert.equal((await upload(a, photo, "image/png")).body.error.code, "invalid_capture");
      assert.equal((await upload(a, Buffer.concat([photo, Buffer.alloc(8 * 1024 * 1024)]))).status, 413);
      assert.equal((await upload(a, photo, "image/jpeg", { ...reading, origin: "physical" })).status, 422);
      const plain = (await a.call("POST", `/prototypes/${p.id}/results`, reading)).body.results;
      assert.equal(plain.length, 2);
      assert.equal((await a.call("GET", `/prototypes/${p.id}/results/${plain[1].id}/capture`)).status, 404);
      await assert.rejects(box.db.query("update test_results set body = '{}'"), /append-only/);
      assert.equal((await a.call("DELETE", `/projects/${project.id}`)).status < 300, true, "a project with readings can still be deleted");
      assert.equal((await a.call("GET", path)).status, 404);
    } finally { await box.close(); }
  });
  test("without AI, English is read whatever language is selected, and other scripts get a clear answer", async () => {
    const box = await boot();
    try {
      const a = await new Client(box).signup("ivy");
      const ask = async (text: string) => { const p = (await a.call("POST", "/projects", { text, language: "hi-IN" })).body; await Promise.allSettled([...box.projects.background]); return (await a.call("GET", `/projects/${p.id}`)).body; };
      assert.equal((await ask("A macro pad with six keys")).stage, "choosing");
      const no = await ask("मुझे चार बटन चाहिए");
      assert.equal(no.stage, "error"); assert.match(no.stageDetail, /only be read in English/);
    } finally { await box.close(); }
  });
});

describe("counting pages", () => {
  const bytes = (s: string) => new TextEncoder().encode(s);
  test("plain, escaped and compressed page objects are counted, and what cannot be read is zero", () => {
    assert.equal(countPages(bytes("%PDF-1.4 << /Type /Page >> << /Type/Page/Parent 1 0 R >> << /Type /Pages >>")), 2);
    assert.equal(countPages(bytes("%PDF-1.4 << /Type /P#61ge >>")), 1);
    const packed = deflateSync(Buffer.from("<</Type/Page>><</Type/Page>><</Type/Page>>"));
    assert.equal(countPages(Buffer.concat([Buffer.from("%PDF-1.7\n5 0 obj <</Type/ObjStm/Filter/FlateDecode>>stream\n"), packed, Buffer.from("\nendstream endobj")])), 3);
    assert.equal(countPages(bytes("%PDF-1.7\n5 0 obj <</Type/ObjStm/Filter/LZWDecode>>stream\nabc\nendstream")), 0);
  });
});
