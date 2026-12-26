import type { Design } from "@matterwright/ir";

/** Case colours that sit well together, offered in the studio and on the start page. */
export const PALETTES: { name: string; color: Design["mechanical"]["color"] }[] = [
  { name: "Chalk and coral", color: { body: "#e9e5da", base: "#2a2b2e", accent: "#e4572e" } },
  { name: "Slate and yellow", color: { body: "#4a5661", base: "#20262b", accent: "#ffc21a" } },
  { name: "Fog and ink", color: { body: "#cfd8dc", base: "#1c2f42", accent: "#2f7fb8" } },
  { name: "Leaf and sand", color: { body: "#6c8f74", base: "#2c3a30", accent: "#f0d9a4" } },
  { name: "Brick and cream", color: { body: "#a5523d", base: "#33211d", accent: "#f3e6cf" } },
  { name: "All black", color: { body: "#25282b", base: "#17191b", accent: "#d9dcde" } },
];
