import type { Action, Firmware, Operation } from "@matterwright/ir";

type Binding = Extract<Operation, { op: "set_binding" }>;

/** Each layer has its own edit slot. No binding above Main means fall through. */
export function binding(fw: Firmware, draft: Operation[], ref: string, event: Binding["event"], layer?: number): Action | undefined {
  const edit = draft.find((o): o is Binding => o.op === "set_binding" && o.ref === ref && o.event === event && o.layer === layer);
  if (edit) return edit.action;
  if (layer !== undefined) return fw.layers?.[layer - 1]?.bindings.find((b) => b.ref === ref)?.action;
  return fw.bindings.find((b) => b.ref === ref && b.event === event)?.action;
}

/** One entry per held switch and one per toggle, so releasing a switch never cancels another source. */
export type LayerState = ReadonlyMap<string, number>;

/** Use the action the firmware actually accepted, after debouncing and layer resolution. */
export function updateLayers(state: LayerState, { ev, ref, act }: Record<string, string>): LayerState {
  if (ev === "boot") return new Map();
  if (!ref) return state;
  if (ev === "release" && state.has(ref)) {
    const next = new Map(state);
    next.delete(ref);
    return next;
  }
  if (ev !== "press" || !act) return state;
  const match = act.match(/^layer_(hold|toggle):([1-3])$/);
  if (!match) return state;
  const next = new Map(state);
  if (match[1] === "hold") next.set(ref, Number(match[2]));
  else if (!next.delete(act)) next.set(act, Number(match[2]));
  return next;
}

/** The highest active layer that defines this key wins. Explicit "none" also wins. */
export function activeOverride(fw: Firmware, active: ReadonlySet<number>, ref: string): Action | undefined {
  for (let layer = fw.layers?.length ?? 0; layer > 0; layer--) {
    if (!active.has(layer)) continue;
    const action = binding(fw, [], ref, "press", layer);
    if (action) return action;
  }
}
