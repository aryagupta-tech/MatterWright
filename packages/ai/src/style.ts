import { CASE_STYLES, type CaseStyle } from "@matterwright/ir";

/** Words people use for each case shape. More specific shapes come first; the first match wins. */
const WORDS: [CaseStyle, RegExp][] = [
  ["ribbed", /\b(ribbed|ribs|fluted|flutes|reeded|grooved|rugged|tough|grippy|non[- ]?slip)\b/i],
  ["tray", /\b(two[- ]?tone|two colou?red|tray|wrap[- ]?around base)\b/i],
  ["frame", /\b(framed|picture[- ]frame|bordered|slab)\b/i],
  ["wedge", /\b(tilt|tilted|wedge|angled|sloped|slanted)\b/i],
  ["crisp", /\b(sharp|crisp|angular|boxy|chamfered)\b/i],
  ["soft", /\b(soft|smooth|round|rounded|rounder|curvy|pebble|minimalist)\b/i],
];
export const styleFromWords = (text: string): CaseStyle | null => WORDS.find(([, re]) => re.test(text))?.[0] ?? null;

/** For prompts: each shape, what it looks like and typical wishes that mean it. */
export const STYLE_GUIDE = `${CASE_STYLES.map((s) => `${s.id}: ${s.about}`).join(" ")} Typical words: rugged, tough or grippy means ribbed; two-tone or wrapped base means tray; bordered or flat slab means frame; tilted or angled means wedge; sharp or angular means crisp; rounded, friendly or smooth means soft.`;
