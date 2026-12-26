/**
 * Held-out benchmark against a running stack. One request at a time, and the first answer counts.
 * Only a network outage between this machine and Sarvam is tried again, and each time is reported.
 *   node bench/run.ts            everything, writes bench/results/requests.json and .md
 *   node bench/run.ts em sd1     only ids starting with these
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { Design, ProjectView, RevisionView } from "@matterwright/ir";
import { Api } from "./client.ts";

interface Case { id: string; group: string; text: string; language?: string; expect: "build" | "infeasible" | "honest" | "ask" | "reject"; counts?: Partial<Record<"buttons" | "encoders" | "display" | "leds" | "sensor", number>> }
interface Result { id: string; group: string; expect: string; ok: boolean; outcome: string; detail: string; readS: number; totalS: number; checks: number; costUsd: number | null }
const { requests } = JSON.parse(readFileSync(new URL("./requests.json", import.meta.url), "utf8")) as { requests: Case[] };
const only = process.argv.slice(2), cases = requests.filter((c) => !only.length || only.some((o) => c.id.startsWith(o)));

const api = new Api();
await api.call("POST", "/auth/signup", { email: `bench-${Date.now()}@example.com`, password: `bench ${Math.random()} ${Date.now()}`, name: "Benchmark" });
const count = (d: Design) => { const n = (c: string) => d.components.filter((x) => d.parts[x.partId]!.category === c).length; return { buttons: n("switch"), encoders: n("encoder"), display: n("display"), leds: n("led"), sensor: n("sensor") }; };
const said = (p: ProjectView) => [p.stageDetail, ...(p.spec?.unsupported ?? []).map((u) => u.message), ...(p.spec?.conflicts ?? []).map((c) => c.message), ...p.questions.map((q) => q.question)].filter(Boolean).join(" | ");

let outages = 0;
async function run(c: Case): Promise<Result> {
  let t = Date.now();
  const s = () => Math.round((Date.now() - t) / 100) / 10;
  let p = await api.request(c.text, c.language);
  while (/could not be reached|did not answer/i.test(p.stageDetail ?? "") && outages < 20) { outages++; await new Promise((r) => setTimeout(r, 10_000)); t = Date.now(); p = await api.request(c.text, c.language); }
  const readS = s(), best = p.candidates.find((k) => k.recommended && k.feasible) ?? p.candidates.find((k) => k.feasible);
  const base = { id: c.id, group: c.group, expect: c.expect, readS, checks: 0, costUsd: null };
  const end = (ok: boolean, outcome: string, detail = said(p)) => ({ ...base, ok, outcome, detail: detail.slice(0, 400), totalS: s() });
  if (c.expect === "reject") return end(p.stage === "rejected", p.stage);
  if (c.expect === "ask") return end(p.stage === "clarifying" && p.questions.length > 0, p.stage);
  if (c.expect === "infeasible") return end(p.stage === "choosing" && !best, best ? "offered a design" : p.stage, p.candidates[0]?.problems.join("; ") || said(p));
  // Outside the parts we have: refusing, asking, or building less are all fine, as long as the gap is stated.
  if (c.expect === "honest") return end(p.stage === "rejected" || p.stage === "clarifying" || !best || (p.spec?.unsupported.length ?? 0) + (p.spec?.conflicts.length ?? 0) > 0, p.stage);
  if (!best) return end(false, p.stage);
  const r = await api.finished((await api.call<RevisionView>("POST", `/projects/${p.id}/candidates/${best.id}/select`)).id);
  const got = count(r.design), wrong = Object.entries(c.counts ?? {}).filter(([k, v]) => got[k as keyof typeof got] !== v).map(([k, v]) => `${k}: wanted ${v}, got ${got[k as keyof typeof got]}`);
  const blocked = r.level === "DESIGN_CHECKED" ? [] : r.gate.blockers.map((b) => b.message);
  return { ...base, ok: !wrong.length && !blocked.length, outcome: wrong.length ? "wrong controls" : blocked.length ? "checks failed" : "design checked", detail: [...wrong, ...blocked].join("; ").slice(0, 400), totalS: s(), checks: r.evidence.filter((e) => e.result === "PASS").length, costUsd: r.design.manufacturing.costModel.unitUsd };
}

const results: Result[] = [];
for (const c of cases) {
  const r = await run(c).catch((e: Error): Result => ({ id: c.id, group: c.group, expect: c.expect, ok: false, outcome: "error", detail: e.message, readS: 0, totalS: 0, checks: 0, costUsd: null }));
  results.push(r);
  console.log(`${r.ok ? "ok  " : "MISS"} ${r.id.padEnd(4)} ${r.outcome.padEnd(15)} ${String(r.totalS).padStart(5)} s  ${r.detail.slice(0, 200)}`);
}
const usage = await api.call<{ byService: { service: string; model: string; calls: number; cost_inr: number | string }[] }>("GET", "/usage");
const inr = usage.byService.reduce((a, u) => a + Number(u.cost_inr), 0), good = results.filter((r) => r.ok).length;
console.log(`${good} of ${results.length} as expected, ${outages} network outages waited out, INR ${inr.toFixed(3)} of AI`);
if (!only.length) {
  mkdirSync(new URL("./results", import.meta.url), { recursive: true });
  const built = results.filter((r) => r.expect === "build" && r.outcome === "design checked").map((r) => r.totalS).sort((a, b) => a - b);
  const groups = [...new Set(results.map((r) => r.group))].map((g) => { const x = results.filter((r) => r.group === g); return `| ${g} | ${x.filter((r) => r.ok).length} of ${x.length} |`; });
  const ran = new Date().toISOString();
  writeFileSync(new URL("./results/requests.json", import.meta.url), JSON.stringify({ ran, networkOutages: outages, aiCostInr: Math.round(inr * 1000) / 1000, usage: usage.byService, results }, null, 1));
  writeFileSync(new URL("./results/requests.md", import.meta.url), `# Request benchmark\n\nRun ${ran.slice(0, 16).replace("T", " ")} UTC. ${good} of ${results.length} ended as expected.${outages ? ` The network to Sarvam dropped ${outages} times; those requests were sent again.` : ""} AI cost for the whole run: ₹${inr.toFixed(2)}.${built.length ? ` Median time from sentence to checked design: ${built[built.length >> 1]} s.` : ""} These requests were written before the system had seen them. The first full run got 23 of 31 ([first-full-run.md](first-full-run.md)), and its misses were then fixed, so later runs show progress on known requests and not a score on unseen ones. AI answers that have not changed come from the cache, which lowers the cost and time of repeated runs.\n\n| Group | As expected |\n| --- | --- |\n${groups.join("\n")}\n\n| Id | Expected | What happened | Time | Notes |\n| --- | --- | --- | --- | --- |\n${results.map((r) => `| ${r.id} | ${r.expect} | ${r.ok ? "" : "**Miss:** "}${r.outcome} | ${r.totalS} s | ${r.detail.replaceAll("|", "/").replaceAll("\n", " ")} |`).join("\n")}\n`);
}
