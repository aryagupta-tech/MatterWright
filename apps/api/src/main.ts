import { serve } from "@hono/node-server";
import { loadConfig } from "./config.ts";
import { connect, migrate, type Db } from "./db.ts";
import { log } from "./orchestrator.ts";
import { wire } from "./services.ts";

const config = loadConfig();
const db: Db = connect(config.databaseUrl);
for (let i = 0; ; i++) {
  try { await db.query("select 1"); break; } catch (e) { if (i > 60) throw e; await new Promise((r) => setTimeout(r, 1000)); }
}
const applied = await migrate(db);
const s = wire(config, db);
await s.store.ready();
// Requests that were being read when the process stopped are read again; cached model answers are not paid for twice.
for (const p of await db.query("select id from projects where stage = 'compiling'")) void s.projects.compile(p.id);
// A reply that was cut off by a crash must not block the retry it exists for.
await db.query("delete from idempotency where status = 0 or body like '%\"key\":\"mwk\\_%'");
const tidy = async () => {
  await db.query("delete from idempotency where created_at < now() - interval '24 hours'");
  await db.query("delete from sessions where expires_at < now()");
  const swept = await s.orch.sweep();
  if (swept) log("spool_swept", { swept });
};
const tidying = setInterval(() => void tidy().catch((e) => log("tidy_failed", { message: (e as Error).message }, "error")), 3_600_000);
tidying.unref();
void tidy().catch((e) => log("tidy_failed", { message: (e as Error).message }, "error"));
s.orch.start();
const server = serve({ fetch: s.app.fetch, port: config.port, hostname: "0.0.0.0" });
// Slow or unfinished uploads are dropped. Open event streams are replies, so this does not touch them.
(server as import("node:http").Server).requestTimeout = 60_000;
// Longer than the studio keeps an idle connection, so it is never closed under a request.
(server as import("node:http").Server).keepAliveTimeout = 75_000;
log("api_ready", { port: config.port, ai: s.ai.live ? "live" : "offline", migrations: applied, parts: s.catalog.size });

let stopping = false;
const stop = async () => {
  if (stopping) return;
  stopping = true;
  log("api_stopping");
  setTimeout(() => process.exit(0), 8000).unref();
  server.close();
  await s.orch.stop();
  await Promise.allSettled([...s.projects.background]);
  await db.close();
  process.exit(0);
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
