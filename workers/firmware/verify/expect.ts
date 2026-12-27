/**
 * The HID usages a binding must produce, taken from the USB HID Usage Tables.
 * Written separately from the generator's table on purpose.
 */
import type { Action } from "@matterwright/ir";

const KEYBOARD = 0x07, CONSUMER = 0x0c;
const MODIFIER = { ctrl: 0xe0, shift: 0xe1, alt: 0xe2, gui: 0xe3 } as const;
const MEDIA = { mute: 0xe2, volume_up: 0xe9, volume_down: 0xea, next: 0xb5, previous: 0xb6, stop: 0xb7, play_pause: 0xcd } as const;
const NAMED: [RegExp, number][] = [
  [/^(ENTER|RETURN)$/, 0x28], [/^ESC(APE)?$/, 0x29], [/^BACKSPACE$/, 0x2a], [/^TAB$/, 0x2b], [/^( |SPACE(BAR)?)$/, 0x2c],
  [/^(-|MINUS)$/, 0x2d], [/^(=|EQUAL)$/, 0x2e], [/^(\[|LEFTBRACKET)$/, 0x2f], [/^(\]|RIGHTBRACKET)$/, 0x30], [/^(\\|BACKSLASH)$/, 0x31],
  [/^(;|SEMICOLON)$/, 0x33], [/^('|QUOTE)$/, 0x34], [/^(`|GRAVE)$/, 0x35], [/^(,|COMMA)$/, 0x36], [/^(\.|PERIOD)$/, 0x37], [/^(\/|SLASH)$/, 0x38],
  [/^PR(INT|T)SC(REEN)?$/, 0x46], [/^INSERT$/, 0x49], [/^HOME$/, 0x4a], [/^(PAGEUP|PGUP)$/, 0x4b], [/^DEL(ETE)?$/, 0x4c], [/^END$/, 0x4d], [/^(PAGEDOWN|PGDN)$/, 0x4e],
  [/^CAPSLOCK$/, 0x39], [/^NUMLOCK$/, 0x53], [/^KPDIVIDE$/, 0x54], [/^KPMULTIPLY$/, 0x55], [/^KPMINUS$/, 0x56], [/^KPPLUS$/, 0x57], [/^KPENTER$/, 0x58], [/^KPDOT$/, 0x63],
  [/^(ARROW)?RIGHT(ARROW)?$/, 0x4f], [/^(ARROW)?LEFT(ARROW)?$/, 0x50], [/^(ARROW)?DOWN(ARROW)?$/, 0x51], [/^(ARROW)?UP(ARROW)?$/, 0x52],
];

function keyUsage(key: string): number | null {
  const k = (key.length === 1 ? key : key.replace(/[_\- ]/g, "")).toUpperCase();
  if (/^[A-Z]$/.test(k)) return 0x04 + k.charCodeAt(0) - 65;
  if (/^[0-9]$/.test(k)) return k === "0" ? 0x27 : 0x1d + Number(k);
  const pad = /^KP(\d)$/.exec(k);
  if (pad) return pad[1] === "0" ? 0x62 : 0x58 + Number(pad[1]); // keypad 1 to 9, then 0
  const f = /^F(\d{1,2})$/.exec(k);
  if (f) { const n = Number(f[1]); return n >= 1 && n <= 12 ? 0x39 + n : n >= 13 && n <= 24 ? 0x67 + n - 12 : null; }
  return NAMED.find(([re]) => re.test(k))?.[1] ?? null;
}

/** Usages a host sees while the control is held, as sorted "page:usage" strings. Null when no report is expected. */
export function expectedUsages(a: Action | undefined): string[] | null {
  if (a?.type === "media") return [`${CONSUMER}:${MEDIA[a.usage]}`];
  if (a?.type === "modifier") return [`${KEYBOARD}:${MODIFIER[a.mod]}`];
  if (a?.type !== "key") return null;
  const usage = keyUsage(a.key);
  if (usage === null) throw new Error(`The binding names a key that does not exist: ${JSON.stringify(a.key).slice(0, 40)}`);
  return [...new Set(a.mods.map((m) => `${KEYBOARD}:${MODIFIER[m]}`)), `${KEYBOARD}:${usage}`].sort();
}

export function describe(a: Action | undefined): string {
  if (!a || a.type === "none") return "nothing";
  if (a.type === "media") return a.usage.replace("_", " ");
  if (a.type === "key") return [...a.mods, a.key].join("+").slice(0, 60);
  if (a.type === "modifier") return a.mod;
  if (a.type === "layer") return `layer ${a.layer}`;
  return a.type === "led_toggle" ? `toggle ${a.ref}` : "next page";
}
