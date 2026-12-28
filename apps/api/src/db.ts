import { readFileSync } from "node:fs";
import pg from "pg";

export type Row = Record<string, any>;
export interface Db {
  query<T extends Row = Row>(text: string, params?: unknown[]): Promise<T[]>;
  tx<T>(fn: (db: Db) => Promise<T>): Promise<T>;
  /** Runs a script of several statements without parameters. */
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

pg.types.setTypeParser(1700, Number); // numeric
pg.types.setTypeParser(20, Number); // bigint; all of ours are far below 2^53
pg.types.setTypeParser(1184, (v) => new Date(v).toISOString()); // timestamptz

export function connect(url: string): Db {
  const pool = new pg.Pool({ connectionString: url, max: 8, idleTimeoutMillis: 30_000 });
  pool.on("error", (e) => console.error(JSON.stringify({ level: "error", event: "db_idle_client", message: e.message })));
  const wrap = (c: pg.Pool | pg.PoolClient, inTx: boolean): Db => ({
    query: async (text, params) => (await c.query(text, params as unknown[])).rows,
    exec: async (sql) => void (await c.query(sql)),
    tx: async (fn) => {
      if (inTx) return fn(wrap(c, true));
      const client = await pool.connect();
      try {
        await client.query("begin");
        const out = await fn(wrap(client, true));
        await client.query("commit");
        return out;
      } catch (e) {
        await client.query("rollback").catch(() => {});
        throw e;
      } finally { client.release(); }
    },
    close: () => pool.end(),
  });
  return wrap(pool, false);
}

const MIGRATIONS = [{ id: "001-initial", file: "./schema.sql" }, { id: "002-reviewer", file: "./reviewer.sql" }, { id: "003-lab", file: "./lab.sql" }];

export async function migrate(db: Db): Promise<string[]> {
  const applied: string[] = [];
  await db.exec("create table if not exists migrations (id text primary key, applied_at timestamptz not null default now())");
  for (const m of MIGRATIONS) {
    await db.tx(async (t) => {
      await t.exec("lock table migrations in exclusive mode");
      if ((await t.query("select 1 from migrations where id = $1", [m.id])).length) return;
      await t.exec(readFileSync(new URL(m.file, import.meta.url), "utf8"));
      await t.query("insert into migrations (id) values ($1)", [m.id]);
      applied.push(m.id);
    });
  }
  return applied;
}
