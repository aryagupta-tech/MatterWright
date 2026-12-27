import { HOME_PRINT_COLS, KEYBOARD_LAYOUTS, type KeyboardLayout, type Question } from "@matterwright/ir";

/**
 * Reads which keyboard was asked for. Deterministic: only words in the request
 * count, and a size that is not one of the ready layouts becomes a question.
 */
const NUMPAD = "number ?pad|num ?pad|numeric (?:key)?pad|numerical (?:key)?pad|ten[- ]key pad";
/** The device itself is a keyboard. "Keyboard shortcuts", "works as a keyboard" and "my keyboard" are about something else. */
export const KEYBOARD = new RegExp(`\\b(?:${NUMPAD}|(?<!\\b(?:as|like|my|your|existing|usb hid|next to the|beside the|beside a|next to a|for the|for a|to a|to the)\\s+(?:an?\\s+)?(?:(?:usb|normal|standard|regular|computer|laptop)\\s+)?)keyboards?(?!\\s+(?:shortcuts?|short-cuts?|switch(?:es)?|keycaps?|commands?|keystrokes?|hotkeys?|input|macros?|emulat\\w*)))\\b`, "i");

export type KeyboardSize =
  | { kind: "layout"; id: KeyboardLayout["id"]; assumed?: string }
  /** Twelve keys or fewer: each gets its own pin, as on any desk controller. */
  | { kind: "buttons"; count: number }
  | { kind: "ask"; why: string };

const TENS: Record<string, number> = { forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80 };

export function keyboardSize(english: string, stated: number | null): KeyboardSize {
  const text = english.toLowerCase(), pad = new RegExp(`\\b(?:${NUMPAD})\\b`).test(text), board = /\bkeyboards?\b/.test(text) && KEYBOARD.test(text.replace(new RegExp(NUMPAD, "g"), "pad"));
  const keys = /\b(\d{1,3})(?:\s+|-)(?:[a-z]+\s+){0,2}?keys?\b/.exec(text), count = keys ? Number(keys[1]) : stated;
  const sizes = KEYBOARD_LAYOUTS.map((l) => l.keys.length), largest = Math.max(...sizes);
  if (pad && board) return { kind: "ask", why: `A keyboard with a number pad beside it needs more than ${largest} keys, and ${largest} is the most that can be built and checked today.` };
  if (pad) return count === null || count === 20 ? { kind: "layout", id: "numpad", ...(count === null ? { assumed: "The number pad has 20 keys in 5 rows of 4, because you did not name a number." } : {}) } : { kind: "ask", why: `You named ${count} keys. The number pad has 20.` };
  if (count !== null && count > 0 && count <= 12) return { kind: "buttons", count };
  const exact = KEYBOARD_LAYOUTS.find((l) => l.keys.length === count);
  if (exact) return { kind: "layout", id: exact.id };
  if (count !== null) return { kind: "ask", why: count > largest ? `You named ${count} keys. ${largest} is the most that can be built and checked today.` : `You named ${count} keys. Ready layouts have ${sizes.slice(0, -1).join(", ")} or ${largest} keys.` };
  const pct = /\b(\d{2,3}|forty|fifty|sixty|seventy|eighty)[- ]?(?:%|percent|per cent)\s*(?:[a-z-]+\s+){0,3}keyboard/.exec(text), percent = pct ? TENS[pct[1]!] ?? Number(pct[1]) : null;
  if (percent === 40) return { kind: "layout", id: "44", assumed: "A 40% keyboard has between 40 and 48 keys. This one has 44, the most that fits a home printer." };
  if (percent === 60) return { kind: "layout", id: "60", assumed: "A 60% keyboard usually has 61 keys with some long ones. This one has 60 keys of one width." };
  if (percent !== null || /\b(full[- ]size[d]?|tenkeyless|tkl|ansi|iso)\b/.test(text)) return { kind: "ask", why: `That size is not one of the ready layouts. ${largest} keys is the most that can be built and checked today.` };
  if (/\b(compact|small|smaller|mini|tiny|little|portable|travel)\b/.test(text)) return { kind: "layout", id: "44", assumed: "Small means 44 keys here, the most that fits a home printer." };
  return { kind: "ask", why: "You did not say a size, and it decides the width, the cost and how the case is made." };
}

const NAMES: Record<KeyboardLayout["id"], string> = { numpad: "number pad", "40": "letters, with layers for the rest", "44": "letters, Tab and Esc, with layers", "48": "adds arrow keys", "60": "adds a number row" };
export const sizeQuestion = (why: string): Question => ({
  id: "keyboard_size", question: "How many keys?", why, allowOther: false,
  options: KEYBOARD_LAYOUTS.map((l) => ({ value: l.id, label: `${l.keys.length} keys: ${NAMES[l.id]}${l.cols > HOME_PRINT_COLS ? ", too wide for a home printer" : ""}` })),
});
