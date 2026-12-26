/** Test double for the engine containers. It speaks the real spool protocol; its content is made up and exists only inside tests. */
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { mandatoryChecks } from "@matterwright/verify";
import type { CheckOutcome, Design } from "@matterwright/ir";

const sha = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");
type Engine = "eda" | "cad" | "firmware";
export interface Job { engine: Engine; kind: string; id: string; design: Design; files: string[] }

export class FakeEngines {
  readonly root: string;
  readonly jobs: Job[] = [];
  /** Per-node override: return a partial result, "hang" to never finish, or "vanish" to lose the job. */
  behave: (job: Job) => Record<string, unknown> | "hang" | "vanish" | undefined = () => undefined;
  constructor(root: string) { this.root = root; }
  async start(version = "fake@1") {
    for (const e of ["eda", "cad", "firmware"]) {
      for (const d of ["in", "work", "out", "cancel", "tmp"]) await mkdir(join(this.root, e, d), { recursive: true });
      await writeFile(join(this.root, e, "engine.json"), JSON.stringify({ version })); await writeFile(join(this.root, e, "alive"), "");
    }
  }
  async step() {
    for (const engine of ["eda", "cad", "firmware"] as Engine[]) for (const id of await readdir(join(this.root, engine, "in"))) {
      const base = join(this.root, engine), dir = join(base, "in", id);
      const req = JSON.parse(await readFile(join(dir, "request.json"), "utf8"));
      const design = JSON.parse(await readFile(join(dir, "files/design.json"), "utf8")) as Design;
      const job: Job = { engine, kind: req.kind, id, design, files: req.files.map((f: { name: string }) => f.name) };
      this.jobs.push(job);
      const how = this.behave(job);
      if (how === "vanish") { await rm(dir, { recursive: true }); continue; }
      await rename(dir, join(base, "work", id));
      if (how === "hang") continue;
      const out = join(base, "tmp", `out-${id}`), outputs = [];
      for (const [name, text] of Object.entries(contents(req.kind, design))) {
        const p = join(out, "files", name);
        await mkdir(dirname(p), { recursive: true }); await writeFile(p, text);
        outputs.push({ name, kind: "test", mediaType: "text/plain", sha256: sha(text), size: Buffer.byteLength(text) });
      }
      const result = { protocol: "mw-engine/1", jobId: id, status: "succeeded", tools: [{ name: "fake", version: "1" }], outputs, metrics: {}, checks: checks(req.kind, design), startedAt: "t", finishedAt: "t", logTail: "", ...how };
      await mkdir(out, { recursive: true });
      await writeFile(join(out, "result.json"), JSON.stringify(result));
      await rename(out, join(base, "out", id)); await rm(join(base, "work", id), { recursive: true });
    }
  }
}
export const outcome = (checkId: string, result: CheckOutcome["result"] = "PASS", over: Partial<CheckOutcome> = {}): CheckOutcome => ({ checkId, title: checkId, result, method: "static-analysis", measurements: [], explanation: "from the test double", findings: [], assumptions: [], limitations: [], evidenceFiles: [], ...over });
const checks = (kind: string, d: Design) => mandatoryChecks(d).filter((m) => m.node === kind).map((m) => outcome(m.checkId));

function contents(kind: string, d: Design): Record<string, string> {
  switch (kind) {
    case "eda.schematic": return {
      "netlist.net": `(export (components ${d.components.map((c) => `(comp (ref "${c.ref}"))`).join("")}) (nets ${d.nets.map((n, i) => `(net (code "${i}") (name "/${n.name}") ${n.pins.map((p) => `(node (ref "${p.ref}") (pin "${p.pin}"))`).join("")})`).join("")}))`,
      "bom.csv": "ref\n", "board.kicad_sch": sha(JSON.stringify([d.nets, d.components])),
    };
    case "eda.pcb": return { "board.kicad_pcb": sha(JSON.stringify([d.board, d.nets])) };
    case "eda.fab": return { "placement.csv": `Ref,Val\n${d.components.map((c) => `${c.ref},x`).join("\n")}\n` };
    case "cad.enclosure": return { "geometry.json": JSON.stringify({ parts: d.components.map((c) => c.ref), wall: d.mechanical.wallMm }) };
    case "verify.geometry": return { "geometry-checks.json": JSON.stringify({ outerMm: { widthMm: d.board.widthMm + 8, depthMm: d.board.heightMm + 8, heightMm: 25 } }) };
    case "fw.build": return { "config.h": `// ${sha(JSON.stringify(d.firmware))}\n${d.firmware.pins.map((p) => `#define P${p.gpio} ${p.gpio}`).join("\n")}`, "firmware.uf2": sha(JSON.stringify(d.firmware)) };
    default: return {};
  }
}
