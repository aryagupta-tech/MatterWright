import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import {
  GRAPH, hashOf, inputKey, nodeOf, topological, type CheckOutcome, type Design, type EvidenceRecord, type NodeKind, type NodeView, type ProjectEvent,
} from "@matterwright/ir";
import { checkConsistency, checkElectrical, checkRequirements } from "@matterwright/verify";
import { newId } from "./config.ts";
import type { Db, Row } from "./db.ts";
import { buildPackage } from "./package.ts";
import type { RemoteEngine, Spool, StagedFile } from "./spool.ts";
import type { BlobStore } from "./store.ts";

export const CONTROL_VERSION = "control@1";
const MAX_ATTEMPTS = 3;
/** Failures of the machinery, not of the design. Only these are retried. */
const RETRY = new Set(["out_of_memory", "engine_crash", "interrupted", "timeout", "lost", "ingest"]);
const LIVE = ["queued", "running"];

interface CachedResult { tools: { name: string; version: string }[]; metrics: Record<string, unknown>; checks: CheckOutcome[]; outputs: { name: string; kind: string; mediaType: string; sha256: string; size: number }[] }
interface NodeRow extends Row { revision_id: string; kind: NodeKind; status: NodeView["status"]; input_key: string | null; reused: boolean; attempts: number; engine_job_id: string | null }

export const log = (event: string, data: Record<string, unknown> = {}, level = "info") => console.log(JSON.stringify({ level, event, at: new Date().toISOString(), ...data }));

/**
 * Durable, dependency-aware build orchestration. All state is in Postgres and
 * in the spool, so a restart at any point resumes from what is recorded.
 */
export class Orchestrator {
  readonly events = new EventEmitter().setMaxListeners(0);
  private readonly db: Db;
  private readonly store: BlobStore;
  private readonly spool: Spool;
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  private stopped = false;
  readonly stats = { ticks: 0, built: 0, reused: 0, retried: 0, failed: 0, lastTickMs: 0 };

  constructor(db: Db, store: BlobStore, spool: Spool) { this.db = db; this.store = store; this.spool = spool; }

  emit(projectId: string, e: ProjectEvent): void { this.events.emit(projectId, e); }

  async createNodes(db: Db, revisionId: string): Promise<void> {
    for (const n of GRAPH) await db.query("insert into nodes (revision_id, kind, status) values ($1, $2, 'waiting') on conflict do nothing", [revisionId, n.kind]);
  }

  start(intervalMs = 300): void {
    const loop = async () => {
      if (this.stopped) return;
      await this.tick().catch((e) => log("tick_failed", { message: (e as Error).message }, "error"));
      if (!this.stopped) this.timer = setTimeout(loop, intervalMs);
    };
    void loop();
  }
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    while (this.busy) await new Promise((r) => setTimeout(r, 20));
  }

  /** One pass over active revisions, at most three per workspace, so nobody can fill the queue for everyone. Safe to call repeatedly; does nothing when nothing changed. */
  async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    const t = performance.now();
    try {
      const active = await this.db.query(`select id, hash, design, project_id, org_id from (
        select r.id, r.hash, r.design, r.project_id, p.org_id, r.created_at, row_number() over (partition by p.org_id order by r.created_at) as turn
        from revisions r join projects p on p.id = r.project_id where r.build_state = 'active') q
        where turn <= 3 order by turn, created_at limit 40`);
      for (const r of active) {
        try { await this.advance(r as { id: string; hash: string; design: Design; project_id: string; org_id: string }); }
        catch (e) { log("advance_failed", { revision: r.id, message: (e as Error).message }, "error"); }
      }
      this.stats.ticks++;
      this.stats.lastTickMs = Math.round(performance.now() - t);
    } finally { this.busy = false; }
  }

  private async advance(rev: { id: string; hash: string; design: Design; project_id: string; org_id: string }): Promise<void> {
    const rows = await this.db.query<NodeRow>("select * from nodes where revision_id = $1", [rev.id]);
    const by = new Map(rows.map((n) => [n.kind, n]));
    for (const kind of topological()) {
      const row = by.get(kind)!;
      const node = nodeOf(kind);
      if (LIVE.includes(row.status) && node.engine !== "control") { await this.poll(rev, row, node.engine); continue; }
      if (row.status !== "waiting" && !(LIVE.includes(row.status) && node.engine === "control")) continue;
      const deps = node.needs.map((k) => by.get(k)!);
      if (deps.some((d) => ["failed", "blocked", "cancelled"].includes(d.status))) {
        const bad = deps.find((d) => ["failed", "blocked", "cancelled"].includes(d.status))!;
        await this.set(rev, row, { status: "blocked", finished_at: new Date(), error: { code: "blocked", message: `Waiting on "${nodeOf(bad.kind).title}", which did not finish` } });
        continue;
      }
      if (!deps.every((d) => d.status === "succeeded")) continue;
      await this.begin(rev, row);
    }
    const left = await this.db.query("select 1 from nodes where revision_id = $1 and status in ('waiting','queued','running') limit 1", [rev.id]);
    if (!left.length) {
      await this.db.query("update revisions set build_state = 'done' where id = $1 and build_state = 'active'", [rev.id]);
      await this.db.query("update projects set stage = 'ready', updated_at = now() where id = $1 and head_revision_id = $2 and stage = 'designing'", [rev.project_id, rev.id]);
      this.emit(rev.project_id, { type: "revision", revisionId: rev.id });
      this.emit(rev.project_id, { type: "project", projectId: rev.project_id });
      log("build_done", { revision: rev.id });
    }
  }

  private async upstream(revisionId: string, needs: NodeKind[]): Promise<Record<string, Row[]>> {
    const rows = needs.length ? await this.db.query("select node, name, kind, media_type, sha256, size from artifacts where revision_id = $1 and node = any($2)", [revisionId, needs]) : [];
    return Object.fromEntries(needs.map((k) => [k, rows.filter((r) => r.node === k)]));
  }

  private async begin(rev: { id: string; hash: string; design: Design; project_id: string; org_id: string }, row: NodeRow): Promise<void> {
    const node = nodeOf(row.kind);
    const up = await this.upstream(rev.id, node.needs);
    let version = CONTROL_VERSION;
    if (node.engine !== "control") {
      const engine = await this.spool.engine(node.engine);
      if (!engine) {
        const message = `The ${node.engine} engine is not running`;
        if ((row.progress as { message?: string } | null)?.message !== message) await this.set(rev, row, { progress: { pct: 0, message } });
        return;
      }
      version = engine.version;
    }
    const key = inputKey(node, rev.design, Object.fromEntries(Object.entries(up).map(([k, v]) => [k, v.map((a) => a.sha256 as string)])), version);

    const hit = (await this.db.query("select result from node_cache where org_id = $1 and input_key = $2", [rev.org_id, key]))[0];
    if (hit) {
      await this.complete(rev, row, key, hit.result as CachedResult, true);
      this.stats.reused++;
      return;
    }
    if (node.engine === "control") {
      await this.set(rev, row, { status: "running", input_key: key, started_at: new Date(), attempts: row.attempts + 1 });
      try {
        await this.complete(rev, row, key, await this.runControl(rev, row.kind, up), false);
      } catch (e) {
        await this.fail(rev, row, { code: "control_error", message: (e as Error).message.slice(0, 500) });
      }
      return;
    }
    // The same work may already be running for a sibling revision; wait for it and take the cached result.
    const twin = await this.db.query("select 1 from nodes n join revisions r on r.id = n.revision_id join projects p on p.id = r.project_id where p.org_id = $1 and n.input_key = $2 and n.status in ('queued','running') and r.build_state = 'active' and n.revision_id <> $3 limit 1", [rev.org_id, key, rev.id]);
    if (twin.length) return;

    const files: StagedFile[] = [{ name: "design.json", bytes: new TextEncoder().encode(JSON.stringify(rev.design)) }];
    for (const [k, list] of Object.entries(up)) for (const a of list) files.push({ name: `${k}/${a.name}`, bytes: await this.store.get(a.sha256) });
    const jobId = randomUUID();
    // Record first, then submit: after a crash in between, the job reads as lost and is submitted again.
    // The build may have been cancelled while the files were read, and a cancelled step must stay cancelled.
    const claimed = await this.db.query("update nodes set status = 'queued', input_key = $3, engine_job_id = $4, queued_at = now(), attempts = attempts + 1, progress = null, error = null where revision_id = $1 and kind = $2 and status = 'waiting' and exists (select 1 from revisions where id = $1 and build_state = 'active') returning attempts", [rev.id, row.kind, key, jobId]);
    if (!claimed.length) return;
    Object.assign(row, { status: "queued", input_key: key, engine_job_id: jobId, attempts: claimed[0]!.attempts });
    await this.publish(rev, row.kind);
    await this.spool.submit(node.engine, { jobId, kind: row.kind, inputKey: key, timeoutS: node.timeoutS, params: { revisionHash: rev.hash } }, files);
  }

  private async poll(rev: { id: string; hash: string; design: Design; project_id: string; org_id: string }, row: NodeRow, engine: RemoteEngine): Promise<void> {
    const id = row.engine_job_id!;
    const s = await this.spool.state(engine, id);
    if (s.state === "waiting") return;
    if (s.state === "running") {
      const p = { pct: s.pct, message: s.message };
      if (row.status !== "running") await this.set(rev, row, { status: "running", started_at: new Date(), progress: p });
      else if (JSON.stringify(row.progress) !== JSON.stringify(p)) await this.set(rev, row, { progress: p });
      return;
    }
    if (s.state === "lost") return this.retryOrFail(rev, row, { code: "lost", message: "The engine lost track of this step" });
    let result, outputs: CachedResult["outputs"];
    try {
      const got = await this.spool.collect(engine, id);
      result = got.result;
      outputs = [];
      for (const o of result.outputs) { await this.store.put(got.files.get(o.name)!); outputs.push(o); }
    } catch (e) {
      await this.spool.discard(engine, id);
      return this.retryOrFail(rev, row, { code: "ingest", message: `The engine's result was refused: ${(e as Error).message}`.slice(0, 400) });
    }
    const body: CachedResult = { tools: result.tools, metrics: { ...result.metrics, ...(result.peakRssMb ? { peakRssMb: result.peakRssMb } : {}) }, checks: result.checks, outputs };
    if (result.status === "succeeded") await this.complete(rev, row, row.input_key!, body, false);
    else {
      const error = result.error ?? { code: "engine_error", message: "The engine reported a failure without details" };
      if (RETRY.has(error.code) && row.attempts < MAX_ATTEMPTS) await this.retryOrFail(rev, row, error);
      // Keep whatever was produced (for example a partly routed board), so the failure can be inspected.
      else { await this.attach(this.db, rev, row.kind, outputs); await this.fail(rev, row, error, result.tools); }
    }
    await this.spool.discard(engine, id);
  }

  private async retryOrFail(rev: { id: string; project_id: string }, row: NodeRow, error: { code: string; message: string; detail?: string }): Promise<void> {
    if (row.attempts < MAX_ATTEMPTS) {
      this.stats.retried++;
      log("node_retry", { revision: rev.id, node: row.kind, attempt: row.attempts, code: error.code }, "warn");
      await this.set(rev, row, { status: "waiting", engine_job_id: null, input_key: null, progress: { pct: 0, message: "Trying again" } });
    } else await this.fail(rev, row, error);
  }
  private async fail(rev: { id: string; project_id: string }, row: NodeRow, error: { code: string; message: string; detail?: string }, tools: CachedResult["tools"] = []): Promise<void> {
    this.stats.failed++;
    log("node_failed", { revision: rev.id, node: row.kind, code: error.code, message: error.message }, "warn");
    await this.set(rev, row, { status: "failed", error, tools: JSON.stringify(tools), finished_at: new Date(), progress: null });
  }

  private async attach(db: Db, rev: { id: string; project_id: string; org_id: string }, node: NodeKind, outputs: CachedResult["outputs"]): Promise<void> {
    for (const o of outputs) {
      await db.query("insert into artifacts (id, org_id, project_id, revision_id, node, name, kind, media_type, sha256, size) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) on conflict (revision_id, node, name) do update set sha256 = excluded.sha256, size = excluded.size, kind = excluded.kind, media_type = excluded.media_type",
        [newId("art"), rev.org_id, rev.project_id, rev.id, node, o.name, o.kind, o.mediaType, o.sha256, o.size]);
    }
  }

  private async complete(rev: { id: string; hash: string; design: Design; project_id: string; org_id: string }, row: NodeRow, key: string, r: CachedResult, reused: boolean): Promise<void> {
    await this.db.tx(async (db) => {
      await this.attach(db, rev, row.kind, r.outputs);
      for (const c of r.checks) {
        const rec: EvidenceRecord = {
          ...c, id: newId("ev"), revisionId: rev.id, revisionHash: rev.hash, inputKey: key, tool: r.tools[0] ?? { name: "matterwright-verify", version: CONTROL_VERSION },
          requirementIds: rev.design.requirements.filter((q) => q.acceptance.includes(c.checkId)).map((q) => q.id),
          artifactHashes: r.outputs.filter((o) => c.evidenceFiles.includes(o.name)).map((o) => o.sha256),
          ...(row.kind === "verify.drc" ? { ruleProfile: rev.design.board.ruleProfile.id } : {}),
          origin: "live", createdAt: new Date().toISOString(),
        };
        await db.query("insert into evidence (id, revision_id, node, check_id, record) values ($1,$2,$3,$4,$5)", [rec.id, rev.id, row.kind, c.checkId, JSON.stringify(rec)]);
      }
      if (!reused) await db.query("insert into node_cache (org_id, input_key, kind, result) values ($1,$2,$3,$4) on conflict do nothing", [rev.org_id, key, row.kind, JSON.stringify(r)]);
      await db.query("update nodes set status='succeeded', input_key=$3, reused=$4, tools=$5, metrics=$6, error=null, progress=null, finished_at=now(), started_at=coalesce(started_at, now()) where revision_id=$1 and kind=$2",
        [rev.id, row.kind, key, reused, JSON.stringify(r.tools), JSON.stringify(r.metrics)]);
    });
    if (!reused) this.stats.built++;
    await this.publish(rev, row.kind);
    Object.assign(row, { status: "succeeded", input_key: key });
  }

  private async set(rev: { id: string; project_id: string }, row: NodeRow, patch: Record<string, unknown>): Promise<void> {
    const keys = Object.keys(patch);
    const vals = keys.map((k) => (["progress", "error"].includes(k) && patch[k] !== null ? JSON.stringify(patch[k]) : patch[k]));
    await this.db.query(`update nodes set ${keys.map((k, i) => `${k} = $${i + 3}`).join(", ")} where revision_id = $1 and kind = $2`, [rev.id, row.kind, ...vals]);
    Object.assign(row, patch);
    await this.publish(rev, row.kind);
  }
  private async publish(rev: { id: string; project_id: string }, kind: NodeKind): Promise<void> {
    if (!this.events.listenerCount(rev.project_id)) return;
    const n = (await this.db.query("select * from nodes where revision_id=$1 and kind=$2", [rev.id, kind]))[0];
    if (n) this.emit(rev.project_id, { type: "node", revisionId: rev.id, node: nodeView(n) });
  }

  private async runControl(rev: { id: string; hash: string; design: Design }, kind: NodeKind, up: Record<string, Row[]>): Promise<CachedResult> {
    const text = async (node: string, name: string) => { const a = up[node]?.find((x) => x.name === name); return a ? new TextDecoder().decode(await this.store.get(a.sha256)) : undefined; };
    const tools = [{ name: "matterwright-verify", version: CONTROL_VERSION }];
    const done = (checks: CheckOutcome[]): CachedResult => ({ tools, metrics: {}, checks, outputs: [] });
    switch (kind) {
      case "verify.electrical": return done(checkElectrical(rev.design));
      case "verify.requirements": {
        const g = await text("verify.geometry", "geometry-checks.json");
        return done(checkRequirements(rev.design, g ? measured(JSON.parse(g)) : null));
      }
      case "verify.consistency": {
        const g = await text("cad.enclosure", "geometry.json");
        const [netlist, placementCsv, bomCsv, configHeader] = await Promise.all([text("eda.schematic", "netlist.net"), text("eda.fab", "placement.csv"), text("eda.schematic", "bom.csv"), text("fw.build", "config.h")]);
        return done(checkConsistency(rev.design, { netlist, placementCsv, bomCsv, configHeader, ...(g ? { geometry: JSON.parse(g) } : {}) }));
      }
      case "package": {
        const files: { path: string; bytes: Uint8Array }[] = [];
        for (const [node, list] of Object.entries(up)) for (const a of list) files.push({ path: `${folder(node)}/${a.name}`, bytes: await this.store.get(a.sha256) });
        const zip = buildPackage(rev.design, rev.hash, files);
        const sha = await this.store.put(zip);
        return { tools: [{ name: "matterwright-package", version: CONTROL_VERSION }], metrics: { files: files.length }, checks: [], outputs: [{ name: "engineering-package.zip", kind: "engineering-package", mediaType: "application/zip", sha256: sha, size: zip.length }] };
      }
      default: throw new Error(`no control handler for ${kind}`);
    }
  }

  async cancel(revisionId: string): Promise<void> {
    const rows = await this.db.query<NodeRow>("select * from nodes where revision_id = $1 and status in ('waiting','queued','running')", [revisionId]);
    await this.db.query("update revisions set build_state = 'cancelled' where id = $1 and build_state = 'active'", [revisionId]);
    await this.db.query("update nodes set status = 'cancelled', finished_at = now(), progress = null where revision_id = $1 and status in ('waiting','queued','running')", [revisionId]);
    for (const n of rows) { const e = nodeOf(n.kind).engine; if (n.engine_job_id && e !== "control") await this.spool.cancel(e, n.engine_job_id); }
  }
  /** Resume a cancelled or failed build. Finished steps are kept. */
  async resume(revisionId: string): Promise<void> {
    await this.db.query("update nodes set status = 'waiting', attempts = 0, error = null, engine_job_id = null, input_key = null, progress = null, started_at = null, finished_at = null where revision_id = $1 and status in ('failed','blocked','cancelled')", [revisionId]);
    await this.db.query("update revisions set build_state = 'active' where id = $1", [revisionId]);
  }

  /** Removes engine results that no step will ever collect, such as those of cancelled builds and deleted projects. */
  async sweep(): Promise<number> {
    let n = 0;
    for (const e of ["eda", "cad", "firmware"] as const) {
      const old = await this.spool.finishedBefore(e, Date.now() - 3_600_000);
      if (!old.length) continue;
      const live = new Set((await this.db.query("select engine_job_id from nodes where engine_job_id = any($1) and status in ('queued','running')", [old])).map((r) => r.engine_job_id as string));
      for (const id of old) if (!live.has(id)) { await this.spool.discard(e, id); n++; }
    }
    return n;
  }

  async health(): Promise<Record<RemoteEngine, { alive: boolean; version: string | null }>> {
    const one = async (e: RemoteEngine) => { const x = await this.spool.engine(e); return { alive: x?.alive ?? false, version: x?.version ?? null }; };
    return { eda: await one("eda"), cad: await one("cad"), firmware: await one("firmware") };
  }
}

const folder = (node: string) => ({ "eda.schematic": "electronics/schematic", "eda.pcb": "electronics/board", "eda.fab": "electronics/fabrication", "cad.enclosure": "enclosure", "fw.build": "firmware" })[node] ?? node;

/** The outside size the independent geometry checks measured on the exported solids. */
export function measured(report: unknown): { widthMm: number; depthMm: number; heightMm: number } | null {
  const o = (report as { outerMm?: Record<string, unknown> } | null)?.outerMm;
  return o && [o.widthMm, o.depthMm, o.heightMm].every((v) => typeof v === "number" && v > 0) ? (o as { widthMm: number; depthMm: number; heightMm: number }) : null;
}

export function nodeView(n: Row): NodeView {
  const meta = nodeOf(n.kind);
  const t = (v: unknown) => (v ? new Date(v as string).getTime() : null);
  const a = t(n.started_at), b = t(n.finished_at);
  return { kind: n.kind, title: meta.title, owner: meta.owner, engine: meta.engine, status: n.status, reused: n.reused, inputKey: n.input_key, progress: n.progress ?? null, attempts: n.attempts, durationMs: a && b ? Math.max(0, b - a) : null, tools: n.tools ?? [], error: n.error ?? null };
}
export const designHash = (d: Design): string => hashOf(d);
