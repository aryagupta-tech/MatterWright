/** node main.ts <design.json> <firmware.uf2> <output folder> */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Design } from "@matterwright/ir";
import { verify } from "./checks.ts";

const [designFile, uf2File, out] = process.argv.slice(2) as [string, string, string];
const design = JSON.parse(readFileSync(designFile, "utf8")) as Design;
// Defaults the schema fills in, for a design that was not passed through it.
design.firmware.sensors ??= [];
design.firmware.leds ??= [];

const began = performance.now();
const report = verify(design, readFileSync(uf2File), (pct, message) => console.log(`progress ${pct} ${message}`));
const files = ["emulation-trace.json", ...report.screens.keys()];
writeFileSync(join(out, "emulation-trace.json"), JSON.stringify(report.trace, null, 1) + "\n");
for (const [name, png] of report.screens) writeFileSync(join(out, name), png);
writeFileSync(join(out, "results.json"), JSON.stringify({
  checks: report.checks, files,
  metrics: { ...report.metrics, wallSeconds: Number(((performance.now() - began) / 1000).toFixed(1)) },
  tools: [{ name: "rp2040js", version: "1.4.4" }, { name: "node", version: process.versions.node }],
}));
for (const c of report.checks) console.log(`${c.result.padEnd(8)} ${c.checkId}: ${c.explanation}`);
