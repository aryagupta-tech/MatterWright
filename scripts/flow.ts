/** Runs one request through a live stack and prints what happened: node scripts/flow.ts "request" [candidate number] */
import type { RevisionView } from "@matterwright/ir";
import { Api, report } from "../bench/client.ts";

const REFERENCE = "I want a small USB-powered desk controller with four customizable buttons, a rotary knob and an OLED display. It should fit on my desk, have a minimalist enclosure and cost under $35.";
const api = new Api();
await api.guest();
const start = Date.now();
const p = await api.request(process.argv[2] ?? REFERENCE);
console.log(p.stage, p.stageDetail ?? "", `${Date.now() - start} ms`);
for (const c of p.candidates) console.log(`  ${c.id} ${c.name} feasible=${c.feasible} $${c.metrics.unitCostUsd} ${c.metrics.widthMm}x${c.metrics.depthMm} mm: ${c.parts.map((x) => x.partId).join(" ")} ${c.problems.join("; ")}`);
for (const q of p.questions) console.log(`  question: ${q.question}`);
const pick = p.candidates[Number(process.argv[3] ?? 1) - 1];
if (pick) {
  const r = await api.call<RevisionView>("POST", `/projects/${p.id}/candidates/${pick.id}/select`);
  console.log(`project ${p.id} revision ${r.id}`);
  console.log(report(await api.finished(r.id)));
  console.log(`${Math.round((Date.now() - start) / 1000)} s`);
}
