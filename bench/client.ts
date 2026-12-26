import type { ProjectView, RevisionView } from "@matterwright/ir";

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Minimal HTTP client for a running stack. Used by the benchmark and by the end-to-end checks. */
export class Api {
  readonly base: string;
  private cookie = "";
  constructor(base = process.env.MW_URL ?? "http://127.0.0.1:8787") { this.base = `${base}/api/v1`; }

  async raw(method: string, path: string, body?: unknown): Promise<Response> {
    const headers: Record<string, string> = {};
    if (this.cookie) headers.cookie = this.cookie;
    if (body !== undefined) headers["content-type"] = "application/json";
    const r = await fetch(this.base + path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const set = r.headers.get("set-cookie");
    if (set) this.cookie = set.split(";")[0]!;
    return r;
  }
  async call<T = any>(method: string, path: string, body?: unknown): Promise<T> {
    const r = await this.raw(method, path, body), text = await r.text(), json = text ? JSON.parse(text) : null;
    if (!r.ok) throw Object.assign(new Error(`${method} ${path}: ${r.status} ${json?.error?.message ?? ""}`), { status: r.status, body: json });
    return json as T;
  }
  guest(): Promise<unknown> { return this.call("POST", "/auth/guest"); }

  private async until<T>(get: () => Promise<T>, done: (v: T) => boolean, maxS: number): Promise<T> {
    const end = Date.now() + maxS * 1000;
    for (;;) {
      const v = await get();
      if (done(v) || Date.now() > end) return v;
      await pause(700);
    }
  }
  async request(text: string, language?: string): Promise<ProjectView> {
    let p: ProjectView;
    // The API limits how fast projects are made. Waiting is what a polite client does.
    for (;;) {
      try { p = await this.call<ProjectView>("POST", "/projects", { text, ...(language ? { language } : {}) }); break; }
      catch (e) { if ((e as { status?: number }).status !== 429) throw e; await pause(20_000); }
    }
    return this.until(() => this.call<ProjectView>("GET", `/projects/${p.id}`), (v) => v.stage !== "compiling", 90);
  }
  finished(id: string, maxS = 900): Promise<RevisionView> {
    return this.until(() => this.call<RevisionView>("GET", `/revisions/${id}`), (v) => v.status !== "building", maxS);
  }
}

export function report(r: RevisionView): string {
  const time = (ms: number | null) => (ms === null ? "" : `${(ms / 1000).toFixed(1)}s`);
  const passed = r.evidence.filter((e) => e.result === "PASS").length;
  return [
    `revision ${r.number} ${r.hash.slice(0, 12)} ${r.level} (${passed} checks passed)`,
    ...r.nodes.map((n) => `  ${n.status.padEnd(9)} ${n.kind.padEnd(20)} ${n.reused ? "reused" : time(n.durationMs)} ${n.error ? `[${n.error.code}] ${n.error.message}` : ""}`),
    ...r.evidence.filter((e) => e.result !== "PASS").map((e) => `  ${e.result} ${e.checkId}: ${e.explanation.slice(0, 300)}`),
    ...r.gate.blockers.map((b) => `  blocker ${b.code}: ${b.message.slice(0, 260)}`),
  ].join("\n");
}
