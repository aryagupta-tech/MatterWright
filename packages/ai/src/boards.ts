import { INR_PER_USD, measures, type Part } from "@matterwright/ir";

/** What the requirements compiler may know about a controller board. Taken from the catalog, never from the model. */
export interface BoardOption { id: string; name: string; manufacturer: string; tags: string[]; usd: number | null; areaMm2: number }

const EUR_PER_USD = 0.92;
const usd = (p: Part): number | null => {
  const each = p.pricing.filter((x) => x.basis === "listed").map((x) => x.unitPrice / { USD: 1, INR: INR_PER_USD, EUR: EUR_PER_USD }[x.currency]);
  return each.length ? Math.min(...each) : null;
};
/** Only boards that every check can cover. */
export const boardOptions = (parts: Iterable<Part>): BoardOption[] => [...parts].filter((p) => p.category === "mcu-module" && p.status === "VERIFIED")
  .map((p) => ({ id: p.id, name: p.name, manufacturer: p.manufacturer, tags: p.tags, usd: usd(p), areaMm2: p.mechanical ? p.mechanical.body.w * p.mechanical.body.h : Infinity }));

/** Features the words are understood for, but which need a part the catalog may not hold yet. */
const NEEDS_PART = { buzzer: { need: "a buzzer", part: (p: Part) => p.category === "buzzer" }, brightness: { need: "a light sensor", part: (p: Part) => measures(p, "light") } };
export type PartFeature = keyof typeof NEEDS_PART;
/** Without a verified part these are named as unsupported, so no brief is accepted that cannot become a design. */
export const missingFeatures = (parts: Iterable<Part>): Map<PartFeature, string> => {
  const verified = [...parts].filter((p) => p.status === "VERIFIED");
  return new Map((Object.keys(NEEDS_PART) as PartFeature[]).filter((k) => !verified.some(NEEDS_PART[k].part)).map((k) => [k, NEEDS_PART[k].need]));
};

export interface BoardWish { ids: string[]; named: { id: string; name: string; quote: string } | null; usbC: string | null; pick: { how: "cheapest" | "smallest"; quote: string; name: string } | null; unsupported: { need: string; quote: string }[] }

/** Boards people often name that no design here can use yet. */
const OTHER = /\b(?:(?:raspberry\s+pi\s+)?pico\s*(?:2\s*w?|w)\b(?!\s*(?:buttons?|keys?|knobs?|leds?|lights?|dials?|switches))|rp2350\w*|esp-?32(?:-?[a-z]\d?)?|esp-?8266|(?:xiao\s+)?nrf\s?52\w*|stm32\w*|teensy(?:\s*\d(?:\.\d)?)?|arduino(?:\s+(?:uno|nano|mega|micro|leonardo|due))?|(?:adafruit\s+)?feather(?:\s+rp2040)?|raspberry\s+pi\s+(?:zero|[345])\b)/gi;
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The maker's name and a trailing chip name are optional: "a KB2040", "XIAO", "Pro Micro". */
function namePattern(b: BoardOption): RegExp {
  const maker = new Set([...b.manufacturer.toLowerCase().split(/\s+/), "raspberry", "pi", "studio", "ltd"]);
  const words = b.name.split(/[\s-]+/).filter((w) => !maker.has(w.toLowerCase()));
  const chip = words.length > 1 && /^rp\d+$/i.test(words.at(-1)!) ? words.pop()! : null;
  return new RegExp(`\\b${words.map(escape).join("[\\s-]*")}${chip ? `(?:[\\s-]*${escape(chip)})?` : ""}\\b(?!\\s*-?(?:esp|nrf|samd|stm))`, "i");
}

/** Reads board wishes from the text itself: a name, a USB-C socket, the cheapest or the smallest. */
export function boardWish(english: string, boards: BoardOption[], negated: (quote: string) => boolean = () => false): BoardWish {
  const unsupported = [...english.matchAll(OTHER)].map((m) => m[0].trim()).filter((q) => !negated(q)).map((quote) => ({ need: `the ${quote} board`, quote }));
  const rest = english.replace(OTHER, (m) => " ".repeat(m.length));
  const found = boards.flatMap((b) => { const m = namePattern(b).exec(rest); return m && !negated(m[0]) ? [{ id: b.id, name: b.name, quote: m[0] }] : []; }).sort((a, b) => b.quote.length - a.quote.length);
  const named = found[0] ?? null;
  let fit = named ? boards.filter((b) => b.id === named.id) : boards;
  const type = /\b(?:usb[\s-]*)?type[\s-]*c\b|\busb[\s-]*c\b/i.exec(english), usbC = type && !negated(type[0]) ? type[0] : null;
  if (usbC && !named) fit = fit.filter((b) => b.tags.includes("usb-c"));
  const wish = /\b(cheapest|least expensive|lowest[\s-]cost|smallest|tiniest)\s+(?:[a-z0-9-]+\s+){0,3}?(?:board|controller|microcontroller|chip)\b/i.exec(english);
  let pick: BoardWish["pick"] = null;
  if (wish && !named && fit.length) {
    const how = /small|tini/i.test(wish[1]!) ? "smallest" as const : "cheapest" as const;
    const value = (b: BoardOption) => (how === "smallest" ? b.areaMm2 : b.usd ?? Infinity);
    const best = [...fit].sort((a, b) => value(a) - value(b) || (a.id < b.id ? -1 : 1))[0]!;
    fit = [best];
    pick = { how, quote: wish[0], name: best.name };
  }
  return { ids: named || usbC || pick ? [...fit].sort((a, b) => (a.usd ?? Infinity) - (b.usd ?? Infinity) || (a.id < b.id ? -1 : 1)).map((b) => b.id) : [], named, usbC, pick, unsupported };
}
