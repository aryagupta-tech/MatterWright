import type { Action, Design, Operation } from "@matterwright/ir";
import { actionLabel, KEY_NAME, MEDIA_LABEL, MOD_LABEL } from "../../lib/words";
import { Segmented } from "../ui";

type Layers = NonNullable<Design["firmware"]["layers"]>;
const PAD: Record<string, string> = { PLUS: "+", MINUS: "-", MULTIPLY: "*", DIVIDE: "/", DOT: ".", ENTER: "Enter" };
const MEDIA: Record<keyof typeof MEDIA_LABEL, string> = { volume_up: "Vol +", volume_down: "Vol -", mute: "Mute", play_pause: "Play", next: "Next", previous: "Prev", stop: "Stop" };
const CAP: Record<string, string> = { BACKSPACE: "Bksp", DELETE: "Del", PAGEUP: "PgUp", PAGEDOWN: "PgDn", INSERT: "Ins", PRINTSCREEN: "Print", CAPS_LOCK: "Caps", NUM_LOCK: "Num" };

/** What fits on a keycap. */
export function capText(a: Action): string {
  if (a.type === "key") return [...a.mods.map((m) => MOD_LABEL[m]), CAP[a.key] ?? (a.key.startsWith("KP_") ? PAD[a.key.slice(3)] ?? a.key.slice(3) : KEY_NAME[a.key] ?? a.key)].join(" ");
  if (a.type === "media") return MEDIA[a.usage];
  if (a.type === "none") return "";
  return a.type === "layer" ? `Layer ${a.layer}` : actionLabel(a);
}

/** What a key does on a layer above the base, or null when it does the same as on the layer below. */
export function layerAction(d: Design, draft: Operation[], layer: number, ref: string): { action: Action; short: string } | null {
  const edit = draft.find((o): o is Extract<Operation, { op: "set_binding" }> => o.op === "set_binding" && o.ref === ref && o.layer === layer);
  const action = edit?.action ?? d.firmware.layers?.[layer - 1]?.bindings.find((b) => b.ref === ref)?.action;
  return action ? { action, short: capText(action) } : null;
}

export function LayerTabs({ layers, value, onChange }: { layers: Layers; value: number; onChange: (n: number) => void }) {
  return <Segmented label="Layer" value={String(value)} options={[{ value: "0", label: "Main" }, ...layers.map((l, i) => ({ value: String(i + 1), label: l.name }))]} onChange={(v) => onChange(Number(v))} />;
}

/** The two jobs only a keyboard key can have: a modifier on its own, and reaching another layer. */
export function KeyRole({ value, layers, base, disabled, onChange }: { value: Action | null; layers: Layers; base: boolean; disabled: boolean; onChange: (a: Action) => void }) {
  const now = value?.type === "modifier" ? value.mod : value?.type === "layer" ? `${value.mode}:${value.layer}` : value ? "other" : "same";
  const pick = (v: string) => {
    if (v in MOD_LABEL) onChange({ type: "modifier", mod: v as keyof typeof MOD_LABEL });
    else if (v.includes(":")) { const [mode, n] = v.split(":"); onChange({ type: "layer", layer: Number(n), mode: mode as "hold" | "toggle" }); }
    else if (v === "other") onChange({ type: "key", mods: [], key: "A" });
  };
  return (
    <label className="field"><span>Job</span>
      <select className="input" value={now} disabled={disabled} onChange={(e) => pick(e.target.value)}>
        {now === "same" && <option value="same">Same as the main layer</option>}
        <option value="other">Type a key or control media</option>
        {(Object.keys(MOD_LABEL) as (keyof typeof MOD_LABEL)[]).map((m) => <option key={m} value={m}>{MOD_LABEL[m]}</option>)}
        {base && layers.flatMap((l, i) => [<option key={`h${i}`} value={`hold:${i + 1}`}>{l.name} layer while held</option>, <option key={`t${i}`} value={`toggle:${i + 1}`}>{l.name} layer on or off</option>])}
      </select>
    </label>
  );
}
