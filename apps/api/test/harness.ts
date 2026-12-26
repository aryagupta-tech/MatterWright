import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite, types } from "@electric-sql/pglite";
import type { Part, ProjectView, RevisionView } from "@matterwright/ir";
import type { Config } from "../src/config.ts";
import { migrate, type Db } from "../src/db.ts";
import { Orchestrator } from "../src/orchestrator.ts";
import { Projects } from "../src/projects.ts";
import { wire } from "../src/services.ts";
import { Spool } from "../src/spool.ts";
import { testCatalog } from "../../../packages/engine/test/catalog.ts";
import { FakeEngines } from "./fake-engine.ts";

function pglite(): Db {
  const pg = new PGlite({ parsers: { [types.NUMERIC]: Number, [types.INT8]: Number, [types.TIMESTAMPTZ]: (v: string) => new Date(v).toISOString() } });
  type Q = { query: (t: string, p?: unknown[]) => Promise<{ rows: unknown[] }>; exec: (s: string) => Promise<unknown> };
  // PGlite wants JSON parameters as values, node-postgres as text; both see the same SQL.
  const over = (q: Q, tx: Db["tx"]): Db => ({ query: async (t, p) => (await q.query(t, p)).rows as never, exec: async (s) => void (await q.exec(s)), tx, close: async () => { await pg.close(); } });
  const nested = (q: Q): Db => { const d: Db = over(q, (fn) => fn(d)); return d; };
  return over(pg as unknown as Q, (fn) => pg.transaction((t) => fn(nested(t as unknown as Q))) as never);
}

export async function boot(over: { fetch?: typeof fetch; key?: string; catalog?: Map<string, Part> } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "mw-api-"));
  const config: Config = { port: 0, databaseUrl: "", spoolRoot: join(dir, "spool"), store: { kind: "fs", dir: join(dir, "store") }, sarvamKey: over.key ?? null, aiDailyInr: null, cookieSecure: false, trustProxy: false, guestDays: 7, allowedOrigins: ["http://localhost:3000"] };
  const db = pglite();
  await migrate(db);
  const s = wire(config, db, { catalog: over.catalog ?? testCatalog(), ...(over.fetch ? { fetch: over.fetch } : {}) });
  await s.store.ready();
  const engines = new FakeEngines(config.spoolRoot);
  await engines.start();
  const box = { ...s, db, engines, dir, config };
  return {
    ...box,
    /** A second API process taking over after the first one died. */
    replace() { const orch = new Orchestrator(db, s.store, new Spool(config.spoolRoot)); return { orch, projects: new Projects(db, orch, s.ai, s.catalog) }; },
    async settle(orch = s.orch, max = 60) { for (let i = 0; i < max; i++) { await orch.tick(); await engines.step(); if (!(await db.query("select 1 from revisions where build_state = 'active'")).length) return; } },
    async close() { await Promise.allSettled([...s.projects.background]); await db.close(); await rm(dir, { recursive: true, force: true }); },
  };
}
export type Box = Awaited<ReturnType<typeof boot>>;

export class Client {
  cookie = "";
  readonly app: Box["app"]; readonly box: Box; key: string | null = null;
  constructor(box: Box) { this.box = box; this.app = box.app; }
  async call<T = any>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: T; res: Response }> {
    const text = body === undefined ? undefined : JSON.stringify(body);
    const res = await this.app.request(`/api/v1${path}`, { method, headers: { ...(this.key ? { authorization: `Bearer ${this.key}` } : this.cookie ? { cookie: this.cookie } : {}), ...(text ? { "content-type": "application/json", "content-length": String(Buffer.byteLength(text)) } : {}), ...headers }, ...(text ? { body: text } : {}) });
    const set = res.headers.get("set-cookie");
    if (set) this.cookie = set.split(";")[0]!;
    const isJson = res.headers.get("content-type")?.includes("json");
    return { status: res.status, body: (isJson ? await res.clone().json() : null) as T, res };
  }
  async signup(name: string) { const r = await this.call("POST", "/auth/signup", { email: `${name}@example.com`, password: "correct horse battery", name }); if (r.status !== 200) throw new Error(JSON.stringify(r.body)); return this; }
  async project(text = "I want a desk controller with four customizable buttons, a rotary knob and an OLED display. It should cost under $35."): Promise<ProjectView> {
    const p = (await this.call<ProjectView>("POST", "/projects", { text })).body;
    await Promise.allSettled([...this.box.projects.background]);
    return (await this.call<ProjectView>("GET", `/projects/${p.id}`)).body;
  }
  /** Request, options, chosen design and finished checks. */
  async built(text?: string): Promise<{ project: ProjectView; revision: RevisionView }> {
    const p = await this.project(text), c = p.candidates.find((x) => x.recommended) ?? p.candidates[0]!;
    const r = await this.call<RevisionView>("POST", `/projects/${p.id}/candidates/${c.id}/select`);
    if (r.status !== 201) throw new Error(JSON.stringify(r.body));
    await this.box.settle();
    return { project: (await this.call<ProjectView>("GET", `/projects/${p.id}`)).body, revision: (await this.call<RevisionView>("GET", `/revisions/${r.body.id}`)).body };
  }
  rev = async (id: string) => (await this.call<RevisionView>("GET", `/revisions/${id}`)).body;
}
