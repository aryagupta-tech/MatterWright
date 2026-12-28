"use client";
import type { Firmware } from "@matterwright/ir";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { LiveState } from "../../three/ProductScene";
import { call } from "../../lib/api";
import { updateLayers, type LayerState } from "../../lib/keyBindings";
import { useMedia } from "../../lib/hooks";
import { actionLabel, KEY_NAME, MEDIA_LABEL, MOD_LABEL } from "../../lib/words";
import { Icon } from "../icons";
import { Empty, Slider, Spinner } from "../ui";
import { useWorkspace } from "./context";
import { KeyboardPad } from "./KeyboardPad";
import { ProductScene, useAssembly } from "./ProductView";
import s from "./TryView.module.css";

/** The part of @matterwright/emulator this screen uses. */
export interface EmulatedDevice {
  start(): void; stop(): void; reset(): void;
  press(ref: string): void; release(ref: string): void; turn(ref: string, detents: number): number;
  setClimate(tempC: number, rh: number): void; setLight(lux: number): void;
  framebuffer(): Uint8Array;
  readonly speed: number;
  on(event: "hid", f: (e: { t: number; type: "keyboard" | "consumer"; keys: string[] }) => void): () => void;
  on(event: "display", f: (e: { framebuffer: Uint8Array; width: number; height: number; on: boolean }) => void): () => void;
  on(event: "led", f: (e: { ref: string; brightness: number }) => void): () => void;
  on(event: "buzzer", f: (e: { hz: number }) => void): () => void;
  on(event: "log", f: (e: { t: number; line: string; fields: Record<string, string> }) => void): () => void;
  on(event: "usb", f: (e: { t: number }) => void): () => void;
  on(event: "state", f: (e: { state: string; reason: string }) => void): () => void;
}
async function boot(uf2Url: string | null, firmware: Firmware): Promise<EmulatedDevice> {
  if (process.env.NODE_ENV !== "production" && process.env.NEXT_PUBLIC_MW_MOCK === "1") return (await import("../../mock/emulator")).sampleDevice(firmware);
  const [{ createDevice }, bin] = await Promise.all([import("@matterwright/emulator"), call((a) => a.bytes(uf2Url!))]);
  return createDevice({ uf2: new Uint8Array(bin), firmware });
}
const sampleMode = process.env.NODE_ENV !== "production" && process.env.NEXT_PUBLIC_MW_MOCK === "1";

const spoken = (k: string) => MOD_LABEL[k as keyof typeof MOD_LABEL] ?? MEDIA_LABEL[k as keyof typeof MEDIA_LABEL] ?? KEY_NAME[k] ?? k;
interface Sent { id: number; t: number; text: string; times: number }

export function TryView() {
  const w = useWorkspace(), { design, revision } = w;
  const uf2 = revision.artifacts.find((a) => a.name.endsWith(".uf2"))?.url ?? null;
  const glb = useAssembly();
  const [state, setState] = useState<"starting" | "running" | "failed" | "stopped">("starting");
  const [why, setWhy] = useState("");
  const [usb, setUsb] = useState(false);
  const [sent, setSent] = useState<Sent[]>([]);
  const [log, setLog] = useState<string[]>([]);
  const [pressed, setPressed] = useState<ReadonlySet<string>>(new Set());
  const [layers, setLayers] = useState<LayerState>(new Map());
  const [turns, setTurns] = useState<Record<string, number>>({});
  const [lights, setLights] = useState<Record<string, number>>({});
  const [climate, setClimate] = useState({ t: 24, h: 55 });
  const [lux, setLux] = useState(300);
  const [beeps, setBeeps] = useState(0);
  const room = useRef({ ...climate, lux });
  room.current = { ...climate, lux };
  const touch = useMedia("(pointer: coarse)");
  const [frame, setFrame] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const device = useRef<EmulatedDevice | null>(null);
  const count = useRef(0);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const preview = useRef<HTMLCanvasElement>(null);
  const fw = design.firmware, hasDisplay = !!fw.display, air = fw.sensors.some((x) => x.driver === "sht4x"), bright = fw.sensors.some((x) => x.driver === "bh1750"), can = !!uf2 || sampleMode;

  useEffect(() => {
    if (!can) return;
    let gone = false, d: EmulatedDevice | null = null;
    const undo: (() => void)[] = [];
    setState("starting"); setUsb(false); setSent([]); setLog([]); setLights({}); setTurns({}); setPressed(new Set()); setLayers(new Map()); setBeeps(0);
    if (fw.display) { const c = document.createElement("canvas"); c.width = fw.display.width * 4; c.height = fw.display.height * 4; canvas.current = c; }
    boot(uf2, fw).then((dev) => {
      if (gone) { dev.stop(); return; }
      d = device.current = dev;
      undo.push(
        dev.on("hid", (e) => {
          if (!e.keys.length) return; // the release report
          const text = e.keys.map(spoken).join(" + ");
          setSent((l) => (l[0]?.text === text && e.t - l[0].t < 1500 ? [{ ...l[0], t: e.t, times: l[0].times + 1 }, ...l.slice(1)] : [{ id: ++count.current, t: e.t, text, times: 1 }, ...l].slice(0, 40)));
        }),
        dev.on("display", (e) => { draw(canvas.current, e.framebuffer, e.width, e.height); draw(preview.current, e.framebuffer, e.width, e.height); setFrame((n) => n + 1); }),
        dev.on("led", (e) => setLights((l) => ({ ...l, [e.ref]: e.brightness }))),
        dev.on("buzzer", (e) => { if (e.hz > 0) setBeeps((n) => n + 1); }),
        dev.on("log", (e) => {
          if (fw.matrix) setLayers((previous) => updateLayers(previous, e.fields));
          setLog((l) => [...l, `${(e.t / 1000).toFixed(3)}  ${e.line}`].slice(-200));
        }),
        dev.on("usb", () => setUsb(true)),
        dev.on("state", (e) => { if (e.state !== "running") { setState("failed"); setWhy(e.reason); } }),
      );
      // The room the sliders show is the room the sensor feels from the first reading.
      if (air) dev.setClimate(room.current.t, room.current.h);
      if (bright) dev.setLight(room.current.lux);
      dev.start();
      setState("running");
    }).catch((e: unknown) => { if (!gone) { setState("failed"); setWhy(e instanceof Error ? e.message : String(e)); } });
    return () => { gone = true; undo.forEach((f) => f()); d?.stop(); device.current = null; };
  }, [uf2, fw, can, attempt, air, bright]);

  // The emulator would otherwise keep a background tab busy.
  useEffect(() => { const f = () => { if (document.hidden) device.current?.stop(); else device.current?.start(); }; document.addEventListener("visibilitychange", f); return () => document.removeEventListener("visibilitychange", f); }, []);

  const press = useCallback((ref: string, down: boolean) => {
    try { if (down) device.current?.press(ref); else device.current?.release(ref); } catch { return; }
    setPressed((p) => { const n = new Set(p); if (down) n.add(ref); else n.delete(ref); return n; });
  }, []);
  const turn = useCallback((ref: string, steps: number) => { try { device.current?.turn(ref, steps); } catch { return; } setTurns((t) => ({ ...t, [ref]: (t[ref] ?? 0) + steps })); }, []);
  const live = useMemo<LiveState>(() => ({ pressed, turns, lights, screen: hasDisplay && canvas.current ? { canvas: canvas.current, version: frame } : null }), [pressed, turns, lights, frame, hasDisplay]);

  if (!can) {
    const b = revision.nodes.find((n) => n.kind === "fw.build");
    return <div className="page"><Empty title={revision.status === "building" ? "The firmware is still being made" : "There is no firmware to run yet"} action={<button type="button" className="btn" onClick={() => w.go("product")}>Back to the product</button>}>{b?.error?.message ?? "You can press its keys here as soon as the firmware has been compiled."}</Empty></div>;
  }
  const controls = design.components.filter((c) => /^(SW|ENC)\d/.test(c.ref)), grid = !!fw.matrix;
  const keys = controls.some((c) => c.ref.startsWith("SW")), knob = controls.some((c) => c.ref.startsWith("ENC"));
  const how = [
    keys && (touch ? "Tap the keys." : "Click the keys."),
    knob && (touch ? "Turn the knob with the minus and plus buttons." : "Scroll over the knob to turn it."),
    !controls.length && (fw.sensors.length ? "Move the sliders to change the room." : "It runs by itself."),
  ].filter(Boolean).join(" ");
  // Without a screen the readings are only visible in what the device sends.
  const latest = (re: RegExp) => [...log].reverse().map((l) => re.exec(l)).find(Boolean);
  const warm = !hasDisplay && air ? latest(/ev=climate .*t_c100=(-?\d+) rh_c100=(\d+)/) : null, lit = !hasDisplay && bright ? latest(/ev=light .*lux_x10=(\d+)/) : null;
  const reading = [warm && `${(Number(warm[1]) / 100).toFixed(1)} °C, ${(Number(warm[2]) / 100).toFixed(0)} %`, lit && `${(Number(lit[1]) / 10).toFixed(0)} lux`].filter(Boolean).join(", ");
  const does = (ref: string, ev: "press" | "cw" | "ccw") => actionLabel(fw.bindings.find((b) => b.ref === ref && b.event === ev)?.action);
  const hold = (ref: string) => ({
    onPointerDown: (e: React.PointerEvent) => { (e.currentTarget as Element).setPointerCapture(e.pointerId); press(ref, true); }, onPointerUp: () => press(ref, false), onPointerCancel: () => press(ref, false),
    onKeyDown: (e: React.KeyboardEvent) => { if ((e.key === " " || e.key === "Enter") && !e.repeat) { e.preventDefault(); press(ref, true); } }, onKeyUp: (e: React.KeyboardEvent) => { if (e.key === " " || e.key === "Enter") press(ref, false); }, onBlur: () => { if (pressed.has(ref)) press(ref, false); },
  });
  return (
    <div className={`${s.try} ${grid ? s.wide : ""}`}>
      <div className={s.stage}>
        <ProductScene design={design} glbUrl={glb} sizes={false} live={live} onPress={press} onTurn={turn} label={`${design.product.name}, running in an emulator. ${controls.length ? "Use the buttons beside it to work its controls." : ""}`} />
        <p className={s.label}>{sampleMode ? "Sample behaviour, no firmware is running" : "Emulated, not physical testing"}</p>
        {state === "starting" && <p className={s.boot} role="status"><Spinner /> Starting the firmware</p>}
        <p className={s.how}>{how}</p>
      </div>
      {grid && <KeyboardPad design={design} layers={layers} pressed={pressed} onPress={press} />}
      <aside className={s.side} aria-label="Device in the emulator">
        {state === "failed" && <div className="notice notice-fail" role="alert"><div className="grow"><p><strong>The firmware stopped.</strong></p><p>{why}</p></div></div>}
        {!hasDisplay && fw.sensors.length > 0 && <section><h3>What it sends over USB</h3><p role="status">{reading ? <strong>{reading}</strong> : <span className="muted">Waiting for the first reading</span>}</p></section>}
        {controls.length > 0 && <section>
          <div className="row between"><h3>What the computer receives</h3>{sent.length > 0 && <button type="button" className="link small" onClick={() => setSent([])}>Clear</button>}</div>
          <ol className={s.sent} aria-live="polite">
            {!sent.length && <li className={s.nothing}>{usb || sampleMode ? "Nothing yet" : state === "running" ? "Connecting over USB" : "Nothing yet"}</li>}
            {sent.slice(0, 5).map((x) => <li key={x.id}><strong>{x.text}</strong>{x.times > 1 && <span className="dim"> × {x.times}</span>}<span className="muted dim small">{(x.t / 1000).toFixed(1)} s</span></li>)}
          </ol>
        </section>}
        {controls.length > 0 && <section><div className="row between"><h3>Controls</h3><button type="button" className="link small" onClick={() => w.go("keys")}>Change what they do</button></div>
          <ul className={s.controls}>{controls.filter((c) => !grid || c.ref.startsWith("ENC")).map((c) => c.ref.startsWith("ENC") ? (
            <li key={c.ref} className={s.knob}><button type="button" aria-label={`Turn ${c.label ?? "knob"} left: ${does(c.ref, "ccw")}`} onClick={() => turn(c.ref, -1)}><Icon name="minus" /></button><button type="button" className={s.press} aria-pressed={pressed.has(c.ref)} {...hold(c.ref)}><span>{c.label ?? "Knob"}</span><small>{does(c.ref, "press")}</small></button><button type="button" aria-label={`Turn ${c.label ?? "knob"} right: ${does(c.ref, "cw")}`} onClick={() => turn(c.ref, 1)}><Icon name="plus" /></button></li>
          ) : <li key={c.ref}><button type="button" className={s.press} aria-pressed={pressed.has(c.ref)} {...hold(c.ref)}><span>{c.label ?? c.ref}</span><small>{does(c.ref, "press")}</small></button></li>)}</ul>
        </section>}
        {hasDisplay && <section><h3 className={w.mode === "creator" ? "sr" : undefined}>Its screen</h3><canvas ref={preview} className={s.oled} width={fw.display!.width * 4} height={fw.display!.height * 4} role="img" aria-label="The picture the firmware is drawing on the screen" /></section>}
        {fw.buzzer && <section><h3>Buzzer</h3><p role="status">{beeps ? `Beeped ${beeps} ${beeps === 1 ? "time" : "times"}` : <span className="muted">Quiet</span>}</p></section>}
        {fw.sensors.length > 0 && <section><h3>Pretend the room is</h3>
          {air && <><Slider label="Temperature" value={climate.t} min={-10} max={60} step={0.5} unit="°C" onChange={(t) => { setClimate({ ...climate, t }); device.current?.setClimate(t, climate.h); }} /><Slider label="Humidity" value={climate.h} min={0} max={100} unit="%" onChange={(h) => { setClimate({ ...climate, h }); device.current?.setClimate(climate.t, h); }} /></>}
          {bright && <Slider label="Brightness" value={lux} min={0} max={1000} step={10} unit="lux" onChange={(v) => { setLux(v); device.current?.setLight(v); }} />}
        </section>}
        {(w.mode === "engineer" || state === "failed") && <section className={s.foot}>
          <button type="button" className="btn btn-sm" onClick={() => setAttempt((n) => n + 1)}>Unplug and plug in again</button>
          {!sampleMode && <p className="hint">This is the same compiled file you would put on the device. It cannot show how a key feels, or faults in soldering and wiring.</p>}
        </section>}
        {w.mode === "engineer" && <details className={s.log}><summary>Firmware log, {log.length} lines</summary><pre>{log.slice(-80).join("\n") || "No output yet"}</pre></details>}
      </aside>
    </div>
  );
}

/** One canvas pixel block per OLED dot, with a hair of dark between dots like the real panel. */
function draw(c: HTMLCanvasElement | null, fb: Uint8Array, w: number, h: number) {
  const g = c?.getContext("2d");
  if (!c || !g || fb.length < w * h) return;
  const k = c.width / w;
  g.fillStyle = "#05080a"; g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = "#dff3ff";
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (fb[y * w + x]) g.fillRect(x * k, y * k, k - 0.5, k - 0.5);
}
