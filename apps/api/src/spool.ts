import { lstat, mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { ENGINE_PROTOCOL, EngineResult, type EngineName, type EngineRequest } from "@matterwright/ir";
import { sha256 } from "./store.ts";

export type RemoteEngine = Exclude<EngineName, "control">;
export interface StagedFile { name: string; bytes: Uint8Array }
export type JobState = { state: "waiting" } | { state: "running"; pct: number; message: string } | { state: "done" } | { state: "lost" };
const MAX_TOTAL = 256 * 1024 * 1024;

/** Orchestrator side of the spool. Everything an engine writes is treated as hostile until validated here. */
export class Spool {
  private readonly root: string;
  constructor(root: string) { this.root = root; }
  private dir(e: RemoteEngine, ...p: string[]) { return join(this.root, e, ...p); }

  /** Identity of the running engine, or null when it has not reported in recently. */
  async engine(e: RemoteEngine): Promise<{ version: string; alive: boolean } | null> {
    try {
      const info = JSON.parse(await readFile(this.dir(e, "engine.json"), "utf8")) as { version?: unknown };
      const beat = await stat(this.dir(e, "alive"));
      const busy = (await readdir(this.dir(e, "work"))).length > 0;
      return { version: String(info.version).slice(0, 80), alive: busy || Date.now() - beat.mtimeMs < 15_000 };
    } catch { return null; }
  }

  async submit(e: RemoteEngine, req: Omit<EngineRequest, "protocol" | "files">, files: StagedFile[]): Promise<void> {
    const tmp = this.dir(e, "tmp", `in-${req.jobId}`);
    await rm(tmp, { recursive: true, force: true });
    await mkdir(join(tmp, "files"), { recursive: true });
    for (const f of files) {
      const p = join(tmp, "files", f.name);
      await mkdir(dirname(p), { recursive: true });
      await writeFile(p, f.bytes);
    }
    const doc: EngineRequest = { ...req, protocol: ENGINE_PROTOCOL, files: files.map((f) => ({ name: f.name, sha256: sha256(f.bytes), size: f.bytes.length })) };
    await writeFile(join(tmp, "request.json"), JSON.stringify(doc));
    await mkdir(this.dir(e, "in"), { recursive: true });
    await rename(tmp, this.dir(e, "in", req.jobId));
  }

  async state(e: RemoteEngine, jobId: string): Promise<JobState> {
    const has = (d: string) => stat(this.dir(e, d, jobId)).then(() => true, () => false);
    if (await stat(this.dir(e, "out", jobId, "result.json")).then(() => true, () => false)) return { state: "done" };
    if (await has("work")) {
      const text = await readFile(this.dir(e, "work", jobId, "progress.jsonl"), "utf8").catch(() => "");
      try {
        const last = JSON.parse(text.trim().split("\n").at(-1) || "{}") as { pct?: number; message?: string };
        return { state: "running", pct: Math.min(100, Math.max(0, Number(last.pct) || 0)), message: String(last.message ?? "").slice(0, 120) };
      } catch { return { state: "running", pct: 0, message: "" }; }
    }
    if (await has("in")) return { state: "waiting" };
    // Renames are atomic but we look in sequence, so look for the result once more before calling it lost.
    return (await has("out")) ? { state: "done" } : { state: "lost" };
  }

  async collect(e: RemoteEngine, jobId: string): Promise<{ result: EngineResult; files: Map<string, Uint8Array> }> {
    const base = this.dir(e, "out", jobId);
    const info = await lstat(join(base, "result.json"));
    if (!info.isFile() || info.size > 8 * 1024 * 1024) throw new Error("engine result is not a reasonable file");
    const result = EngineResult.parse(JSON.parse(await readFile(join(base, "result.json"), "utf8")));
    if (result.jobId !== jobId) throw new Error("engine result is for another job");
    if (result.outputs.reduce((s, o) => s + o.size, 0) > MAX_TOTAL) throw new Error("engine outputs are too large");
    const files = new Map<string, Uint8Array>();
    const root = resolve(base, "files") + sep;
    for (const o of result.outputs) {
      const p = resolve(base, "files", o.name);
      if (!p.startsWith(root)) throw new Error("engine output escapes its folder");
      // Refuse links at every level, so an engine cannot make the orchestrator read its own files.
      for (let q = p; q.length >= root.length; q = dirname(q)) if ((await lstat(q)).isSymbolicLink()) throw new Error("engine output is a link");
      const s = await lstat(p);
      if (!s.isFile() || s.size !== o.size) throw new Error(`engine output ${o.name} does not match its declaration`);
      const bytes = await readFile(p);
      if (sha256(bytes) !== o.sha256) throw new Error(`engine output ${o.name} failed its hash check`);
      files.set(o.name, bytes);
    }
    return { result, files };
  }
  async discard(e: RemoteEngine, jobId: string): Promise<void> { await rm(this.dir(e, "out", jobId), { recursive: true, force: true }); }
  /** Job ids whose results have been lying there since before a time. */
  async finishedBefore(e: RemoteEngine, ms: number): Promise<string[]> {
    const names = (await readdir(this.dir(e, "out")).catch(() => [] as string[])).filter((n) => /^[a-z0-9-]{8,64}$/.test(n));
    const old = await Promise.all(names.map(async (n) => ((await stat(this.dir(e, "out", n)).catch(() => null))?.mtimeMs ?? Infinity) < ms));
    return names.filter((_, i) => old[i]);
  }
  async cancel(e: RemoteEngine, jobId: string): Promise<void> {
    await rm(this.dir(e, "in", jobId), { recursive: true, force: true });
    if (await stat(this.dir(e, "work", jobId)).then(() => true, () => false)) await writeFile(this.dir(e, "cancel", jobId), "");
  }
}
