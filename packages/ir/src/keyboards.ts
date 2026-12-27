import type { Action } from "./design.ts";

/**
 * Keyboard layouts the platform can design. Every key is 1u wide, on a plain
 * grid, so no key needs a stabiliser: the catalog has no stabiliser or wide
 * keycap with a confirmed drawing and price yet.
 */
export interface KeyboardLayout {
  id: "numpad" | "40" | "44" | "48" | "60";
  name: string;
  rows: number;
  cols: number;
  /** Row by row, rear left first. */
  keys: { label: string; action: Action }[];
  /** Only the keys a layer changes, by position. */
  layers: { name: string; keys: { key: number; action: Action }[] }[];
}

type Mod = "ctrl" | "shift" | "alt" | "gui";
const key = (k: string): Action => ({ type: "key", mods: [], key: k });
const LAYER = { Num: 1, Fn: 2 } as const;
const SPECIAL: Record<string, { label?: string; action: Action }> = {
  Bksp: { action: key("BACKSPACE") }, Tab: { action: key("TAB") }, Esc: { action: key("ESC") }, Enter: { action: key("ENTER") }, Space: { action: key("SPACE") }, Del: { action: key("DELETE") },
  ...Object.fromEntries((["ctrl", "shift", "alt"] as Mod[]).map((m) => [m[0]!.toUpperCase() + m.slice(1), { action: { type: "modifier", mod: m } as Action }])),
  Win: { action: { type: "modifier", mod: "gui" } },
  Num: { action: { type: "layer", layer: LAYER.Num, mode: "hold" } }, Fn: { action: { type: "layer", layer: LAYER.Fn, mode: "hold" } },
  Left: { action: key("LEFT") }, Down: { action: key("DOWN") }, Up: { action: key("UP") }, Right: { action: key("RIGHT") },
  Home: { action: key("HOME") }, End: { action: key("END") }, PgUp: { action: key("PAGEUP") }, PgDn: { action: key("PAGEDOWN") }, Ins: { action: key("INSERT") }, Print: { action: key("PRINTSCREEN") }, Caps: { action: key("CAPS_LOCK") },
  Mute: { action: { type: "media", usage: "mute" } }, "Vol-": { action: { type: "media", usage: "volume_down" } }, "Vol+": { action: { type: "media", usage: "volume_up" } }, Play: { action: { type: "media", usage: "play_pause" } },
  NumLk: { label: "Num", action: key("NUM_LOCK") }, "k/": { label: "/", action: key("KP_DIVIDE") }, "k*": { label: "*", action: key("KP_MULTIPLY") }, "k-": { label: "-", action: key("KP_MINUS") },
  "k+": { label: "+", action: key("KP_PLUS") }, "k.": { label: ".", action: key("KP_DOT") }, kEnter: { label: "Enter", action: key("KP_ENTER") },
};
const cap = (name: string): { label: string; action: Action } => {
  const s = SPECIAL[name];
  if (s) return { label: s.label ?? name, action: s.action };
  const pad = /^k(\d)$/.exec(name);
  return pad ? { label: pad[1]!, action: key(`KP_${pad[1]}`) } : { label: name, action: key(name) };
};
const words = (row: string) => row.trim().split(/\s+/);
/** `_` leaves the key as it is on the layer below. */
const layer = (name: string, rows: string[]) => ({ name, keys: rows.flatMap(words).flatMap((w, i) => (w === "_" ? [] : [{ key: i, action: cap(w).action }])) });

const define = (id: KeyboardLayout["id"], name: string, rows: string[], layers: KeyboardLayout["layers"]): KeyboardLayout => {
  const grid = rows.map(words);
  return { id, name, rows: grid.length, cols: grid[0]!.length, keys: grid.flat().map(cap), layers };
};

export const KEYBOARD_LAYOUTS: KeyboardLayout[] = [
  define("numpad", "Number pad", [
    "NumLk k/ k* k-",
    "k7 k8 k9 k+",
    "k4 k5 k6 Bksp",
    "k1 k2 k3 Tab",
    "k0 = k. kEnter",
  ], []),
  define("40", "Small keyboard", [
    "Q W E R T Y U I O P",
    "A S D F G H J K L Bksp",
    "Shift Z X C V B N M . Enter",
    "Ctrl Win Alt Num Space Space Fn Tab , /",
  ], [
    layer("Numbers", ["1 2 3 4 5 6 7 8 9 0", "` - = [ ] \\ ; ' Caps Del", "_ _ _ _ _ _ _ _ _ _", "_ _ _ _ _ _ _ Esc _ _"]),
    layer("Function", ["F1 F2 F3 F4 F5 F6 F7 F8 F9 F10", "F11 F12 Mute Vol- Vol+ Left Down Up Right Del", "_ Play Ins Print _ Home PgDn PgUp End _", "_ _ _ _ _ _ _ Esc _ _"]),
  ]),
  define("44", "Compact keyboard", [
    "Tab Q W E R T Y U I O P",
    "Esc A S D F G H J K L Bksp",
    "Shift Z X C V B N M , . Enter",
    "Ctrl Win Alt Num Space Space Space Fn ; ' /",
  ], [
    layer("Numbers", ["` 1 2 3 4 5 6 7 8 9 0", "Caps - = [ ] \\ _ _ _ _ Del", "_ _ _ _ _ _ _ _ _ _ _", "_ _ _ _ _ _ _ _ _ _ _"]),
    layer("Function", ["_ F1 F2 F3 F4 F5 F6 F7 F8 F9 F10", "_ F11 F12 Mute Vol- Vol+ Left Down Up Right Del", "_ Play Ins Print _ _ Home PgDn PgUp End _", "_ _ _ _ _ _ _ _ _ _ _"]),
  ]),
  define("48", "Compact keyboard with arrows", [
    "Tab Q W E R T Y U I O P Bksp",
    "Esc A S D F G H J K L ; '",
    "Shift Z X C V B N M , . / Enter",
    "Ctrl Win Alt Num Space Space Space Fn Left Down Up Right",
  ], [
    layer("Numbers", ["` 1 2 3 4 5 6 7 8 9 0 Del", "Caps - = [ ] \\ _ _ _ _ _ _", "_ _ _ _ _ _ _ _ _ _ _ _", "_ _ _ _ _ _ _ _ _ _ _ _"]),
    layer("Function", ["_ F1 F2 F3 F4 F5 F6 F7 F8 F9 F10 Del", "_ F11 F12 Mute Vol- Vol+ Play Ins Print _ _ _", "_ _ _ _ _ _ _ _ _ _ _ _", "_ _ _ _ _ _ _ _ Home PgDn PgUp End"]),
  ]),
  define("60", "Keyboard with number row", [
    "` 1 2 3 4 5 6 7 8 9 0 Bksp",
    "Tab Q W E R T Y U I O P Del",
    "Esc A S D F G H J K L ; '",
    "Shift Z X C V B N M , . / Enter",
    "Ctrl Win Alt Num Space Space Space Fn Left Down Up Right",
  ], [
    layer("Symbols", ["_ F1 F2 F3 F4 F5 F6 F7 F8 F9 F10 _", "_ _ _ _ _ _ _ _ _ [ ] _", "Caps _ _ _ _ _ _ - = \\ _ _", "_ _ _ _ _ _ _ _ _ _ _ _", "_ _ _ _ _ _ _ _ _ _ _ _"]),
    layer("Function", ["_ F11 F12 _ _ _ _ _ _ _ _ _", "_ Mute Vol- Vol+ Play _ _ _ _ _ _ Ins", "_ _ _ _ _ _ _ _ _ _ Print _", "_ _ _ _ _ _ _ _ _ _ _ _", "_ _ _ _ _ _ _ _ Home PgDn PgUp End"]),
  ]),
];

/** Wider layouts do not fit the 220 mm bed that the home-printing process is checked against. */
export const HOME_PRINT_COLS = 11;

export const keyboardLayout = (id: string): KeyboardLayout | undefined => KEYBOARD_LAYOUTS.find((l) => l.id === id);
