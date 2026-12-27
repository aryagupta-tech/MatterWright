import type { Design } from "@matterwright/ir";

/** Case colours that sit well together, offered in the studio and on the start page. The first is what a new design starts with. */
export const PALETTES: { name: string; color: Design["mechanical"]["color"] }[] = [
  { name: "Chalk and clay", color: { body: "#e2dfd8", base: "#393b3e", accent: "#c4573c" } },
  { name: "Graphite and amber", color: { body: "#4a4e52", base: "#212326", accent: "#dba23f" } },
  { name: "Fog and ink", color: { body: "#c8ced1", base: "#2b3640", accent: "#3f6f93" } },
  { name: "Sage and sand", color: { body: "#8b9a86", base: "#343b35", accent: "#e2d3b0" } },
  { name: "Stone and moss", color: { body: "#bab3a6", base: "#3c3a36", accent: "#5c6f51" } },
  { name: "Brick and cream", color: { body: "#a8604a", base: "#392a26", accent: "#ebdfca" } },
  { name: "Midnight and brass", color: { body: "#2f3a4c", base: "#191e28", accent: "#c79f58" } },
  { name: "All black", color: { body: "#2c2e30", base: "#18191b", accent: "#44474a" } },
];
