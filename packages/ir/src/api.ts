import type { Design, Requirement } from "./design.ts";
import type { EvidenceRecord, ReleaseLevel } from "./evidence.ts";
import type { NodeKind } from "./graph.ts";
import type { Operation } from "./ops.ts";

/** Wire types of the /api/v1 surface. Shared by the API, the studio and tests. */
export type Role = "owner" | "engineer" | "reviewer" | "viewer";

export interface Me {
  user: { id: string; email: string | null; name: string; guest: boolean; qualifiedReviewer: boolean };
  org: { id: string; name: string; role: Role };
  ai: { mode: "live" | "offline"; spentInr: number; budgetInr: number };
}

export type ProjectStage = "compiling" | "clarifying" | "choosing" | "designing" | "ready" | "rejected" | "error";

export interface SpecView {
  title: string;
  summary: string;
  requirements: Requirement[];
  assumptions: string[];
  conflicts: { message: string; requirementIds: string[] }[];
  unsupported: { message: string; alternative?: string }[];
  envelope: { verdict: "supported" | "unsupported" | "ambiguous"; reasons: string[]; decidedBy: string[] };
  /** Catalog parts that were not offered, and why. */
  excluded?: string[];
  /** The reason for a refusal in the language of the request. */
  localDetail?: string;
}
export interface Question { id: string; question: string; why: string; options: { value: string; label: string }[]; allowOther: boolean; answer?: string; local?: { question: string; why: string } }

export interface CandidateView {
  id: string;
  name: string;
  tagline: string;
  feasible: boolean;
  recommended: boolean;
  problems: string[];
  tradeoffs: { good: string[]; bad: string[] };
  metrics: { unitCostUsd: number; widthMm: number; depthMm: number; heightMm: number; gpioUsed: number; gpioAvailable: number; partCount: number; uniqueParts: number };
  /** 0..1 per objective, higher is better. */
  scores: { cost: number; size: number; simplicity: number; availability: number; total: number };
  parts: { partId: string; name: string; quantity: number }[];
  /** The planned lid from above, mm from the middle, y towards the user. Missing on options made before this was recorded. */
  face?: { w: number; h: number; radius: number; body: string; accent: string; controls: { kind: "key" | "button" | "knob" | "screen" | "light"; x: number; y: number; w: number; h: number }[] };
}

export interface ArtifactView { id: string; name: string; kind: string; mediaType: string; sha256: string; size: number; node: NodeKind; url: string }
export interface NodeView {
  kind: NodeKind;
  title: string;
  owner: "generation" | "verification";
  engine: string;
  status: "waiting" | "queued" | "running" | "succeeded" | "failed" | "blocked" | "cancelled";
  /** true when an identical input key was already built and the result was reused. */
  reused: boolean;
  inputKey: string | null;
  progress: { pct: number; message: string } | null;
  attempts: number;
  durationMs: number | null;
  tools: { name: string; version: string }[];
  error: { code: string; message: string; detail?: string } | null;
}
export interface GateView {
  level: ReleaseLevel;
  next: ReleaseLevel | null;
  blockers: { code: string; message: string; checkId?: string; requirementId?: string }[];
}
export interface RevisionSummary { id: string; number: number; hash: string; parentId: string | null; reason: string; author: string; createdAt: string; level: ReleaseLevel; status: "building" | "passed" | "failed" | "incomplete" }
export interface RevisionView extends RevisionSummary {
  projectId: string;
  design: Design;
  nodes: NodeView[];
  artifacts: ArtifactView[];
  evidence: EvidenceRecord[];
  gate: GateView;
}
export interface MessageView { id: string; role: "user" | "assistant" | "system"; text: string; english?: string; language?: string; createdAt: string; proposalId?: string }
export interface ProjectView {
  id: string;
  name: string;
  stage: ProjectStage;
  stageDetail: string | null;
  createdAt: string;
  updatedAt: string;
  role: Role;
  intent: { text: string; language: string; english: string; channel: "text" | "voice" | "api" };
  spec: SpecView | null;
  questions: Question[];
  candidates: CandidateView[];
  selectedCandidateId: string | null;
  headRevisionId: string | null;
  revisions: RevisionSummary[];
  messages: MessageView[];
}
export interface ProjectCard { id: string; name: string; stage: ProjectStage; updatedAt: string; level: ReleaseLevel | null; revisionNumber: number | null; summary: string }

export interface ProposalView {
  id: string;
  projectId: string;
  baseRevisionId: string;
  source: "chat" | "control" | "repair" | "api";
  status: "open" | "accepted" | "rejected" | "superseded";
  summary: string;
  rationale: string;
  operations: Operation[];
  feasible: boolean;
  problems: string[];
  diff: { path: string; label: string; before: string; after: string }[];
  impact: { rebuild: NodeKind[]; reuse: NodeKind[] };
  deltas: { unitCostUsd: [number, number]; widthMm: [number, number]; depthMm: [number, number]; heightMm: [number, number] };
  requirementEffects: { requirementId: string; statement: string; before: string; after: string }[];
  /** The design as it would become, for drawing a preview. Present only in the reply that creates the proposal. */
  design?: Design;
}

export interface TestProcedure { id: string; title: string; requirementIds: string[]; steps: string[]; measurement: { name: string; unit: string; min?: number; max?: number } | null; instrument: string | null; safety: string[] }
export interface LabCapture { sha256: string; size: number; mediaType: "image/png" | "image/jpeg" }
export interface TestResultView {
  capture?: LabCapture;
  id: string; procedureId: string; origin: "physical" | "synthetic"; value: number | null; observation: string; pass: boolean;
  instrument: string | null; calibrationDue: string | null; conditions: string; operator: string; createdAt: string; evidenceArtifactId: string | null; countsTowardRelease: boolean; exclusionReason: string | null;
}
export interface PrototypeView { id: string; serial: string; revisionId: string; revisionHash: string; firmwareSha256: string; status: "registered" | "testing" | "passed" | "failed"; createdAt: string; results: TestResultView[] }

export interface QuoteLine { id: string; label: string; category: string; amountUsd: number; basis: "estimate" | "confirmed"; note: string }
export interface QuoteView { id: string; revisionId: string; revisionHash: string; quantity: number; status: "draft" | "requested" | "quoted" | "approved" | "expired" | "declined"; provider: { id: string; name: string; mode: "mock" | "manual" | "live" }; lines: QuoteLine[]; totalUsd: number; confirmed: boolean; leadTimeDays: number | null; validUntil: string | null; disclaimer: string; createdAt: string }
export type OrderStatus = "DRAFT" | "QUOTE_REQUESTED" | "QUOTED" | "APPROVED" | "ORDERED" | "IN_PRODUCTION" | "INSPECTION" | "SHIPPED" | "DELIVERED" | "PARTIALLY_FULFILLED" | "REWORK" | "FAILED" | "CANCELLED";
export interface OrderView { id: string; quoteId: string; projectId: string; status: OrderStatus; synthetic: boolean; packageSha256: string; events: { at: string; status: OrderStatus; note: string; actor: string }[]; allowedNext: OrderStatus[] }

export type ProjectEvent =
  | { type: "project"; projectId: string }
  | { type: "node"; revisionId: string; node: NodeView }
  | { type: "revision"; revisionId: string }
  | { type: "message"; message: MessageView };

export interface ApiError { error: { code: string; message: string; details?: unknown } }

/** A value read from an uploaded datasheet. It never changes the catalog by itself. */
export interface DatasheetFact {
  id: string; field: string; label: string; value: number; unit: string; page: number; quote: string;
  /** Comparison with the catalog, computed by code. */
  catalog: { value: number; agrees: boolean } | null;
  review: "pending" | "confirmed" | "rejected"; reviewer?: string; reviewedAt?: string;
}
export interface DatasheetReading {
  pages: number;
  /** Whether the document names the chosen part; null when no part was chosen. */
  namesPart: boolean | null;
  facts: DatasheetFact[]; dropped: { field: string; quote: string; reason: string }[]; method: string;
}
export interface DatasheetView { id: string; partId: string | null; name: string; sha256: string; status: "reading" | "review" | "failed"; error: string | null; createdBy: string; createdAt: string; reading: DatasheetReading | null; note: string }
