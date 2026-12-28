import type { Firmware } from "@matterwright/ir";
import type { EmulatedDevice } from "../components/workspace/TryView";

/** SYNTHETIC stand-in for development. It plays back the design's bindings and runs no firmware. */
export function sampleDevice(fw: Firmware): EmulatedDevice {
  const on: Record<string, Set<(e: never) => void>> = {};
  const emit = (k: string, e: unknown) => on[k]?.forEach((f) => (f as (e: unknown) => void)(e));
  const t0 = performance.now(), t = () => performance.now() - t0;
  const w = fw.display?.width ?? 128, h = fw.display?.height ?? 64;
  let page = 0, volume = 40, fb: Uint8Array = new Uint8Array(w * h);
  const paint = () => {
    const c = document.createElement("canvas"); c.width = w; c.height = h;
    const g = c.getContext("2d", { willReadFrequently: true })!;
    g.fillStyle = "#fff"; g.font = "bold 13px monospace"; g.textBaseline = "top";
    g.fillText(fw.display?.title ?? "", 2, 4);
    g.fillRect(0, 21, w, 1);
    if (page === 0) { g.font = "11px monospace"; g.fillText("Volume", 2, 29); g.fillRect(2, 46, 124, 1); g.fillRect(2, 58, 124, 1); g.fillRect(2, 46, 1, 13); g.fillRect(125, 46, 1, 13); g.fillRect(4, 48, volume * 1.2, 9); } else { g.font = "11px monospace"; g.fillText("Page 2", 2, 34); }
    const px = g.getImageData(0, 0, w, h).data;
    fb = Uint8Array.from({ length: w * h }, (_, i) => (px[i * 4 + 3]! > 120 ? 1 : 0));
    emit("display", { framebuffer: fb, width: w, height: h, on: true });
  };
  const act = (ref: string, event: string) => {
    const a = fw.bindings.find((b) => b.ref === ref && b.event === event)?.action;
    if (a?.type === "key") emit("hid", { t: t(), type: "keyboard", keys: [...a.mods, a.key] });
    if (a?.type === "media") { emit("hid", { t: t(), type: "consumer", keys: [a.usage] }); if (a.usage === "volume_up") volume = Math.min(100, volume + 4); if (a.usage === "volume_down") volume = Math.max(0, volume - 4); }
    if (a?.type === "next_page") page ^= 1;
    if (event === "press" && fw.buzzer) emit("buzzer", { hz: fw.buzzer.toneHz });
    if (fw.display) paint();
  };
  return {
    start: () => { setTimeout(() => { emit("usb", { t: t() }); if (fw.display) paint(); }, 200); }, stop: () => undefined, reset: () => undefined, speed: 1,
    press: (r) => act(r, "press"), release: () => undefined, turn: (r, n) => { for (let i = 0; i < Math.abs(n); i++) act(r, n > 0 ? "cw" : "ccw"); return 0; },
    setClimate: () => undefined, setLight: () => undefined, framebuffer: () => fb,
    on: (k: string, f: (e: never) => void) => { (on[k] ??= new Set()).add(f); return () => { on[k]?.delete(f); }; },
  } as EmulatedDevice;
}
