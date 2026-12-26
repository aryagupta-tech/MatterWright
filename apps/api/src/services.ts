import { SarvamGateway } from "@matterwright/ai";
import { loadCatalog } from "@matterwright/catalog";
import type { Part } from "@matterwright/ir";
import { createApp } from "./app.ts";
import type { Config } from "./config.ts";
import type { Db } from "./db.ts";
import { Orchestrator } from "./orchestrator.ts";
import { Projects } from "./projects.ts";
import { Spool } from "./spool.ts";
import { openStore, type BlobStore } from "./store.ts";

export function wire(config: Config, db: Db, over: { store?: BlobStore; catalog?: Map<string, Part>; fetch?: typeof fetch } = {}) {
  const store = over.store ?? openStore(config.store);
  const catalog = over.catalog ?? loadCatalog();
  const ai = new SarvamGateway({
    apiKey: config.sarvamKey,
    ...(over.fetch ? { fetch: over.fetch } : {}),
    hooks: {
      cacheGet: async (key) => (await db.query("select value from ai_cache where key = $1", [key]))[0]?.value,
      cacheSet: async (key, service, value) => void (await db.query("insert into ai_cache (key, service, value) values ($1,$2,$3) on conflict do nothing", [key, service, JSON.stringify(value)])),
      record: async (r, s) => void (await db.query("insert into ai_calls (org_id, project_id, service, model, cost_inr, cached, ok, latency_ms, units, request_id, error) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)", [s.orgId, s.projectId ?? null, r.service, r.model, Math.max(0, r.costInr), r.cached, r.ok, r.latencyMs, JSON.stringify(r.units), r.requestId, r.error ?? null])),
      remainingInr: async (s, held) => {
        const r = (await db.query("select o.ai_budget_inr - coalesce((select sum(cost_inr) from ai_calls where org_id = o.id), 0) as left from orgs o where o.id = $1", [s.orgId]))[0]; if (!r) return 0;
        const left = Number(r.left) - held.org;
        if (config.aiDailyInr === null) return left;
        const day = Number((await db.query("select coalesce(sum(cost_inr), 0) as spent from ai_calls where created_at > now() - interval '24 hours'"))[0]!.spent);
        return Math.min(left, config.aiDailyInr - day - held.all);
      },
    },
  });
  const orch = new Orchestrator(db, store, new Spool(config.spoolRoot));
  const projects = new Projects(db, orch, ai, catalog);
  return { app: createApp({ config, db, store, orch, ai, catalog, projects }), db, store, orch, ai, catalog, projects };
}
