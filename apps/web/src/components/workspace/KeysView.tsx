"use client";
import type { Action, Operation } from "@matterwright/ir";
import { useEffect, useMemo, useRef, useState } from "react";
import { bytes } from "../../lib/format";
import { actionLabel, KEY_NAME, MEDIA_LABEL, MOD_LABEL } from "../../lib/words";
import { DevicePlan } from "../DevicePlan";
import { Icon } from "../icons";
import { Segmented, StatusMark } from "../ui";
import { useWorkspace } from "./context";
import { DraftBar } from "./Inspector";
import { KeyRole, LayerTabs, layerAction } from "./KeyLayers";
import { ProposalPanel } from "./Proposal";
import s from "./KeysView.module.css";

type Event = "press" | "cw" | "ccw";
const EVENT: Record<Event, string> = { press: "When pressed", cw: "Turned right", ccw: "Turned left" };
const KEYS = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ", ..."0123456789", ...Array.from({ length: 24 }, (_, i) => `F${i + 1}`), "ENTER", "ESC", "TAB", "SPACE", "UP", "DOWN", "LEFT", "RIGHT", "BACKSPACE", "DELETE", "HOME", "END", "PAGEUP", "PAGEDOWN", "INSERT", "PRINTSCREEN", "CAPS_LOCK", "NUM_LOCK", ..."-=[]\\;'`,./"];
const CODE: Record<string, string> = { Enter: "ENTER", Escape: "ESC", Tab: "TAB", Space: "SPACE", ArrowUp: "UP", ArrowDown: "DOWN", ArrowLeft: "LEFT", ArrowRight: "RIGHT", Backspace: "BACKSPACE", Delete: "DELETE" };
const fromCode = (code: string) => CODE[code] ?? (/^Key[A-Z]$/.test(code) ? code[3]! : /^Digit\d$/.test(code) ? code[5]! : /^F\d{1,2}$/.test(code) ? code : null);
type Mod = keyof typeof MOD_LABEL;

export function KeysView() {
  const w = useWorkspace(), d = w.design;
  const controls = useMemo(() => d.components.filter((c) => /^(SW|ENC|DS)\d/.test(c.ref) && d.board.placements.some((p) => p.ref === c.ref)), [d]);
  const [picked, setPicked] = useState<string | null>(w.selected);
  const ref = picked && controls.some((c) => c.ref === picked) ? picked : controls[0]?.ref ?? null;
  const label = (r: string) => (w.draft.find((o) => o.op === "set_label" && o.ref === r) as { label: string } | undefined)?.label ?? d.components.find((c) => c.ref === r)?.label ?? r;
  const action = (r: string, e: Event): Action => (w.draft.find((o) => o.op === "set_binding" && o.ref === r && o.event === e) as Extract<Operation, { op: "set_binding" }> | undefined)?.action ?? d.firmware.bindings.find((b) => b.ref === r && b.event === e)?.action ?? { type: "none" };
  // Knobs do the same on every layer, so a layer has only keys to change.
  const [layer, setLayer] = useState(0), layers = d.firmware.layers ?? [], above = layer > 0 && !!ref?.startsWith("SW");
  // A modifier, a layer key and a key left as it is have nothing more to choose.
  const typed = (e: Event) => !ref || !["modifier", "layer", undefined].includes((above ? layerAction(d, w.draft, layer, ref)?.action : action(ref, e))?.type);
  const title = (w.draft.find((o) => o.op === "set_display_title") as { title: string } | undefined)?.title ?? d.firmware.display?.title ?? "";
  const events: Event[] = ref?.startsWith("ENC") ? ["ccw", "cw", "press"] : ["press"];

  if (w.proposal) return <div className={s.review}><ProposalPanel proposal={w.proposal} /></div>;
  return (
    <div className={s.keys}>
      <div className={s.device}>
        {layers.length > 0 && <LayerTabs layers={layers} value={layer} onChange={setLayer} />}
        <DevicePlan design={d} selected={ref} onSelect={setPicked} caption={(r) => (r.startsWith("DS") ? title || "Screen" : (layer > 0 && r.startsWith("SW") && layerAction(d, w.draft, layer, r)?.short) || label(r))} />
        {w.mode === "engineer" && <Firmware />}
      </div>
      <div className={s.editor}>
        <div className={s.fields}>
          {!ref && <p className="muted">This device has no keys, knobs or screen to set up.</p>}
          {ref?.startsWith("DS") && <><h2>Screen</h2><label className="field"><span>Title it shows</span><input className="input" maxLength={16} value={title} disabled={!w.editable} onChange={(e) => e.target.value.trim() && w.edit({ op: "set_display_title", title: e.target.value })} /><span className="hint">Up to 16 letters. The small screen shows English letters and numbers.</span></label></>}
          {ref && !ref.startsWith("DS") && <>
            <h2 className={w.mode === "creator" ? "sr" : undefined}>{label(ref)}</h2>
            <label className="field"><span>Name</span><LabelInput key={ref} value={label(ref)} disabled={!w.editable} onChange={(v) => w.edit({ op: "set_label", ref, label: v })} /></label>
            {d.firmware.matrix && ref.startsWith("SW") && <KeyRole value={above ? layerAction(d, w.draft, layer, ref)?.action ?? null : action(ref, "press")} layers={layers} base={!above} disabled={!w.editable} onChange={(a) => w.edit({ op: "set_binding", ref, event: "press", action: a, ...(above ? { layer } : {}) })} />}
            {events.filter((e) => typed(e)).map((e) => <ActionEditor key={ref + e + layer} title={EVENT[e]} value={above ? layerAction(d, w.draft, layer, ref)?.action ?? { type: "none" } : action(ref, e)} lights={d.firmware.leds.map((l) => l.ref)} pages={!!d.firmware.display} disabled={!w.editable} onChange={(a) => w.edit({ op: "set_binding", ref, event: e, action: a, ...(above ? { layer } : {}) })} />)}
          </>}
        </div>
        <DraftBar />
      </div>
    </div>
  );
}

function LabelInput({ value, onChange, disabled }: { value: string; onChange: (v: string) => void; disabled: boolean }) {
  const [text, setText] = useState(value);
  return <input className="input" maxLength={12} value={text} disabled={disabled} onChange={(e) => { setText(e.target.value); if (e.target.value.trim()) onChange(e.target.value.trim()); }} onBlur={() => { if (!text.trim()) setText(value); }} />;
}

function ActionEditor({ title, value, onChange, lights, pages, disabled }: { title: string; value: Action; onChange: (a: Action) => void; lights: string[]; pages: boolean; disabled: boolean }) {
  const [listening, setListening] = useState(false);
  const cap = useRef<HTMLButtonElement>(null);
  const kinds = [{ value: "key", label: "Shortcut" }, { value: "media", label: "Media" }, ...(lights.length ? [{ value: "led_toggle", label: "Light" }] : []), ...(pages ? [{ value: "next_page", label: "Screen page" }] : []), { value: "none", label: "Nothing" }] as { value: Action["type"]; label: string }[];
  const setKind = (t: Action["type"]) => onChange(t === "key" ? { type: "key", mods: ["ctrl"], key: "C" } : t === "media" ? { type: "media", usage: "play_pause" } : t === "led_toggle" ? { type: "led_toggle", ref: lights[0]! } : { type: t } as Action);

  // Listen in the capture phase so the pressed shortcut is recorded instead of doing its usual job.
  useEffect(() => {
    if (!listening) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault(); e.stopPropagation();
      const key = fromCode(e.code);
      if (!key) return;
      const mods = ([["ctrl", e.ctrlKey], ["shift", e.shiftKey], ["alt", e.altKey], ["gui", e.metaKey]] as [Mod, boolean][]).filter(([, on]) => on).map(([m]) => m);
      onChange({ type: "key", mods, key });
      setListening(false);
      cap.current?.focus();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [listening, onChange]);

  return (
    <fieldset className={s.action} disabled={disabled}>
      <legend>{title}</legend>
      <Segmented label={`${title}: kind of action`} value={value.type} options={kinds} onChange={setKind} disabled={disabled} />
      {value.type === "key" && <>
        <button ref={cap} type="button" className={`${s.capture} ${listening ? s.listening : ""}`} aria-label={listening ? "Press the keys now" : `Shortcut: ${actionLabel(value)}. Press to record a new one`} onClick={() => setListening(!listening)} onBlur={() => setListening(false)}>
          {listening ? <span>Press the keys now</span> : <>{value.mods.map((m) => <kbd key={m}>{MOD_LABEL[m]}</kbd>)}<kbd>{KEY_NAME[value.key] ?? value.key}</kbd><span className={s.change}>Record</span></>}
        </button>
        <div className={s.manual}>
          {(Object.keys(MOD_LABEL) as Mod[]).map((m) => <button key={m} type="button" className={s.mod} aria-pressed={value.mods.includes(m)} onClick={() => onChange({ ...value, mods: value.mods.includes(m) ? value.mods.filter((x) => x !== m) : (Object.keys(MOD_LABEL) as Mod[]).filter((x) => x === m || value.mods.includes(x)) })}>{MOD_LABEL[m]}</button>)}
          <label><span className="sr">Key</span><select className="input" value={value.key} onChange={(e) => onChange({ ...value, key: e.target.value })}>{(KEYS.includes(value.key) ? KEYS : [value.key, ...KEYS]).map((k) => <option key={k} value={k}>{KEY_NAME[k] ?? k}</option>)}</select></label>
        </div>
      </>}
      {value.type === "media" && <div className={s.media}>{(Object.keys(MEDIA_LABEL) as (keyof typeof MEDIA_LABEL)[]).map((u) => <button key={u} type="button" aria-pressed={value.usage === u} onClick={() => onChange({ type: "media", usage: u })}>{MEDIA_LABEL[u]}</button>)}</div>}
      {value.type === "led_toggle" && lights.length > 1 && <label className="field"><span>Which light</span><select className="input" value={value.ref} onChange={(e) => onChange({ type: "led_toggle", ref: e.target.value })}>{lights.map((l, i) => <option key={l} value={l}>Light {i + 1}</option>)}</select></label>}
      {value.type === "next_page" && <p className="hint">Shows the next page on the device's own screen. Nothing is sent to the computer.</p>}
      {value.type === "none" && <p className="hint">This does nothing for now.</p>}
    </fieldset>
  );
}

function Firmware() {
  const { revision, mode, go } = useWorkspace();
  const build = revision.nodes.find((n) => n.kind === "fw.build"), test = revision.nodes.find((n) => n.kind === "verify.firmware");
  const files = revision.artifacts.filter((a) => a.node === "fw.build");
  const uf2 = files.find((a) => a.name.endsWith(".uf2"));
  const results = revision.evidence.filter((e) => e.checkId.startsWith("fw."));
  // Lights and sensors are tested only when the device has them, so an absent one must not colour the summary.
  const part = (re: RegExp) => revision.design.components.some((c) => re.test(c.ref));
  const has = { "fw.buttons": part(/^SW\d/), "fw.encoder": part(/^ENC\d/), "fw.display": !!revision.design.firmware.display, "fw.leds": revision.design.firmware.leds.length > 0, "fw.sensor": revision.design.firmware.sensors.some((x) => x.driver === "sht4x") } as Record<string, boolean>;
  const run = results.filter((e) => e.result !== "NOT_RUN" || has[e.checkId] !== false);
  const worst = run.find((e) => e.result === "FAIL") ?? run.find((e) => e.result !== "PASS") ?? run[0];
  const line = build?.status === "succeeded" ? `Compiled${build.reused ? ", reused from an earlier version" : ""}` : build?.status === "running" ? "Compiling now" : build?.status === "failed" ? `Did not compile. ${build.error?.message ?? ""}` : "Not compiled yet";
  return (
    <div className={s.firmware}>
      <div><h3>Firmware</h3><p>{line}</p>{test?.status === "running" ? <p className="muted small">Being tested in the emulator</p> : worst ? <p className="small"><StatusMark result={worst.result} size={15} label /> <button type="button" className="link" onClick={() => go("checks")}>{run.length} firmware checks</button></p> : null}</div>
      <div className={s.files}>
        {uf2 && <a className="btn btn-main" href={uf2.url} download={uf2.name}><Icon name="download" /> Firmware file</a>}
        {files.filter((a) => a !== uf2 && (mode === "engineer" || /source|\.zip$|\.c$/i.test(a.kind + a.name))).map((a) => <a key={a.id} className="btn" href={a.url} download={a.name}>{mode === "engineer" ? a.name : "Source code"} <span className="muted small dim">{bytes(a.size)}</span></a>)}
        {uf2 && <p className="hint">Hold the button on the controller while you plug it in, then copy the file to the drive that appears.</p>}
      </div>
    </div>
  );
}
