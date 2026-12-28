import { boardOptions, missingFeatures, AiError, checkEnvelope, compile, extract, interpretEdit, isVoiceLanguage, SarvamGateway, type CompiledSpec, type EnvelopeResult, type Extraction } from "@matterwright/ai";
import { diffDesigns, estimateMetrics, excludedOptions, generateCandidates, improve, inputsFor, Infeasible, preview, proposeRepairs, summarize, synthesize, type Choices, type DeviceSpec } from "@matterwright/engine";
import { rupees, Design, GRAPH, hashOf, type CandidateView, type CheckOutcome, type EvidenceRecord, type GateView, type MessageView, type NodeKind, type Operation, type Part, type ProjectCard, type ProjectView, type ProposalView, type ReleaseLevel, type RevisionSummary, type RevisionView, type Role } from "@matterwright/ir";
import { evaluateGate, testPlan, type GateInput } from "@matterwright/verify";
import type { Actor } from "./auth.ts";
import { newId } from "./config.ts";
import type { Db, Row } from "./db.ts";
import { ApiFailure, conflict, forbidden, notFound } from "./errors.ts";
import { log, nodeView, type Orchestrator } from "./orchestrator.ts";
import { checkReport, fileSlug } from "./report.ts";

const RANK: Record<Role, number> = { viewer: 0, reviewer: 1, engineer: 2, owner: 3 };

export class Projects {
  readonly db: Db;
  readonly orch: Orchestrator;
  readonly ai: SarvamGateway;
  readonly catalog: Map<string, Part>;
  /** Work started by a request that outlives it. Tracked so shutdown and tests can wait for it. */
  readonly background = new Set<Promise<unknown>>();

  constructor(db: Db, orch: Orchestrator, ai: SarvamGateway, catalog: Map<string, Part>) { this.db = db; this.orch = orch; this.ai = ai; this.catalog = catalog; }

  async qualified(actor: Actor): Promise<boolean> {
    if (actor.guest || actor.via !== "session") return false;
    return (await this.db.query("select 1 from reviewer_credentials where user_id = $1 and verified_at <= now() and expires_at > now()", [actor.userId])).length > 0;
  }

  // ---- access -------------------------------------------------------------
  async access(actor: Actor, projectId: string, need: "view" | "edit" | "review" = "view"): Promise<{ row: Row; role: Role }> {
    const row = (await this.db.query("select p.*, m.role as member_role from projects p left join project_members m on m.project_id = p.id and m.user_id = $2 where p.id = $1", [projectId, actor.userId]))[0];
    const role: Role | null = !row ? null : row.org_id === actor.orgId ? actor.role : ((row.member_role as Role | null) ?? null);
    if (!row || !role) throw notFound("project");
    if (need === "edit" && RANK[role] < RANK.engineer) throw forbidden("You can look at this project but not change it");
    if (need === "review" && role !== "reviewer" && role !== "owner") throw forbidden("Only a reviewer or the owner can approve a release");
    return { row, role };
  }
  async revisionAccess(actor: Actor, revisionId: string, need: "view" | "edit" | "review" = "view"): Promise<{ rev: Row; role: Role; project: Row }> {
    const rev = (await this.db.query("select * from revisions where id = $1", [revisionId]))[0];
    if (!rev) throw notFound("revision");
    const { row, role } = await this.access(actor, rev.project_id, need).catch((e) => { throw e instanceof ApiFailure && e.status === 404 ? notFound("revision") : e; });
    return { rev, role, project: row };
  }
  async audit(actor: Actor, action: string, subject: string, detail: object = {}, db: Db = this.db): Promise<void> {
    await db.query("insert into audit_log (org_id, actor, action, subject, detail) values ($1,$2,$3,$4,$5)", [actor.orgId, actor.via === "key" ? `key:${actor.keyId}` : actor.userId, action, subject, JSON.stringify(detail)]);
  }
  run(p: Promise<unknown>): void { const t = p.catch((e) => log("background_failed", { message: (e as Error).message }, "error")).finally(() => this.background.delete(t)); this.background.add(t); }
  private changed(id: string) { this.orch.emit(id, { type: "project", projectId: id }); }

  // ---- views --------------------------------------------------------------
  async list(actor: Actor): Promise<ProjectCard[]> {
    const rows = await this.db.query("select p.id, p.name, p.stage, p.updated_at, p.intent, p.spec, r.number, r.id as rid from projects p left join revisions r on r.id = p.head_revision_id where p.org_id = $1 or p.id in (select project_id from project_members where user_id = $2) order by (p.org_id = $1) desc, p.updated_at desc limit 100", [actor.orgId, actor.userId]);
    return Promise.all(rows.map(async (r) => ({ id: r.id, name: r.name, stage: r.stage, updatedAt: r.updated_at, summary: r.spec?.summary ?? r.intent.english ?? r.intent.text, revisionNumber: r.number ?? null, level: r.rid ? (await this.gate(r.rid)).level : null })));
  }
  async view(actor: Actor, id: string): Promise<ProjectView> {
    const { row, role } = await this.access(actor, id);
    const revs = await this.db.query("select id from revisions where project_id = $1 order by number", [id]);
    const messages = await this.db.query("select * from messages where project_id = $1 order by created_at, id limit 500", [id]);
    return {
      id, name: row.name, stage: row.stage, stageDetail: row.stage_detail, createdAt: row.created_at, updatedAt: row.updated_at, role, intent: row.intent,
      spec: row.spec, questions: row.questions, candidates: (row.candidates as { view: CandidateView }[]).map((c) => c.view), selectedCandidateId: row.selected_candidate_id, headRevisionId: row.head_revision_id,
      revisions: await Promise.all(revs.map((r) => this.summary(r.id))), messages: messages.map(messageView),
    };
  }
  async summary(revisionId: string): Promise<RevisionSummary> {
    const r = (await this.db.query("select id, number, hash, parent_id, reason, author, created_at, build_state from revisions where id = $1", [revisionId]))[0]!;
    const gate = await this.gate(revisionId);
    const failed = gate.blockers.some((b) => ["fail", "incomplete"].includes(b.code));
    const status = r.build_state === "active" ? "building" : gate.level !== "DRAFT" ? "passed" : failed ? "failed" : "incomplete";
    return { id: r.id, number: r.number, hash: r.hash, parentId: r.parent_id, reason: r.reason, author: r.author, createdAt: r.created_at, level: gate.level, status };
  }
  async revision(actor: Actor, id: string): Promise<RevisionView> {
    const { rev } = await this.revisionAccess(actor, id);
    const [nodes, arts, evidence, gate, summary] = await Promise.all([
      this.db.query("select * from nodes where revision_id = $1", [id]), this.db.query("select * from artifacts where revision_id = $1 order by node, name", [id]), this.evidence(id), this.gate(id), this.summary(id),
    ]);
    const order = GRAPH.map((g) => g.kind);
    return {
      ...summary, projectId: rev.project_id, design: rev.design, gate, evidence,
      nodes: nodes.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind)).map(nodeView),
      artifacts: arts.map((a) => ({ id: a.id, name: a.name, kind: a.kind, mediaType: a.media_type, sha256: a.sha256, size: a.size, node: a.node, url: `/api/v1/artifacts/${a.id}/content` })),
    };
  }
  /** Every check of one version with its tool, measurements and limits, as a document to keep beside the files. */
  async checkReport(actor: Actor, revisionId: string): Promise<{ name: string; text: string }> {
    const { rev, project } = await this.revisionAccess(actor, revisionId);
    const input = await this.gateInput(revisionId, rev);
    return { name: `${fileSlug(project.name)}-v${rev.number}-checks.md`, text: checkReport(input, rev.number, evaluateGate(input)) };
  }
  private async evidence(revisionId: string): Promise<EvidenceRecord[]> { return (await this.db.query("select record from evidence where revision_id = $1 order by created_at, id", [revisionId])).map((r) => r.record); }

  /** The release decision. Recomputed from stored evidence every time; never stored, never passed in. */
  async gate(revisionId: string): Promise<GateView> {
    const rev = (await this.db.query("select * from revisions where id = $1", [revisionId]))[0]!;
    return evaluateGate(await this.gateInput(revisionId, rev));
  }

  /** Use the same evidence for the release decision and the downloadable report. */
  private async gateInput(revisionId: string, rev: Row): Promise<GateInput> {
    const [nodes, evidence, approvals, results] = await Promise.all([
      this.db.query("select kind, status, input_key, error from nodes where revision_id = $1", [revisionId]), this.evidence(revisionId),
      this.db.query(`select a.* from approvals a
        join reviewer_credentials c on c.user_id = a.reviewer_id and c.verified_at <= a.created_at and c.expires_at > now()
        join users u on u.id = a.reviewer_id and not u.guest
        join artifacts f on f.revision_id = a.revision_id and f.node = 'package' and f.name = 'engineering-package.zip' and f.sha256 = a.package_sha256
        where a.revision_id = $1`, [revisionId]),
      this.db.query("select t.prototype_id, t.procedure_id, t.origin, t.pass, t.exclusion_reason, p.revision_hash from test_results t join prototypes p on p.id = t.prototype_id join artifacts f on f.revision_id = p.revision_id and f.node = 'fw.build' and f.name = 'firmware.uf2' and f.sha256 = p.firmware_sha256 where p.revision_id = $1 and (t.origin = 'synthetic' or t.operator_id is not null) order by t.created_at, t.id", [revisionId]),
    ]);
    return {
      design: rev.design, revisionHash: rev.hash, evidence,
      currentKeys: Object.fromEntries(nodes.filter((n) => n.status === "succeeded").map((n) => [n.kind, n.input_key])) as Partial<Record<NodeKind, string>>,
      incomplete: GRAPH.flatMap(({ kind, title }) => {
        const n = nodes.find(row => row.kind === kind);
        if (n?.status === "succeeded" && n.input_key) return [];
        return [{ kind, title, reason: n?.error?.message ?? ({ waiting: "not started", queued: "waiting for its engine", running: "still running", cancelled: "cancelled" }[n?.status as string] ?? "missing job or input hash") }];
      }),
      approvals: approvals.map((a) => ({ level: a.level as ReleaseLevel, revisionHash: a.revision_hash, reviewer: a.reviewer_name, byHuman: a.by_human })),
      physical: { requiredProcedures: testPlan(rev.design).map((p) => ({ id: p.id, title: p.title })), results: results.map((r) => ({ prototypeId: r.prototype_id, procedureId: r.procedure_id, origin: r.origin, pass: r.pass, revisionHash: r.revision_hash, exclusionReason: r.exclusion_reason })) },
    };
  }

  // ---- specification ------------------------------------------------------
  private async room(actor: Actor): Promise<void> {
    // Refused and unanswered requests are cheap, so they do not use up a place meant for a design.
    const { built, all } = (await this.db.query("select count(*) filter (where head_revision_id is not null)::int as built, count(*)::int as all from projects where org_id = $1", [actor.orgId]))[0]!;
    const most = actor.guest ? 10 : 200;
    if (built >= most || all >= most * 5) throw new ApiFailure(429, "quota", `You have ${built >= most ? built : all} projects, which is as many as fit here. Delete one under Projects to make room.`);
  }
  async create(actor: Actor, input: { text: string; language?: string; channel: "text" | "voice" | "api"; english?: string }): Promise<ProjectView> {
    await this.room(actor);
    const id = newId("prj");
    const intent = { text: input.text, language: input.language ?? "en-IN", english: input.english ?? "", channel: input.channel };
    await this.db.query("insert into projects (id, org_id, name, stage, intent, created_by) values ($1,$2,$3,'compiling',$4,$5)", [id, actor.orgId, "New device", JSON.stringify(intent), actor.userId]);
    await this.db.query("insert into messages (id, project_id, role, text, language) values ($1,$2,'user',$3,$4)", [newId("msg"), id, input.text, intent.language]);
    await this.audit(actor, "project.create", id, { channel: input.channel });
    this.run(this.compile(id));
    return this.view(actor, id);
  }

  /** Language work, then the deterministic compiler. A provider failure is shown as a failure. */
  async compile(id: string): Promise<void> {
    const row = (await this.db.query("select * from projects where id = $1", [id]))[0]!;
    const scope = { orgId: row.org_id as string, projectId: id };
    try {
      const intent = row.intent as ProjectView["intent"];
      if (!intent.english) {
        const latin = !/[^\u0000-ɏ‐-₿]/.test(intent.text);
        // Without a translator, text in Latin letters is read as English whatever language is selected.
        if (latin && (intent.language === "en-IN" || !this.ai.live)) intent.english = intent.text;
        else if (!this.ai.live) throw new AiError("offline", "AI is offline, so requests can only be read in English. Write it in English, or add a Sarvam API key to use other languages.");
        else { const t = await this.ai.translate(intent.text, intent.language, "en-IN", scope); intent.english = t.text; if (t.source && t.source !== "auto") intent.language = t.source; }
        await this.db.query("update projects set intent = $2 where id = $1", [id, JSON.stringify(intent)]);
      }
      const [envelope, x] = await Promise.all([checkEnvelope(intent.english, this.ai, scope), extract(intent.english, this.ai, scope)]);
      await this.db.query("update projects set extraction = $2, envelope = $3 where id = $1", [id, JSON.stringify(x.extraction), JSON.stringify(envelope)]);
      await this.apply(id, intent.english, x.extraction, envelope, {});
    } catch (e) {
      const known = e instanceof AiError || e instanceof ApiFailure;
      if (!known) log("compile_failed", { project: id, message: (e as Error).stack }, "error");
      await this.db.query("update projects set stage = 'error', stage_detail = $2, updated_at = now() where id = $1", [id, known ? (e as Error).message : "Something went wrong while reading the request. Try again."]);
      this.changed(id);
    }
  }

  /** The same sentences in the language of the request, or null when it was English or cannot be translated now. The English is always shown too. */
  private async inTheirWords(id: string, english: string[]): Promise<string[] | null> {
    const row = (await this.db.query("select org_id, intent from projects where id = $1", [id]))[0]!, lang = (row.intent as ProjectView["intent"]).language;
    if (lang === "en-IN" || !this.ai.live) return null;
    try { return await Promise.all(english.map(async (t) => (await this.ai.translate(t, "en-IN", lang, { orgId: row.org_id as string, projectId: id })).text)); }
    catch { return null; }
  }

  private async apply(id: string, english: string, x: Extraction, env: EnvelopeResult, answers: Record<string, string>): Promise<void> {
    const c: CompiledSpec = compile(english, x, env, answers, boardOptions(this.catalog.values()), missingFeatures(this.catalog.values()));
    const save = (stage: string, detail: string | null, candidates: unknown[] = []) => this.db.query("update projects set stage=$2, stage_detail=$3, spec=$4, questions=$5, device=$6, candidates=$7, name=$8, updated_at=now() where id=$1", [id, stage, detail, JSON.stringify(c.view), JSON.stringify(c.questions), c.device ? JSON.stringify(c.device) : null, JSON.stringify(candidates), c.view.title]);
    if (c.view.envelope.verdict === "unsupported") {
      const detail = [...c.view.envelope.reasons, env.alternative ? `Something that can be made instead: ${env.alternative}` : ""].filter(Boolean).join(" ");
      const local = await this.inTheirWords(id, [detail]);
      if (local) c.view.localDetail = local[0]!;
      await save("rejected", detail);
    } else if (!c.device) {
      const local = await this.inTheirWords(id, c.questions.flatMap((q) => [q.question, q.why]));
      if (local) c.questions.forEach((q, i) => { q.local = { question: local[2 * i]!, why: local[2 * i + 1]! }; });
      await save("clarifying", null);
    }
    else {
      const project = (await this.db.query("select intent from projects where id = $1", [id]))[0]!;
      const spec = c.device satisfies DeviceSpec;
      const found = generateCandidates(spec, project.intent, this.catalog);
      c.view.excluded = excludedOptions(spec, this.catalog).map((o) => `${o.name}: ${o.reason}`);
      await save("choosing", found.some((k) => k.view.feasible) ? null : "Nothing in the verified catalog meets every limit. The options below show how close each one gets.", found.map((k) => ({ view: k.view, choices: k.choices, possible: !!k.design })));
    }
    this.changed(id);
  }
  async answer(actor: Actor, id: string, given: { questionId: string; value: string }[]): Promise<ProjectView> {
    const { row } = await this.access(actor, id, "edit");
    if (row.stage !== "clarifying") throw conflict("wrong_stage", "This project has no open questions");
    const answers = Object.fromEntries((row.questions as { id: string; answer?: string }[]).filter((q) => q.answer !== undefined).map((q) => [q.id, q.answer!]));
    for (const g of given) {
      const q = (row.questions as { id: string; options: { value: string }[]; allowOther: boolean }[]).find((x) => x.id === g.questionId);
      if (!q) throw new ApiFailure(422, "unknown_question", "That question is not part of this project");
      if (!q.allowOther && !q.options.some((o) => o.value === g.value)) throw new ApiFailure(422, "bad_answer", "Choose one of the listed answers");
      answers[g.questionId] = g.value;
    }
    await this.apply(id, row.intent.english, row.extraction, row.envelope, answers);
    return this.view(actor, id);
  }
  async retry(actor: Actor, id: string): Promise<ProjectView> {
    const { row } = await this.access(actor, id, "edit");
    if (row.stage !== "error") throw conflict("wrong_stage", "Only a failed request can be tried again");
    await this.db.query("update projects set stage = 'compiling', stage_detail = null where id = $1", [id]);
    this.run(this.compile(id));
    return this.view(actor, id);
  }

  // ---- revisions ----------------------------------------------------------
  private async addRevision(db: Db, projectId: string, design: Design, parentId: string | null, reason: string, author: string): Promise<string> {
    const clean = Design.parse(JSON.parse(JSON.stringify(design)));
    const id = newId("rev");
    const number = (await db.query("select coalesce(max(number), 0) + 1 as n from revisions where project_id = $1", [projectId]))[0]!.n;
    if (number > 200) throw new ApiFailure(429, "quota", "This project has reached its revision limit");
    await db.query("insert into revisions (id, project_id, number, hash, parent_id, design, reason, author) values ($1,$2,$3,$4,$5,$6,$7,$8)", [id, projectId, number, hashOf(clean), parentId, JSON.stringify(clean), reason, author]);
    await this.orch.createNodes(db, id);
    await db.query("update projects set head_revision_id = $2, stage = 'designing', name = $3, updated_at = now() where id = $1", [projectId, id, clean.product.name]);
    // Work on a superseded revision is stopped; its finished evidence stays.
    if (parentId) await db.query("update nodes set status = 'cancelled', finished_at = now() where revision_id = $1 and status = 'waiting'", [parentId]);
    return id;
  }
  async select(actor: Actor, id: string, candidateId: string): Promise<RevisionView> {
    const { row } = await this.access(actor, id, "edit");
    const c = (row.candidates as { view: CandidateView; choices: Choices; possible: boolean }[]).find((k) => k.view.id === candidateId);
    if (!c) throw notFound("option");
    if (!c.possible) throw new ApiFailure(422, "infeasible", c.view.problems.join(" "));
    let design: Design;
    try { design = synthesize(inputsFor(row.device, row.intent, c.choices, candidateId), this.catalog); }
    catch (e) { if (e instanceof Infeasible) throw new ApiFailure(422, "infeasible", e.message); throw e; }
    const rid = await this.db.tx(async (t) => {
      const locked = (await t.query("select head_revision_id, stage from projects where id = $1 for update", [id]))[0]!;
      if (locked.stage !== "choosing") throw conflict("wrong_stage", "A design has already been chosen for this project");
      await t.query("update projects set selected_candidate_id = $2 where id = $1", [id, candidateId]);
      return this.addRevision(t, id, design, null, `Started from "${c.view.name}"`, actor.name);
    });
    await this.audit(actor, "revision.create", rid, { candidateId });
    this.changed(id);
    return this.revision(actor, rid);
  }

  // ---- proposals ----------------------------------------------------------
  async propose(actor: Actor, projectId: string, operations: Operation[], expectedHead: string, source: ProposalView["source"], text?: { summary?: string; rationale?: string }): Promise<ProposalView> {
    const { row } = await this.access(actor, projectId, "edit");
    if (!row.head_revision_id) throw conflict("wrong_stage", "Choose a design first");
    if (row.head_revision_id !== expectedHead) throw conflict("stale_head", "The design changed since you opened it. Look at the latest version and try again.", { head: row.head_revision_id });
    if (actor.via === "key" && operations.some((o) => o.op === "set_requirement_value")) throw forbidden("Only a signed-in person can change what was asked for");
    if (!operations.length || operations.length > 20) throw new ApiFailure(422, "bad_operations", "Send between 1 and 20 changes");
    const base = (await this.db.query("select design from revisions where id = $1", [expectedHead]))[0]!.design as Design;
    const p = preview(base, operations, this.catalog);
    const same = p.design && hashOf(p.design) === hashOf(base);
    const id = newId("prp");
    const body: Omit<ProposalView, "id" | "status"> = {
      projectId, baseRevisionId: expectedHead, source, operations, feasible: p.feasible && !same, problems: same ? ["This would not change anything"] : p.problems, diff: p.diff, impact: p.impact, deltas: p.deltas, requirementEffects: p.requirementEffects,
      summary: text?.summary ?? summarize(p.diff), rationale: text?.rationale ?? "",
    };
    await this.db.query("insert into proposals (id, project_id, base_revision_id, source, summary, rationale, operations, body, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)", [id, projectId, expectedHead, source, body.summary, body.rationale, JSON.stringify(operations), JSON.stringify(body), actor.name]);
    return { id, status: "open", ...body, ...(p.design ? { design: p.design } : {}) };
  }
  async decide(actor: Actor, proposalId: string, accept: boolean, expectedHead?: string): Promise<{ proposal: ProposalView; revision: RevisionView | null }> {
    const p = (await this.db.query("select * from proposals where id = $1", [proposalId]))[0];
    if (!p) throw notFound("change");
    await this.access(actor, p.project_id, "edit").catch((e) => { throw e instanceof ApiFailure && e.status === 404 ? notFound("change") : e; });
    if (!accept) {
      await this.db.query("update proposals set status = 'rejected' where id = $1 and status = 'open'", [proposalId]);
      return { proposal: { ...(p.body as ProposalView), id: proposalId, status: "rejected" }, revision: null };
    }
    const rid = await this.db.tx(async (t) => {
      const head = (await t.query("select head_revision_id from projects where id = $1 for update", [p.project_id]))[0]!.head_revision_id;
      const now = (await t.query("select status from proposals where id = $1 for update", [proposalId]))[0]!.status;
      if (now !== "open") throw conflict("already_decided", `This change was already ${now}`);
      if (head !== p.base_revision_id || (expectedHead && head !== expectedHead)) throw conflict("stale_head", "The design changed since this preview was made. Preview the change again.", { head });
      const base = (await t.query("select design from revisions where id = $1", [head]))[0]!.design as Design;
      const again = preview(base, p.operations, this.catalog);
      if (!again.design) throw new ApiFailure(422, "infeasible", again.problems.join(" "));
      const id = await this.addRevision(t, p.project_id, again.design, head, p.summary, actor.name);
      await t.query("update proposals set status = 'accepted' where id = $1", [proposalId]);
      await t.query("update proposals set status = 'superseded' where project_id = $1 and status = 'open'", [p.project_id]);
      return id;
    });
    await this.audit(actor, "proposal.accept", proposalId, { revision: rid });
    this.changed(p.project_id);
    return { proposal: { ...(p.body as ProposalView), id: proposalId, status: "accepted" }, revision: await this.revision(actor, rid) };
  }

  /** Bounded repair: reads current failures, proposes, and stops. A person or an authorised agent accepts. */
  async repair(actor: Actor, revisionId: string): Promise<{ proposals: ProposalView[]; unrepairable: string[] }> {
    const { rev, project } = await this.revisionAccess(actor, revisionId, "edit");
    if (project.head_revision_id !== revisionId) throw conflict("stale_head", "Repairs start from the latest version", { head: project.head_revision_id });
    if (rev.build_state === "active") throw conflict("still_building", "Wait for the checks to finish");
    const evidence = await this.evidence(revisionId);
    const latest = new Map(evidence.map((e) => [e.checkId, e]));
    const failed: CheckOutcome[] = [...latest.values()].filter((e) => e.result === "FAIL");
    const nodes = await this.db.query("select kind, error from nodes where revision_id = $1 and status = 'failed'", [revisionId]);
    for (const n of nodes) failed.push({ checkId: n.kind === "eda.pcb" ? "pcb.unrouted" : `engine.${n.error?.code ?? n.kind}`, title: GRAPH.find((g) => g.kind === n.kind)!.title, result: "FAIL", method: "eda-rule-check", measurements: [], explanation: n.error?.message ?? "failed", findings: [], assumptions: [], limitations: [], evidenceFiles: [] });
    if (!failed.length) return { proposals: [], unrepairable: [] };
    const streak = (await this.db.query("select count(*)::int as n from proposals where project_id = $1 and source = 'repair' and status = 'accepted' and created_at > now() - interval '1 hour'", [project.id]))[0]!.n;
    if (streak >= 5) return { proposals: [], unrepairable: ["Five automatic repairs were applied in the last hour. A person should look at this design before another attempt."] };
    const r = proposeRepairs(rev.design, failed, this.catalog);
    const proposals: ProposalView[] = [];
    for (const o of r.options) proposals.push(await this.propose(actor, project.id, o.operations, revisionId, "repair", { summary: o.summary, rationale: o.rationale }));
    await this.audit(actor, "revision.repair", revisionId, { failed: failed.map((f) => f.checkId), proposals: proposals.length });
    return { proposals, unrepairable: r.unrepairable };
  }

  // ---- conversation -------------------------------------------------------
  async message(actor: Actor, projectId: string, text: string, language: string): Promise<{ message: MessageView; proposal: ProposalView | null }> {
    const { row } = await this.access(actor, projectId, "edit");
    if (!row.head_revision_id) throw conflict("wrong_stage", "Choose a design first, then you can change it here");
    const scope = { orgId: row.org_id as string, projectId };
    let english = text, lang = language;
    if (this.ai.live && (language !== "en-IN" || /[^\u0000-ɏ‐-₿]/.test(text))) { const t = await this.ai.translate(text, language, "en-IN", scope); english = t.text; if (isVoiceLanguage(t.source)) lang = t.source; }
    await this.db.query("insert into messages (id, project_id, role, text, english, language) values ($1,$2,'user',$3,$4,$5)", [newId("msg"), projectId, text, english, lang]);
    const rev = (await this.db.query("select * from revisions where id = $1", [row.head_revision_id]))[0]!;
    const gate = await this.gate(rev.id);
    const r = await interpretEdit(english, rev.design, [...this.catalog.values()], { failed: gate.blockers.map((b) => b.message).slice(0, 8), level: gate.level }, this.ai, scope, english === text ? undefined : text);
    let proposal: ProposalView | null = null, reply = r.answer;
    const found = r.goal ? improve(rev.design, r.goal, this.catalog) : null;
    const operations = [...r.operations, ...(found ?? [])];
    if (operations.length) {
      proposal = await this.propose(actor, projectId, operations, rev.id, "chat");
      reply = describeProposal(proposal);
    } else if (r.goal) reply = `This is already the ${r.goal === "cheaper" ? "cheapest" : "smallest"} design with verified parts that keeps everything you asked for. To go further, take something out, such as a button or the screen, or change one of your limits.`;
    else if (!this.ai.live && /[^\u0000-ɏ‐-₿]/.test(text)) reply = "AI is offline, so I can only read English. Write the change in English, or use the controls.";
    else if (r.intent === "change") reply = r.problems.length ? `That did not work. ${r.problems[0]}. Ask for one change at a time and use different words.` : "It is not clear what should change. Try saying it another way.";
    // The reply is composed from computed numbers, then translated; the model does not get to state results.
    const shown = lang !== "en-IN" && this.ai.live ? (await this.ai.translate(reply, "en-IN", lang, scope)).text : reply;
    const m = (await this.db.query("insert into messages (id, project_id, role, text, english, language, proposal_id) values ($1,$2,'assistant',$3,$4,$5,$6) returning *", [newId("msg"), projectId, shown, reply, lang, proposal?.id ?? null]))[0]!;
    this.orch.emit(projectId, { type: "message", message: messageView(m) });
    return { message: messageView(m), proposal };
  }

  // ---- compare, duplicate -------------------------------------------------
  async compare(actor: Actor, a: string, b: string) {
    const [x, y] = await Promise.all([this.revisionAccess(actor, a), this.revisionAccess(actor, b)]);
    if (x.rev.project_id !== y.rev.project_id) throw new ApiFailure(422, "different_projects", "Both versions must belong to the same project");
    const [ea, eb] = await Promise.all([this.evidence(a), this.evidence(b)]);
    const m = (e: EvidenceRecord[]) => new Map(e.map((r) => [r.checkId, r]));
    const ma = m(ea), mb = m(eb), ca = estimateMetrics(x.rev.design), cb = estimateMetrics(y.rev.design);
    return {
      diff: diffDesigns(x.rev.design, y.rev.design),
      deltas: { unitCostUsd: [ca.unitCostUsd, cb.unitCostUsd], widthMm: [ca.widthMm, cb.widthMm], depthMm: [ca.depthMm, cb.depthMm], heightMm: [ca.heightMm, cb.heightMm] },
      checks: [...new Set([...ma.keys(), ...mb.keys()])].sort().map((id) => ({ checkId: id, title: (mb.get(id) ?? ma.get(id))!.title, before: ma.get(id)?.result ?? "NOT_RUN", after: mb.get(id)?.result ?? "NOT_RUN" })),
    };
  }
  async duplicate(actor: Actor, id: string): Promise<ProjectView> {
    const { row } = await this.access(actor, id);
    await this.room(actor);
    const nid = newId("prj");
    await this.db.tx(async (t) => {
      await t.query("insert into projects (id, org_id, name, stage, intent, extraction, envelope, spec, questions, device, candidates, selected_candidate_id, copied_from, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)",
        [nid, actor.orgId, `${row.name} copy`.slice(0, 40), row.head_revision_id ? "designing" : row.stage, JSON.stringify(row.intent), j(row.extraction), j(row.envelope), j(row.spec), JSON.stringify(row.questions), j(row.device), JSON.stringify(row.candidates), row.selected_candidate_id, id, actor.userId]);
      if (row.head_revision_id) {
        const d = (await t.query("select design, number from revisions where id = $1", [row.head_revision_id]))[0]!;
        await this.addRevision(t, nid, d.design, null, `Copied from ${row.name}, version ${d.number}`, actor.name);
      }
    });
    await this.audit(actor, "project.duplicate", nid, { from: id });
    return this.view(actor, nid);
  }
}

const j = (v: unknown) => (v === null || v === undefined ? null : JSON.stringify(v));
export const messageView = (m: Row): MessageView => ({ id: m.id, role: m.role, text: m.text, ...(m.english ? { english: m.english } : {}), ...(m.language ? { language: m.language } : {}), createdAt: m.created_at, ...(m.proposal_id ? { proposalId: m.proposal_id } : {}) });

export function describeProposal(p: ProposalView): string {
  if (!p.feasible) return `That is not possible as asked. ${p.problems.join(" ")}`;
  const d = p.deltas, parts = [`${p.summary}.`];
  const [c0, c1] = d.unitCostUsd;
  if (Math.abs(c1 - c0) >= 0.01) parts.push(`It would cost ${rupees(c1)} instead of ${rupees(c0)}.`);
  if (d.widthMm[0] !== d.widthMm[1] || d.depthMm[0] !== d.depthMm[1]) parts.push(`It would measure ${Math.round(d.widthMm[1])} by ${Math.round(d.depthMm[1])} mm.`);
  if (p.problems.length) parts.push(`Watch out: ${p.problems.join(" ")}`);
  parts.push("Nothing changes until this is applied.");
  return parts.join(" ");
}
