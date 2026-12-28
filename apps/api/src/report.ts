import type { EvidenceRecord, GateView } from "@matterwright/ir";
import { mandatoryChecks, type GateInput } from "@matterwright/verify";

export const fileSlug = (name: string): string => name.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "device";

const RESULT = { PASS: "Passed", FAIL: "Failed", NOT_RUN: "Not run", REVIEW_REQUIRED: "Needs a person to review", UNSUPPORTED: "Cannot be checked with the current tools" } as const;
const line = (s: string) => s.replace(/\s+/g, " ").trim();
const cell = (s: string) => line(s).replaceAll("|", "\\|");

/** Written from the stored evidence only. It adds no judgement of its own. */
export function checkReport(input: GateInput, version: number, gate: GateView): string {
  const { design: d, revisionHash: hash, currentKeys, evidence } = input;
  const required = new Map(mandatoryChecks(d).map((m) => [m.checkId, m.node]));
  const keys = new Set(Object.values(currentKeys).filter(Boolean));
  const current = new Map<string, EvidenceRecord>();
  const excluded: string[] = [];
  for (const e of evidence) {
    const node = required.get(e.checkId);
    const matches = e.revisionHash === hash && !!e.inputKey && (node ? currentKeys[node] === e.inputKey : keys.has(e.inputKey));
    if (!matches || e.origin !== "live") {
      excluded.push(`- \`${line(e.checkId)}\` (${e.origin === "synthetic" ? "synthetic example data" : "revision or inputs do not match"})`);
      continue;
    }
    const previous = current.get(e.checkId);
    if (!previous || previous.createdAt <= e.createdAt) current.set(e.checkId, e);
  }
  const latest = [...current.values()].sort((a, b) => (a.checkId < b.checkId ? -1 : 1));
  const count = (Object.keys(RESULT) as (keyof typeof RESULT)[]).map((r) => [RESULT[r], latest.filter((e) => e.result === r).length] as const).filter(([, n]) => n);
  return `# Check report: ${line(d.product.name)}

Version ${version}, design revision \`${hash}\`. Release level: ${gate.level.toLowerCase().replaceAll("_", " ")}.

${count.map(([name, n]) => `- ${name}: ${n}`).join("\n") || "No current digital check results are available."}

This report covers digital checks only. Physical measurements are recorded separately in the prototype test log.
${excluded.length ? `\n## Excluded from the counts\n\n${excluded.join("\n")}\n` : ""}
${gate.blockers.length ? `\n## Still open\n\n${gate.blockers.map((b) => `- ${line(b.message)}`).join("\n")}\n` : ""}
${latest.map((e) => [
    `## ${line(e.title)}`,
    `**${RESULT[e.result]}**. ${line(e.explanation)}`,
    e.measurements.length ? `| Measured | Value | Limit |\n| --- | --- | --- |\n${e.measurements.map((m) => `| ${cell(m.name)} | ${m.value} ${cell(m.unit)} | ${m.threshold === undefined ? "" : `${m.op ?? ""} ${m.threshold} ${cell(m.unit)}`.trim()} |`).join("\n")}` : "",
    e.findings.length ? e.findings.map((f) => `- ${line(f.message)}`).join("\n") : "",
    e.assumptions.length ? `Assumptions: ${e.assumptions.map(line).join(" ")}` : "",
    e.suggestion ? `Suggested change: ${line(e.suggestion)}` : "",
    e.limitations.length ? `Limits of this check: ${e.limitations.map(line).join(" ")}` : "",
    e.ruleProfile ? `Rule profile: ${line(e.ruleProfile)}.` : "",
    e.requirementIds.length ? `Requirements: ${e.requirementIds.map(line).join(", ")}.` : "",
    e.artifactHashes.length ? `Evidence SHA-256: ${e.artifactHashes.map((h) => `\`${h}\``).join(", ")}` : "",
    `Check \`${e.checkId}\`, ${e.method}, by ${line(e.tool.name)} ${line(e.tool.version)}, ${e.createdAt.slice(0, 10)}.`,
  ].filter(Boolean).join("\n\n")).join("\n\n")}
`;
}
