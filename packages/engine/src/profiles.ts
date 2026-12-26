import type { Mechanical, RuleProfile } from "@matterwright/ir";

/**
 * Generic profile, deliberately looser than what common 2-layer services offer.
 * It names no manufacturer: a quote must be checked against the chosen
 * provider's own published rules before ordering.
 */
export const GENERIC_2L: RuleProfile = {
  id: "generic-2l-1oz", name: "Generic 2-layer, 1 oz", source: "MatterWright conservative planning values; not a manufacturer's published capability",
  minTrackMm: 0.2, minClearanceMm: 0.2, minViaDiameterMm: 0.6, minViaDrillMm: 0.3, minHoleMm: 0.3, minAnnularMm: 0.15, minEdgeClearanceMm: 0.3, minHoleToHoleMm: 0.5, layers: [2],
  design: { trackMm: 0.25, powerTrackMm: 0.5, clearanceMm: 0.2, viaDiameterMm: 0.8, viaDrillMm: 0.4 },
};

const planning = "MatterWright conservative planning values; confirm with the chosen printer or service";
export const PROCESSES: Record<Mechanical["process"]["id"], Mechanical["process"]> = {
  "fdm-pla": { id: "fdm-pla", minWallMm: 1.6, minFeatureMm: 0.8, maxOverhangDeg: 50, maxPartMm: [220, 220, 220], source: planning },
  "fdm-petg": { id: "fdm-petg", minWallMm: 1.6, minFeatureMm: 0.8, maxOverhangDeg: 50, maxPartMm: [220, 220, 220], source: planning },
  "sls-pa12": { id: "sls-pa12", minWallMm: 1.2, minFeatureMm: 0.6, maxPartMm: [300, 300, 300], source: planning },
  "mjf-pa12": { id: "mjf-pa12", minWallMm: 1.2, minFeatureMm: 0.6, maxPartMm: [360, 270, 360], source: planning },
};

export const DEFAULT_COLOR: Mechanical["color"] = { body: "#e9e5da", base: "#2a2b2e", accent: "#e4572e" };
