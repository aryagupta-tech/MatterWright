import { z } from "zod";

/** Catalog part schema. Every engineering value must be traceable to evidence. */

export const CatalogStatus = z.enum(["DRAFT", "REVIEW_REQUIRED", "VERIFIED", "DEPRECATED"]);
export type CatalogStatus = z.infer<typeof CatalogStatus>;

export const EvidenceSource = z.object({
  id: z.string(),
  kind: z.enum(["datasheet", "product-page", "distributor", "reference-design", "library", "standard"]),
  title: z.string(),
  publisher: z.string(),
  url: z.url(),
  revision: z.string().describe("Document revision or date as printed; 'unstated' if the source gives none"),
  retrievedAt: z.string(),
  sha256: z.string().optional().describe("Hash of the bytes that were read, when they were downloaded"),
  license: z.string().optional(),
  redistributable: z.boolean().default(false),
});
export type EvidenceSource = z.infer<typeof EvidenceSource>;

/** Field-level provenance: JSON path in the part -> where the value came from. */
export const FactProvenance = z.object({
  evidence: z.string().describe("EvidenceSource.id"),
  locator: z.string().describe("Page, table, figure or section"),
  quote: z.string().max(240).optional(),
  status: z.enum(["verified", "review_required", "derived"]),
  note: z.string().optional(),
});
export type FactProvenance = z.infer<typeof FactProvenance>;

export const PinType = z.enum(["power_in", "power_out", "ground", "io", "input", "output", "passive", "nc"]);

export const PartPin = z.object({
  number: z.string().describe("Pad number in the footprint and pin number in the symbol"),
  name: z.string(),
  type: PinType,
  gpio: z.number().int().optional(),
  functions: z.array(z.string()).default([]).describe("e.g. I2C0_SDA, PWM3A, ADC0"),
  maxVoltage: z.number().optional(),
});
export type PartPin = z.infer<typeof PartPin>;

/** All geometry is in mm in the footprint frame: origin = footprint anchor, x right, y DOWN (KiCad). */
export const Rect = z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() }).describe("x,y = centre");
export type Rect = z.infer<typeof Rect>;

export const PartMechanical = z.object({
  body: Rect.extend({ z: z.number().describe("Height of the body above the PCB surface") }),
  courtyard: Rect.describe("Keep-out used by placement"),
  /** Hole through the top shell that lets the user reach or see the part. */
  panelOpening: z
    .object({ shape: z.enum(["rect", "circle"]), x: z.number(), y: z.number(), w: z.number(), h: z.number(), purpose: z.enum(["keycap", "shaft", "screen", "light", "vent"]) })
    .optional(),
  /** Hole in a separate switch plate that the part clips into, the plate it is made for, and the height of that plate's top face. */
  plateCutout: Rect.extend({ plateMm: z.number(), topZ: z.number() }).optional(),
  /** Height above the PCB surface at which the top shell's outer face should sit for this part. */
  panelZ: z.number().optional(),
  /** Cable connector that must reach a board edge. dir = unrotated direction it faces. */
  edgeConnector: z
    .object({ dir: z.enum(["left", "right", "up", "down"]), x: z.number(), y: z.number(), w: z.number(), h: z.number(), zCenter: z.number() })
    .optional(),
  /** Two rows of header pads on a controller module, in the footprint frame. Pad 1 is at (-x, y), numbered down the left row and up the right. */
  headerRows: z.object({ x: z.number(), y: z.number(), pitch: z.number(), perRow: z.number().int() }).optional(),
  /** The module's own circuit board: its underside above the main board, and its thickness. */
  carrier: z.object({ z: z.number(), thickness: z.number() }).optional(),
  /** Radius the user's fingers need, e.g. knob radius. */
  accessoryDiameter: z.number().optional(),
});
export type PartMechanical = z.infer<typeof PartMechanical>;

export const PartElectrical = z.object({
  supplyMinV: z.number().optional(),
  supplyMaxV: z.number().optional(),
  /** "nominal": the vendor names supported supply voltages (3.3 V, 5 V) without a tolerance. Default is a true min/max range. */
  supplyBasis: z.enum(["range", "nominal"]).optional(),
  currentTypMa: z.number().optional(),
  currentMaxMa: z.number().optional(),
  ioVoltage: z.number().optional().describe("Logic level the part drives"),
  vihMinRatio: z.number().optional().describe("Minimum high input as a ratio of its supply"),
  vihMinV: z.number().optional(),
  outputs3v3MaxMa: z.number().optional().describe("Current the module can supply on its 3V3 output"),
  i2cAddresses: z.array(z.number().int()).optional(),
  i2cMaxHz: z.number().optional(),
  hasI2cPullups: z.boolean().optional(),
  i2cPullupOhm: z.number().optional().describe("Value of the pull-ups on the module, when its schematic states it"),
  forwardVoltageV: z.number().optional(),
  resistanceOhm: z.number().optional(),
  capacitanceF: z.number().optional(),
  toleranceRatio: z.number().optional(),
  powerRatingW: z.number().optional(),
  gpioDriveMaxMa: z.number().optional(),
  diodeForwardMaxV: z.number().optional().describe("Largest forward drop of a signal diode at diodeForwardAtMa"),
  diodeForwardAtMa: z.number().optional(),
  diodeReverseMaxV: z.number().optional(),
  diodeForwardMaxMa: z.number().optional(),
  diodeCapacitanceMaxPf: z.number().optional(),
  contactResistanceOhm: z.number().optional().describe("Of a closed switch"),
});
export type PartElectrical = z.infer<typeof PartElectrical>;

export const PriceObservation = z.object({
  supplier: z.string(),
  sku: z.string().optional(),
  currency: z.enum(["USD", "INR", "EUR"]),
  unitPrice: z.number().nonnegative(),
  quantity: z.number().int().positive(),
  url: z.url(),
  observedAt: z.string(),
  basis: z.enum(["listed", "estimate"]).describe("'listed' was read from the supplier page on observedAt; 'estimate' is a planning number"),
});
export type PriceObservation = z.infer<typeof PriceObservation>;

export const PartCategory = z.enum([
  "mcu-module", "switch", "encoder", "display", "sensor", "led", "resistor", "capacitor", "connector", "buzzer", "fastener", "keycap", "knob", "insert", "diode",
]);
export type PartCategory = z.infer<typeof PartCategory>;

export const Part = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  status: CatalogStatus,
  category: PartCategory,
  manufacturer: z.string(),
  mpn: z.string(),
  name: z.string(),
  description: z.string(),
  lifecycle: z.enum(["active", "nrnd", "obsolete", "unknown"]),
  onBoard: z.boolean().default(true).describe("false for keycaps, knobs, screws: in the BOM but not on the PCB"),
  value: z.string().optional().describe("Schematic value, e.g. 4.7k"),
  tags: z.array(z.string()).default([]),
  pins: z.array(PartPin).default([]),
  electrical: PartElectrical.default({}),
  mechanical: PartMechanical.optional(),
  kicad: z.object({ symbol: z.string(), footprint: z.string(), custom: z.boolean().default(false) }).optional(),
  firmware: z.object({ board: z.string().optional(), driver: z.string().optional(), params: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).default({}) }).optional(),
  assembly: z.enum(["smd", "tht", "manual"]).default("tht"),
  pricing: z.array(PriceObservation).default([]),
  alternatives: z.array(z.string()).default([]),
  evidence: z.array(EvidenceSource).min(1),
  provenance: z.record(z.string(), FactProvenance).describe("JSON path (e.g. electrical.supplyMaxV, pins, mechanical.body) -> source"),
  notes: z.array(z.string()).default([]),
});
export type Part = z.infer<typeof Part>;

/** What a sensor measures, told by its driver. */
export type Quantity = "temperature" | "humidity" | "light";
const MEASURES: Record<string, Quantity[]> = { sht4x: ["temperature", "humidity"], bh1750: ["light"] };
export const measures = (part: Part, quantity: Quantity): boolean => part.category === "sensor" && (MEASURES[part.firmware?.driver ?? ""] ?? []).includes(quantity);

/** Paths that must carry `verified` or `derived` provenance before a part can be used in a release. */
export function criticalPaths(part: Part): string[] {
  const paths: string[] = [];
  if (part.onBoard) paths.push("pins", "mechanical.body", "kicad.footprint");
  for (const key of ["supplyMinV", "supplyMaxV", "currentMaxMa", "forwardVoltageV", "resistanceOhm", "capacitanceF", "vihMinRatio", "vihMinV", "i2cAddresses", "diodeForwardMaxV", "diodeReverseMaxV", "diodeForwardMaxMa"] as const) {
    if (part.electrical[key] !== undefined) paths.push(`electrical.${key}`);
  }
  if (part.mechanical?.panelOpening) paths.push("mechanical.panelOpening");
  if (part.mechanical?.plateCutout) paths.push("mechanical.plateCutout");
  if (part.mechanical?.edgeConnector) paths.push("mechanical.edgeConnector");
  return paths;
}

export function unverifiedCriticalPaths(part: Part): string[] {
  return criticalPaths(part).filter((p) => {
    // A path is covered by its own entry or by its parent group entry.
    const entry = part.provenance[p] ?? part.provenance[p.split(".")[0]!];
    return !entry || entry.status === "review_required" || !part.evidence.some((e) => e.id === entry.evidence);
  });
}
