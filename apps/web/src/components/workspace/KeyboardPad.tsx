import type { Design } from "@matterwright/ir";
import { useRef } from "react";
import { actionLabel } from "../../lib/words";
import { capText, layerAction } from "./KeyLayers";
import s from "./KeyboardPad.module.css";

/**
 * The keys of a keyboard in their real arrangement, for the emulator. One pointer
 * cannot hold Shift and press a letter, so modifier and layer keys stay down
 * until they are clicked again.
 */
export function KeyboardPad({ design, pressed, onPress }: { design: Design; pressed: ReadonlySet<string>; onPress: (ref: string, down: boolean) => void }) {
  const grid = design.board.keyGrid, fw = design.firmware;
  const down = useRef<string | null>(null);
  if (!grid) return null;
  const base = (ref: string) => fw.bindings.find((b) => b.ref === ref && b.event === "press")?.action ?? { type: "none" as const };
  const held = grid.keys.flatMap((k) => { const a = base(k.ref); return pressed.has(k.ref) && a.type === "layer" && a.mode === "hold" ? [a.layer] : []; });
  const layer = Math.max(0, ...held);
  const cols = Math.max(...grid.keys.map((k) => k.x + k.w));
  const sticky = grid.keys.some((k) => ["modifier", "layer"].includes(base(k.ref).type));
  return (
    <section className={s.pad} aria-label="Keys">
      <div className={s.grid} style={{ gridTemplateColumns: `repeat(${cols * 4}, minmax(0, 1fr))`, maxWidth: cols * 58 }}>
        {grid.keys.map((k) => {
          const a = base(k.ref), on = pressed.has(k.ref), shown = (layer > 0 && layerAction(design, [], layer, k.ref)) || null;
          const label = design.components.find((c) => c.ref === k.ref)?.label ?? k.ref, latch = a.type === "modifier" || (a.type === "layer" && a.mode === "hold");
          const release = () => { if (down.current === k.ref) { down.current = null; onPress(k.ref, false); } };
          const act = () => { if (latch) onPress(k.ref, !on); else { down.current = k.ref; onPress(k.ref, true); } };
          return (
            <button key={k.ref} type="button" aria-pressed={on} title={actionLabel(shown?.action ?? a)} data-latch={latch || undefined}
              style={{ gridColumn: `${k.x * 4 + 1} / span ${k.w * 4}`, gridRow: k.y + 1 }}
              onPointerDown={(e) => { if (e.button) return; if (!latch) e.currentTarget.setPointerCapture(e.pointerId); act(); }} onPointerUp={release} onPointerCancel={release}
              onKeyDown={(e) => { if ((e.key === " " || e.key === "Enter") && !e.repeat) { e.preventDefault(); act(); } }} onKeyUp={(e) => { if (e.key === " " || e.key === "Enter") release(); }} onBlur={release}>
              {shown ? shown.short : label || capText(a)}
            </button>
          );
        })}
      </div>
      {sticky && <p className={s.hint}>Shift, Ctrl and layer keys stay down until you click them again.</p>}
    </section>
  );
}
