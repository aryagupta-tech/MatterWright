import type { Design, EvidenceRecord, GateView } from "@matterwright/ir";

export const fileSlug = (name: string): string => name.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "device";

const RESULT = { PASS: "Passed", FAIL: "Failed", NOT_RUN: "Not run", REVIEW_REQUIRED: "Needs a person to review", UNSUPPORTED: "Cannot be checked with the current tools" } as const;
const line = (s: string) => s.replace(/\s+/g, " ").trim();
const number = (n: number) => String(Math.round(n * 1000) / 1000);

/** Written from the stored evidence only. It adds no judgement of its own. */
export function checkReport(d: Design, hash: string, version: number, evidence: EvidenceRecord[], gate: GateView): string {
  const latest = [...new Map(evidence.map((e) => [e.checkId, e])).values()].sort((a, b) => (a.checkId < b.checkId ? -1 : 1));
  const count = (Object.keys(RESULT) as (keyof typeof RESULT)[]).map((r) => [RESULT[r], latest.filter((e) => e.result === r).length] as const).filter(([, n]) => n);
  return `# Check report: ${line(d.product.name)}

Version ${version}, design revision \`${hash}\`. Release level: ${gate.level.toLowerCase().replaceAll("_", " ")}.

${count.map(([name, n]) => `- ${name}: ${n}`).join("\n") || "No check has finished yet."}

These are computer checks of the design files. No physical device was tested.
${gate.blockers.length ? `\n## Still open\n\n${gate.blockers.map((b) => `- ${line(b.message)}`).join("\n")}\n` : ""}
${latest.map((e) => [
    `## ${line(e.title)}`,
    `**${RESULT[e.result]}**${e.origin === "synthetic" ? " (synthetic example data)" : ""}. ${line(e.explanation)}`,
    e.measurements.length ? `| Measured | Value | Limit |\n| --- | --- | --- |\n${e.measurements.map((m) => `| ${line(m.name).replaceAll("|", "/")} | ${number(m.value)} ${m.unit} | ${m.threshold === undefined ? "" : `${m.op ?? ""} ${number(m.threshold)} ${m.unit}`.trim()} |`).join("\n")}` : "",
    e.findings.length ? e.findings.map((f) => `- ${line(f.message)}`).join("\n") : "",
    e.limitations.length ? `Limits of this check: ${e.limitations.map(line).join(" ")}` : "",
    `Check \`${e.checkId}\`, by ${line(e.tool.name)} ${line(e.tool.version)}, ${e.createdAt.slice(0, 10)}.`,
  ].filter(Boolean).join("\n\n")).join("\n\n")}
`;
}
