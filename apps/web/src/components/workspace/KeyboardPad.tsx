import type { Design } from "@matterwright/ir";
import { useRef } from "react";
import { activeOverride, binding, type LayerState } from "../../lib/keyBindings";
import { actionLabel } from "../../lib/words";
import { capText } from "./KeyLayers";
import s from "./KeyboardPad.module.css";

/**
 * The keys of a keyboard in their real arrangement, for the emulator. One pointer
 * cannot hold Shift and press a letter, so modifier and layer keys stay down
 * until they are clicked again.
 */
export function KeyboardPad({ design, layers, pressed, onPress }: { design: Design; layers: LayerState; pressed: ReadonlySet<string>; onPress: (ref: string, down: boolean) => void }) {
  const grid = design.board.keyGrid, fw = design.firmware;
  const down = useRef(new Set<string>());
  if (!grid) return null;
  const active = new Set(layers.values());
  const cols = Math.max(...grid.keys.map((k) => k.x + k.w));
  const keys = grid.keys.map((k) => {
    const shown = activeOverride(fw, active, k.ref), action = shown ?? binding(fw, [], k.ref, "press") ?? { type: "none" as const };
    const latch = action.type === "modifier" || (action.type === "layer" && action.mode === "hold");
    return { k, action, shown, latch };
  });
  return (
    <section className={s.pad} aria-label="Keys">
      <div className={s.grid} style={{ gridTemplateColumns: `repeat(${cols * 4}, minmax(0, 1fr))`, maxWidth: cols * 58 }}>
        {keys.map(({ k, action, shown, latch }) => {
          const on = pressed.has(k.ref), label = design.components.find((c) => c.ref === k.ref)?.label;
          const release = () => { if (down.current.delete(k.ref)) onPress(k.ref, false); };
          const act = () => {
            // A latched key can have a different action after a layer change. It still needs to come up.
            if (on) { onPress(k.ref, false); return; }
            if (!latch) down.current.add(k.ref);
            onPress(k.ref, true);
          };
          return (
            <button key={k.ref} type="button" aria-pressed={on} title={actionLabel(action)} data-latch={latch || undefined}
              style={{ gridColumn: `${k.x * 4 + 1} / span ${k.w * 4}`, gridRow: k.y + 1 }}
              onPointerDown={(e) => { if (e.button) return; if (!latch) e.currentTarget.setPointerCapture(e.pointerId); act(); }} onPointerUp={release} onPointerCancel={release}
              onKeyDown={(e) => { if ((e.key === " " || e.key === "Enter") && !e.repeat) { e.preventDefault(); act(); } }} onKeyUp={(e) => { if (e.key === " " || e.key === "Enter") release(); }} onBlur={release}>
              {shown ? capText(action) : label || capText(action)}
            </button>
          );
        })}
      </div>
      {keys.some((k) => k.latch) && <p className={s.hint}>Keys with dashed borders stay down until you click them again.</p>}
    </section>
  );
}
