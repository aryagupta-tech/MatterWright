import type { Design, LabCapture, OrderStatus, OrderView, PrototypeView, QuoteLine, QuoteView, TestProcedure, TestResultView } from "@matterwright/ir";
import { testPlan } from "@matterwright/verify";
import type { Actor } from "./auth.ts";
import { newId } from "./config.ts";
import type { Row } from "./db.ts";
import { ApiFailure, conflict, forbidden, notFound } from "./errors.ts";
import { readCapture, type ReadingInput } from "./lab.ts";
import type { BlobStore } from "./store.ts";
import type { Projects } from "./projects.ts";

/** Physical testing, quotes and orders: everything with consequences outside the software. */

export interface Provider { id: string; name: string; mode: "mock" | "manual"; processes: string[]; limits: { maxBoardMm: [number, number]; quantity: [number, number] }; leadTimeDays: [number, number]; note: string }
export const PROVIDERS: Provider[] = [
  { id: "sample-fab", name: "Sample workshop (simulated)", mode: "mock", processes: ["pcb-2l", "assembly", "fdm", "inspection", "shipping"], limits: { maxBoardMm: [200, 200], quantity: [1, 100] }, leadTimeDays: [10, 18], note: "Simulated provider for trying the workflow. No order reaches a real workshop." },
  { id: "manual-rfq", name: "Your own supplier, quoted by hand", mode: "manual", processes: ["pcb-2l", "assembly", "fdm", "sls", "mjf", "inspection", "shipping"], limits: { maxBoardMm: [400, 400], quantity: [1, 1000] }, leadTimeDays: [0, 0], note: "Send the package yourself and enter the prices you receive." },
];

export const TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  DRAFT: ["QUOTE_REQUESTED", "CANCELLED"], QUOTE_REQUESTED: ["QUOTED", "FAILED", "CANCELLED"], QUOTED: ["APPROVED", "CANCELLED"], APPROVED: ["ORDERED", "CANCELLED"], ORDERED: ["IN_PRODUCTION", "FAILED", "CANCELLED"],
  IN_PRODUCTION: ["INSPECTION", "FAILED"], INSPECTION: ["SHIPPED", "PARTIALLY_FULFILLED", "REWORK", "FAILED"], REWORK: ["INSPECTION", "FAILED"], PARTIALLY_FULFILLED: ["SHIPPED", "REWORK", "CANCELLED"], SHIPPED: ["DELIVERED", "FAILED"], DELIVERED: [], FAILED: [], CANCELLED: [],
};

const cents = (v: number) => Math.round(v * 100) / 100;

export function estimateLines(d: Design, quantity: number): QuoteLine[] {
  const lines: QuoteLine[] = d.manufacturing.costModel.lines.map((l) => ({ id: l.id, label: l.label, category: l.category, amountUsd: cents(l.unitUsd * quantity), basis: "estimate", note: l.formula }));
  const joints = d.components.reduce((s, c) => s + d.parts[c.partId]!.pins.length, 0);
  lines.push(
    { id: "assembly", label: "Assembly labour", category: "assembly", amountUsd: cents(quantity * (3 + joints * 0.04)), basis: "estimate", note: `Planning formula: 3 + ${joints} joints × 0.04, per unit` },
    { id: "testing", label: "Functional test", category: "testing", amountUsd: cents(quantity * 2), basis: "estimate", note: "Planning formula: 2 per unit" },
    { id: "packaging", label: "Packaging", category: "packaging", amountUsd: cents(quantity * 0.8), basis: "estimate", note: "Planning formula: 0.80 per unit" },
  );
  return lines;
}

export class Make {
  private readonly p: Projects;
  private readonly store: BlobStore;
  constructor(p: Projects, store: BlobStore) { this.p = p; this.store = store; }
  private get db() { return this.p.db; }

  private async packageHash(revisionId: string): Promise<string> {
    const file = (await this.db.query("select sha256 from artifacts where revision_id = $1 and node = 'package' and name = 'engineering-package.zip'", [revisionId]))[0];
    if (!file) throw conflict("no_package", "The engineering package has not been built");
    return file.sha256;
  }

  // ---- test lab -----------------------------------------------------------
  async plan(actor: Actor, revisionId: string): Promise<TestProcedure[]> { return testPlan((await this.p.revisionAccess(actor, revisionId)).rev.design); }

  async approve(actor: Actor, revisionId: string, statement: string, scope: string) {
    if (actor.via !== "session") throw forbidden("Approvals need a person who is signed in. An API key cannot approve a release.");
    const { rev, project } = await this.p.revisionAccess(actor, revisionId, "review");
    const gate = await this.p.gate(revisionId);
    if (gate.level !== "DESIGN_CHECKED") throw conflict("gate_closed", gate.level === "DRAFT" ? "This version has not passed every required check, so it cannot be approved" : "This version is already approved", { blockers: gate.blockers });
    if (!await this.p.qualified(actor)) throw forbidden("A qualified reviewer with a current credential is required to approve a prototype.");
    const packageHash = await this.packageHash(revisionId);
    await this.db.query("insert into approvals (id, revision_id, revision_hash, level, reviewer_id, reviewer_name, statement, scope, by_human, package_sha256) values ($1,$2,$3,'PROTOTYPE_APPROVED',$4,$5,$6,$7,true,$8)", [newId("apr"), revisionId, rev.hash, actor.userId, actor.name, statement, scope, packageHash]);
    await this.p.audit(actor, "revision.approve", revisionId, { hash: rev.hash, packageHash, statement, scope });
    this.p.orch.emit(project.id, { type: "revision", revisionId });
    return this.p.gate(revisionId);
  }

  async registerPrototype(actor: Actor, projectId: string, serial: string, revisionId: string): Promise<PrototypeView> {
    await this.p.access(actor, projectId, "edit");
    const { rev } = await this.p.revisionAccess(actor, revisionId, "edit");
    if (rev.project_id !== projectId) throw notFound("revision");
    const gate = await this.p.gate(revisionId);
    if (!["PROTOTYPE_APPROVED", "PHYSICALLY_TESTED"].includes(gate.level)) throw conflict("not_approved", "A reviewer has to approve this version before a prototype is built", { blockers: gate.blockers });
    const fw = (await this.db.query("select sha256 from artifacts where revision_id = $1 and node = 'fw.build' and name = 'firmware.uf2'", [revisionId]))[0];
    if (!fw) throw conflict("no_firmware", "This version has no firmware image to record against the prototype");
    const id = newId("pro");
    const ok = await this.db.query("insert into prototypes (id, project_id, revision_id, revision_hash, serial, firmware_sha256, created_by) values ($1,$2,$3,$4,$5,$6,$7) on conflict (project_id, serial) do nothing returning id", [id, projectId, revisionId, rev.hash, serial, fw.sha256, actor.name]);
    if (!ok.length) throw conflict("serial_taken", "A prototype with this serial number already exists");
    await this.p.audit(actor, "prototype.register", id, { serial, revisionId });
    return this.prototype(actor, id);
  }
  async prototypes(actor: Actor, projectId: string): Promise<PrototypeView[]> {
    await this.p.access(actor, projectId);
    const rows = await this.db.query("select id from prototypes where project_id = $1 order by created_at desc", [projectId]);
    return Promise.all(rows.map((r) => this.prototype(actor, r.id)));
  }
  private async protoRow(actor: Actor, id: string, need: "view" | "edit"): Promise<Row> {
    const r = (await this.db.query(`select p.*, exists (select 1 from artifacts f join revisions r on r.id = f.revision_id
      where f.revision_id = p.revision_id and r.hash = p.revision_hash and f.node = 'fw.build'
        and f.name = 'firmware.uf2' and f.sha256 = p.firmware_sha256) as matches_build from prototypes p where p.id = $1`, [id]))[0];
    if (!r) throw notFound("prototype");
    await this.p.access(actor, r.project_id, need).catch((e) => { throw e instanceof ApiFailure && e.status === 404 ? notFound("prototype") : e; });
    return r;
  }
  async prototype(actor: Actor, id: string): Promise<PrototypeView> {
    const r = await this.protoRow(actor, id, "view");
    const design = (await this.db.query("select design from revisions where id = $1", [r.revision_id]))[0]!.design as Design;
    const rows = await this.db.query("select * from test_results where prototype_id = $1 order by created_at, id", [id]);
    const results: TestResultView[] = rows.map((t) => {
      const exclusionReason = t.exclusion_reason ?? (!r.matches_build ? "The design or firmware differs from this prototype" : !t.operator_id ? "No named operator was recorded" : null);
      return { ...t.body, id: t.id, procedureId: t.procedure_id, origin: t.origin, pass: t.pass, operator: t.operator, createdAt: t.created_at, countsTowardRelease: t.origin === "physical" && !exclusionReason, exclusionReason };
    });
    const latest = new Map(results.filter((x) => x.countsTowardRelease).map((x) => [x.procedureId, x.pass]));
    const all = testPlan(design);
    const status = [...latest.values()].includes(false) ? "failed" : all.every((p) => latest.get(p.id)) ? "passed" : latest.size ? "testing" : "registered";
    return { id, serial: r.serial, revisionId: r.revision_id, revisionHash: r.revision_hash, firmwareSha256: r.firmware_sha256, status, createdAt: r.created_at, results };
  }

  async checkOperator(actor: Actor, prototypeId: string) {
    if (actor.via !== "session" || actor.guest) throw forbidden("Physical measurements need a named operator account");
    await this.protoRow(actor, prototypeId, "edit");
  }

  async capture(actor: Actor, prototypeId: string, resultId: string) {
    await this.protoRow(actor, prototypeId, "view");
    const result = (await this.db.query("select body from test_results where prototype_id = $1 and id = $2 and origin = 'physical'", [prototypeId, resultId]))[0];
    const capture: LabCapture | undefined = result?.body.capture;
    if (!capture) throw notFound("lab capture");
    const bytes = await this.store.get(capture.sha256);
    await this.p.audit(actor, "test.download", resultId, { prototypeId, sha256: capture.sha256 });
    return { bytes, mediaType: capture.mediaType, filename: `${result!.body.evidenceArtifactId}.${capture.mediaType === "image/png" ? "png" : "jpg"}` };
  }

  async record(actor: Actor, prototypeId: string, input: ReadingInput, origin: "physical" | "synthetic" = "physical", file?: File): Promise<PrototypeView> {
    if (file && origin !== "physical") throw forbidden("A simulation cannot supply a lab capture");
    const r = await this.protoRow(actor, prototypeId, "edit");
    if (origin === "physical" && !["PROTOTYPE_APPROVED", "PHYSICALLY_TESTED"].includes((await this.p.gate(r.revision_id)).level)) throw conflict("gate_closed", "This prototype needs a current approval");
    if (origin === "physical" && (actor.via !== "session" || actor.guest)) throw forbidden("Physical measurements need a named operator account");
    if (origin === "physical" && !r.matches_build) throw conflict("build_changed", "The design or firmware differs from this prototype");
    const design = (await this.db.query("select design from revisions where id = $1", [r.revision_id]))[0]!.design as Design;
    const proc = testPlan(design).find((p) => p.id === input.procedureId);
    if (!proc) throw new ApiFailure(422, "unknown_procedure", "That test is not part of this plan");
    let pass: boolean;
    if (proc.measurement) {
      if (typeof input.value !== "number") throw new ApiFailure(422, "value_required", `Enter the measured value in ${proc.measurement.unit}`);
      if (proc.measurement.unit === "count" && (!Number.isInteger(input.value) || input.value < 0)) throw new ApiFailure(422, "invalid_count", "Enter a whole, non-negative count");
      // The limits decide, not the operator.
      pass = (proc.measurement.min === undefined || input.value >= proc.measurement.min) && (proc.measurement.max === undefined || input.value <= proc.measurement.max);
    } else {
      if (typeof input.pass !== "boolean") throw new ApiFailure(422, "result_required", "Say whether this step passed");
      pass = input.pass;
    }
    if (proc.instrument && !input.instrument?.trim()) throw new ApiFailure(422, "instrument_required", `Name the instrument you used (${proc.instrument.toLowerCase()})`);
    const reason = origin === "synthetic" ? "Simulated data never counts as a physical test" : proc.instrument && !input.calibrationDue ? "No calibration date was given for the instrument" : input.calibrationDue && new Date(input.calibrationDue).getTime() < Date.now() ? "The instrument's calibration had expired" : null;
    const image = file ? await readCapture(file) : null;
    const resultId = newId("res"), evidenceArtifactId = image ? newId("lab") : null;
    await this.db.tx(async (db) => {
      let capture: LabCapture | undefined;
      if (image) {
        // Serialize the quota check for simultaneous uploads to the same project.
        await db.query("select id from projects where id = $1 for update", [r.project_id]);
        const used = await db.query(`select coalesce(sum((t.body->'capture'->>'size')::bigint), 0) as bytes
          from test_results t join prototypes p on p.id = t.prototype_id where p.project_id = $1`, [r.project_id]);
        if (Number(used[0]!.bytes) + image.bytes.length > 128 * 1024 * 1024) throw new ApiFailure(413, "capture_quota", "This project has reached its 128 MB lab attachment limit");
        capture = { sha256: await this.store.put(image.bytes), size: image.bytes.length, mediaType: image.mediaType };
      }
      const body = { value: input.value ?? null, observation: input.observation, instrument: input.instrument ?? null, calibrationDue: input.calibrationDue ?? null, conditions: input.conditions, evidenceArtifactId, capture };
      await db.query("insert into test_results (id, prototype_id, procedure_id, origin, body, pass, exclusion_reason, operator, operator_id) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)", [resultId, prototypeId, input.procedureId, origin, JSON.stringify(body), pass, reason, origin === "synthetic" ? "Simulated lab" : actor.name, origin === "physical" ? actor.userId : null]);
      await this.p.audit(actor, "test.record", prototypeId, { resultId, procedureId: input.procedureId, origin, pass, evidenceArtifactId, capture }, db);
    });
    this.p.orch.emit(r.project_id, { type: "revision", revisionId: r.revision_id });
    return this.prototype(actor, prototypeId);
  }
  /** Fills in plausible values to demonstrate the screens. Every row is marked synthetic and excluded. */
  async syntheticRun(actor: Actor, prototypeId: string): Promise<PrototypeView> {
    const r = await this.protoRow(actor, prototypeId, "edit");
    const design = (await this.db.query("select design from revisions where id = $1", [r.revision_id]))[0]!.design as Design;
    for (const p of testPlan(design)) {
      const m = p.measurement;
      const value = m ? (m.min !== undefined && m.max !== undefined ? (m.min + m.max) / 2 : m.max !== undefined ? m.max * 0.5 : (m.min ?? 0) * 2) : null;
      await this.record(actor, prototypeId, { procedureId: p.id, value, pass: true, observation: "Simulated value for demonstration", instrument: p.instrument ? `Simulated ${p.instrument.toLowerCase()}` : null, conditions: "Simulated" }, "synthetic");
    }
    return this.prototype(actor, prototypeId);
  }

  // ---- quotes -------------------------------------------------------------
  private quoteView(q: Row): QuoteView { return { id: q.id, revisionId: q.revision_id, revisionHash: q.revision_hash, quantity: q.quantity, status: q.status, provider: q.provider, createdAt: q.created_at, ...q.body }; }
  private async quoteRow(actor: Actor, id: string, need: "view" | "edit"): Promise<Row> {
    const q = (await this.db.query("select * from quotes where id = $1", [id]))[0];
    if (!q) throw notFound("quote");
    await this.p.access(actor, q.project_id, need).catch((e) => { throw e instanceof ApiFailure && e.status === 404 ? notFound("quote") : e; });
    return q;
  }
  async quotes(actor: Actor, revisionId: string): Promise<QuoteView[]> {
    await this.p.revisionAccess(actor, revisionId);
    return (await this.db.query("select * from quotes where revision_id = $1 order by created_at desc", [revisionId])).map((q) => this.quoteView(q));
  }
  async draftQuote(actor: Actor, revisionId: string, quantity: number, providerId: string): Promise<QuoteView> {
    const { rev } = await this.p.revisionAccess(actor, revisionId, "edit");
    const provider = PROVIDERS.find((x) => x.id === providerId);
    if (!provider) throw new ApiFailure(422, "unknown_provider", "Choose one of the listed providers");
    const d = rev.design as Design;
    if (quantity < provider.limits.quantity[0] || quantity > provider.limits.quantity[1]) throw new ApiFailure(422, "quantity", `${provider.name} takes ${provider.limits.quantity[0]} to ${provider.limits.quantity[1]} units`);
    if (d.board.widthMm > provider.limits.maxBoardMm[0] || d.board.heightMm > provider.limits.maxBoardMm[1]) throw new ApiFailure(422, "board_size", `The board is larger than ${provider.name} can make`);
    const lines = estimateLines(d, quantity);
    const body = { lines, totalUsd: cents(lines.reduce((s, l) => s + l.amountUsd, 0)), confirmed: false, leadTimeDays: provider.mode === "mock" ? provider.leadTimeDays[1] : null, validUntil: null, disclaimer: "Planning estimate. Shipping, taxes and import duty are unknown and not included." };
    const id = newId("quo");
    await this.db.query("insert into quotes (id, project_id, revision_id, revision_hash, quantity, status, provider, body, created_by) values ($1,$2,$3,$4,$5,'draft',$6,$7,$8)", [id, rev.project_id, revisionId, rev.hash, quantity, JSON.stringify({ id: provider.id, name: provider.name, mode: provider.mode }), JSON.stringify(body), actor.name]);
    return this.quoteView((await this.db.query("select * from quotes where id = $1", [id]))[0]!);
  }
  private async checkQuote(q: Row, requesting = false) {
    const rev = (await this.db.query("select hash from revisions where id = $1 and project_id = $2", [q.revision_id, q.project_id]))[0];
    if (!rev || rev.hash !== q.revision_hash) throw conflict("hash_mismatch", "The quote is for a different design");
    if (q.provider.mode === "manual" && q.quantity !== 1) throw conflict("prototype_only", "Only a single prototype can be quoted. Production release is unavailable.");
    const gate = await this.p.gate(q.revision_id);
    if (!["PROTOTYPE_APPROVED", "PHYSICALLY_TESTED"].includes(gate.level)) throw conflict("gate_closed", "A qualified reviewer must approve this version first", { blockers: gate.blockers });
    const hash = await this.packageHash(q.revision_id);
    if (!requesting && hash !== q.package_sha256) throw conflict("package_changed", "The package has changed. Request a new quote.");
    return hash;
  }
  private async checkExpiry(q: Row) {
    const until = q.body.validUntil;
    const end = typeof until === "string" && until.length === 10 ? Date.parse(until + "T23:59:59.999Z") : Date.parse(until);
    if (!Number.isFinite(end) || end < Date.now()) {
      await this.db.query("update quotes set status = 'expired' where id = $1 and not exists (select 1 from orders where quote_id = $1)", [q.id]);
      throw conflict("expired", "This quote has expired or has no valid end date");
    }
  }
  async requestQuote(actor: Actor, id: string): Promise<QuoteView> {
    const q = await this.quoteRow(actor, id, "edit");
    if (q.status !== "draft") throw conflict("wrong_state", "This quote was already requested");
    const hash = await this.checkQuote(q, true);
    if (q.provider.mode === "mock") {
      const body = { ...q.body, validUntil: new Date(Date.now() + 14 * 864e5).toISOString(), disclaimer: "Simulated quote from a sample provider. The numbers are still planning estimates and no real supplier has seen this design." };
      await this.db.query("update quotes set status = 'quoted', body = $2, package_sha256 = $3 where id = $1 and status = 'draft'", [id, JSON.stringify(body), hash]);
    } else await this.db.query("update quotes set status = 'requested', package_sha256 = $2 where id = $1 and status = 'draft'", [id, hash]);
    await this.p.audit(actor, "quote.request", id, { provider: q.provider.id, hash: q.revision_hash });
    return this.quoteView((await this.db.query("select * from quotes where id = $1", [id]))[0]!);
  }
  async recordQuote(actor: Actor, id: string, lines: { label: string; category: string; amountUsd: number }[], leadTimeDays: number, validUntil: string, reference: string): Promise<QuoteView> {
    const q = await this.quoteRow(actor, id, "edit");
    if (q.provider.mode !== "manual" || q.status !== "requested") throw conflict("wrong_state", "Prices can be entered only for a requested manual quote");
    await this.checkQuote(q);
    const full: QuoteLine[] = lines.map((l, i) => ({ id: `m${i + 1}`, ...l, amountUsd: cents(l.amountUsd), basis: "confirmed", note: `Supplier reference ${reference}` }));
    const body = { lines: full, totalUsd: cents(full.reduce((s, l) => s + l.amountUsd, 0)), confirmed: true, leadTimeDays, validUntil, disclaimer: `Entered by ${actor.name} from the supplier's written quote.` };
    const updated = await this.db.query("update quotes set status = 'quoted', body = $2 where id = $1 and status = 'requested' returning id", [id, JSON.stringify(body)]);
    if (!updated.length) throw conflict("wrong_state", "The supplier quote has already been recorded");
    await this.p.audit(actor, "quote.record", id, { reference });
    return this.quoteView((await this.db.query("select * from quotes where id = $1", [id]))[0]!);
  }
  async approveQuote(actor: Actor, id: string): Promise<QuoteView> {
    const q = await this.quoteRow(actor, id, "edit");
    if (actor.via !== "session") throw forbidden("Spending decisions need a person who is signed in");
    if (q.status !== "quoted") throw conflict("wrong_state", "Only a received quote can be approved");
    await this.checkQuote(q);
    await this.checkExpiry(q);
    await this.db.query("update quotes set status = 'approved' where id = $1", [id]);
    await this.p.audit(actor, "quote.approve", id, { totalUsd: q.body.totalUsd });
    return this.quoteView((await this.db.query("select * from quotes where id = $1", [id]))[0]!);
  }

  // ---- orders -------------------------------------------------------------
  private async orderView(id: string): Promise<OrderView> {
    const o = (await this.db.query("select * from orders where id = $1", [id]))[0]!;
    const ev = await this.db.query("select status, note, actor, at from order_events where order_id = $1 order by id", [id]);
    return { id, quoteId: o.quote_id, projectId: o.project_id, status: o.status, synthetic: o.synthetic, packageSha256: o.package_sha256, events: ev as OrderView["events"], allowedNext: TRANSITIONS[o.status as OrderStatus] };
  }
  async orders(actor: Actor, projectId: string): Promise<OrderView[]> {
    await this.p.access(actor, projectId);
    return Promise.all((await this.db.query("select id from orders where project_id = $1 order by created_at desc", [projectId])).map((o) => this.orderView(o.id)));
  }
  /** Records an order against a frozen package. No supplier is contacted: no live provider integration exists. */
  async order(actor: Actor, quoteId: string): Promise<OrderView> {
    const q = await this.quoteRow(actor, quoteId, "edit");
    if (actor.via !== "session") throw forbidden("Orders need a person who is signed in");
    if (q.status !== "approved") throw conflict("wrong_state", "Approve the quote first");
    const hash = await this.checkQuote(q);
    await this.checkExpiry(q);
    const id = newId("ord");
    const made = await this.db.tx(async (t) => {
      const r = await t.query("insert into orders (id, quote_id, project_id, status, synthetic, package_sha256) values ($1,$2,$3,'ORDERED',$4,$5) on conflict (quote_id) do nothing returning id", [id, quoteId, q.project_id, q.provider.mode === "mock", hash]);
      if (r.length) await t.query("insert into order_events (order_id, status, note, actor) values ($1,'ORDERED',$2,$3)", [id, q.provider.mode === "mock" ? "Simulated order. Nothing was sent to a supplier." : "Recorded here. Place the order with your supplier yourself.", actor.name]);
      return r.length > 0;
    });
    if (!made) throw conflict("already_ordered", "This quote was already ordered");
    await this.p.audit(actor, "order.create", id, { quoteId, package: hash });
    return this.orderView(id);
  }
  async transition(actor: Actor, id: string, to: OrderStatus, note: string): Promise<OrderView> {
    const o = (await this.db.query("select * from orders where id = $1", [id]))[0];
    if (!o) throw notFound("order");
    await this.p.access(actor, o.project_id, "edit").catch((e) => { throw e instanceof ApiFailure && e.status === 404 ? notFound("order") : e; });
    if (actor.via !== "session") throw forbidden("Order changes need a person who is signed in");
    await this.db.tx(async (t) => {
      const now = (await t.query("select status from orders where id = $1 for update", [id]))[0]!.status as OrderStatus;
      if (!TRANSITIONS[now].includes(to)) throw conflict("bad_transition", `An order cannot go from ${now.toLowerCase().replaceAll("_", " ")} to ${to.toLowerCase().replaceAll("_", " ")}`);
      await t.query("update orders set status = $2 where id = $1", [id, to]);
      await t.query("insert into order_events (order_id, status, note, actor) values ($1,$2,$3,$4)", [id, to, note, actor.name]);
    });
    await this.p.audit(actor, "order.transition", id, { to });
    return this.orderView(id);
  }
}
