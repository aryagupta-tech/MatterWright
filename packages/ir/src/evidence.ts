import { z } from "zod";

export const CheckResult = z.enum(["PASS", "FAIL", "NOT_RUN", "UNSUPPORTED", "REVIEW_REQUIRED"]);
export type CheckResult = z.infer<typeof CheckResult>;

/** How a number was obtained. Release gates treat these very differently. */
export const EvidenceMethod = z.enum([
  "static-analysis", "geometry-kernel", "eda-rule-check", "circuit-simulation", "firmware-emulation", "unit-test", "physical-measurement", "human-review",
]);
export type EvidenceMethod = z.infer<typeof EvidenceMethod>;

/** What an engine or the verifier emits for a single check. */
export const CheckOutcome = z.object({
  checkId: z.string().describe("Stable ID, e.g. pcb.drc, mech.interference"),
  title: z.string(),
  result: CheckResult,
  method: EvidenceMethod,
  measurements: z
    .array(z.object({ name: z.string(), value: z.number(), unit: z.string(), op: z.enum(["<=", ">=", "=="]).optional(), threshold: z.number().optional() }))
    .default([]),
  explanation: z.string().describe("Plain language: what was checked and what was found"),
  findings: z.array(z.object({ message: z.string(), severity: z.enum(["error", "warning", "info"]), refs: z.array(z.string()).default([]), at: z.object({ x: z.number(), y: z.number() }).optional() })).default([]),
  assumptions: z.array(z.string()).default([]),
  limitations: z.array(z.string()).default([]),
  evidenceFiles: z.array(z.string()).default([]).describe("Names of output files that back this result"),
  suggestion: z.string().optional(),
});
export type CheckOutcome = z.infer<typeof CheckOutcome>;

/** A stored, immutable evidence record. */
export const EvidenceRecord = CheckOutcome.extend({
  id: z.string(),
  revisionId: z.string(),
  revisionHash: z.string(),
  /** Hash of everything the check consumed. Evidence is current only while this matches the plan. */
  inputKey: z.string(),
  tool: z.object({ name: z.string(), version: z.string() }),
  requirementIds: z.array(z.string()),
  artifactHashes: z.array(z.string()),
  ruleProfile: z.string().optional(),
  origin: z.enum(["live", "synthetic"]).describe("'synthetic' marks fixtures and demo adapters; it can never satisfy a gate"),
  createdAt: z.string(),
});
export type EvidenceRecord = z.infer<typeof EvidenceRecord>;

export const ReleaseLevel = z.enum(["DRAFT", "DESIGN_CHECKED", "PROTOTYPE_APPROVED", "PHYSICALLY_TESTED", "PRODUCTION_RELEASED"]);
export type ReleaseLevel = z.infer<typeof ReleaseLevel>;
