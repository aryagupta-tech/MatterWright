import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { criticalPaths, Part, unverifiedCriticalPaths, type CatalogStatus, type PartCategory } from "@matterwright/ir";

const PARTS_DIR = fileURLToPath(new URL("../parts/", import.meta.url));

/** Reads every parts/*.json in a directory. Throws on invalid files, duplicate ids and misnamed files. */
export function readCatalogDir(dir: string): Map<string, Part> {
  const parts = new Map<string, Part>();
  const problems: string[] = [];
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".json")).sort()) {
    const parsed = Part.safeParse(JSON.parse(readFileSync(`${dir}/${file}`, "utf8")));
    if (!parsed.success) {
      problems.push(`${file}: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`);
      continue;
    }
    const part = parsed.data;
    if (parts.has(part.id)) problems.push(`${file}: duplicate part id ${part.id}`);
    else if (`${part.id}.json` !== file) problems.push(`${file}: file name does not match part id ${part.id}`);
    parts.set(part.id, part);
  }
  if (problems.length > 0) throw new Error(`Catalog is invalid:\n${problems.join("\n")}`);
  return parts;
}

let cached: Map<string, Part> | undefined;

/** The whole catalog, keyed by part id. The returned map and parts are copies, so callers cannot corrupt the cache. */
export function loadCatalog(): Map<string, Part> {
  cached ??= readCatalogDir(PARTS_DIR);
  return structuredClone(cached);
}

export function getPart(id: string): Part {
  const part = loadCatalog().get(id);
  if (!part) throw new Error(`Unknown catalog part: ${id}`);
  return part;
}

export function partsByCategory(category: PartCategory): Part[] {
  return [...loadCatalog().values()].filter((p) => p.category === category);
}

/** Specs that cannot all be true, or that no real part can have. */
export function contradictions(part: Part): string[] {
  const e = part.electrical;
  const out: string[] = [];
  const ordered = (lo: number | undefined, hi: number | undefined, what: string) => {
    if (lo !== undefined && hi !== undefined && lo > hi) out.push(`${what}: ${lo} is greater than ${hi}`);
  };
  ordered(e.supplyMinV, e.supplyMaxV, "Supply minimum exceeds maximum");
  ordered(e.currentTypMa, e.currentMaxMa, "Typical current exceeds maximum");
  ordered(e.vihMinV, e.supplyMaxV, "Logic high threshold exceeds maximum supply");
  if (e.vihMinRatio !== undefined && (e.vihMinRatio <= 0 || e.vihMinRatio > 1)) out.push(`Logic high ratio ${e.vihMinRatio} is outside 0 to 1`);
  for (const key of ["supplyMaxV", "currentMaxMa", "forwardVoltageV", "resistanceOhm", "capacitanceF", "powerRatingW", "i2cMaxHz"] as const) {
    const v = e[key];
    if (v !== undefined && v <= 0) out.push(`${key} must be greater than zero, got ${v}`);
  }
  for (const a of e.i2cAddresses ?? []) if (a < 0x08 || a > 0x77) out.push(`I2C address 0x${a.toString(16)} is outside the usable 7-bit range`);

  const numbers = part.pins.map((p) => p.number);
  for (const n of new Set(numbers.filter((v, i) => numbers.indexOf(v) !== i))) out.push(`Pin number ${n} is listed more than once`);
  const gpios = part.pins.flatMap((p) => (p.gpio === undefined ? [] : [p.gpio]));
  for (const g of new Set(gpios.filter((v, i) => gpios.indexOf(v) !== i))) out.push(`GPIO ${g} is listed on more than one pin`);

  const m = part.mechanical;
  if (m) {
    if (m.body.w <= 0 || m.body.h <= 0 || m.body.z <= 0) out.push("Body dimensions must be greater than zero");
    const covers = (a: number, aw: number, b: number, bw: number) => a - aw / 2 <= b - bw / 2 + 0.01 && a + aw / 2 >= b + bw / 2 - 0.01;
    if (!covers(m.courtyard.x, m.courtyard.w, m.body.x, m.body.w) || !covers(m.courtyard.y, m.courtyard.h, m.body.y, m.body.h)) out.push("Courtyard does not contain the body");
  }
  return out;
}

/** Reasons a part may not be used in a release. Empty means the part is releasable. */
export function releaseBlockers(part: Part): string[] {
  return [...(part.status === "VERIFIED" ? [] : [`Status is ${part.status}, not VERIFIED`]), ...evidenceBlockers(part)];
}

/** Blockers that come from the data itself, not from the review status. */
export function evidenceBlockers(part: Part): string[] {
  const out = unverifiedCriticalPaths(part).map((p) => `${p} has no verified source`);
  for (const [path, fact] of Object.entries(part.provenance)) {
    if (!part.evidence.some((e) => e.id === fact.evidence)) out.push(`${path} cites unknown evidence ${fact.evidence}`);
    if (fact.status === "review_required" && !criticalPaths(part).includes(path)) out.push(`${path} is marked review_required`);
  }
  if (part.onBoard && part.pins.length === 0) out.push("Part has no pins");
  if (part.pins.length > 0 && !part.provenance.pins) out.push("Pins are missing from provenance");
  if (part.onBoard && !part.mechanical) out.push("Part has no mechanical data");
  if (part.onBoard && !part.kicad) out.push("Part has no KiCad symbol and footprint");
  out.push(...contradictions(part));
  return [...new Set(out)];
}

const NEXT: Record<CatalogStatus, CatalogStatus | undefined> = {
  DRAFT: "REVIEW_REQUIRED",
  REVIEW_REQUIRED: "VERIFIED",
  VERIFIED: "DEPRECATED",
  DEPRECATED: undefined,
};

/** Moves a part one step along DRAFT, REVIEW_REQUIRED, VERIFIED, DEPRECATED. Returns a new part. */
export function transition(part: Part, to: CatalogStatus, reviewer: string): Part {
  if (reviewer.trim() === "") throw new Error("A named reviewer is required to change a part's status");
  if (NEXT[part.status] !== to) throw new Error(`${part.id} cannot move from ${part.status} to ${to}`);
  if (to === "VERIFIED") {
    const blockers = evidenceBlockers(part);
    if (blockers.length > 0) throw new Error(`${part.id} cannot be verified:\n${blockers.join("\n")}`);
  }
  return { ...structuredClone(part), status: to, notes: [...part.notes, `Status changed from ${part.status} to ${to} by ${reviewer.trim()}`] };
}
