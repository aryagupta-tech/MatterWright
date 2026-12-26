import type { CheckResult, OrderView, PrototypeView, QuoteView, Role, TestProcedure } from "@matterwright/ir";

/** Shapes docs/API.md describes in prose but packages/ir does not type yet. Fields are read defensively. */
export interface Capabilities {
  irVersion?: string;
  deviceClasses?: string[];
  blocks?: Record<string, { max: number }>;
  electrical?: { supply: string; logic: string; layers: number };
  prohibited?: { id: string; label: string; why: string; alternative: string }[];
  ai?: { mode: "live" | "offline"; models?: Record<string, string> };
  engines?: unknown;
  outputs?: string[];
  requiresPerson?: string[];
  notProvided?: string[];
}
export interface Provider { id: string; name: string; mode: "mock" | "manual" | "live"; limits: { quantity: [number, number] }; note: string }
export interface Usage { byService: { service: string; model: string; calls: number; cached: number; cost_inr: number | string; failed: number }[] }
export interface BenchNote { transcript: string; observation: string; value: number | null; note: string }
export type KeyScope = "read" | "design" | "quote";
export interface Member { id?: string; userId?: string; email: string | null; name?: string; role: Role }
export interface ApiKeyView { id: string; name: string; scopes: string[]; createdAt?: string; lastUsedAt?: string | null; prefix?: string; key?: string }
export interface Transcript { text: string; language: string; english: string }
export interface Comparison {
  diff: { path: string; label: string; before: string; after: string }[];
  deltas: { unitCostUsd: [number, number]; widthMm: [number, number]; depthMm: [number, number]; heightMm: [number, number] };
  checks: { checkId: string; title?: string; before: CheckResult | null; after: CheckResult | null }[];
}
export type { OrderView, PrototypeView, QuoteView, TestProcedure };
