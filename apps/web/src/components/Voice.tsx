"use client";
import { useRef } from "react";
import { MAX_RECORDING_S } from "../lib/languages";
import type { useRecorder } from "../lib/voice";
import { Icon } from "./icons";
import { Spinner } from "./ui";
import s from "./Voice.module.css";

type Recorder = Omit<ReturnType<typeof useRecorder>, never>;

/** Hold to talk, or tap once to start and again to stop. Space and Enter toggle. */
export function TalkButton({ rec, big = false, disabled }: { rec: Recorder; big?: boolean; disabled?: boolean }) {
  /** When this press started the recording; 0 if it did not. */
  const startedAt = useRef(0);
  const on = rec.state === "recording" || rec.state === "starting";
  const label = rec.state === "transcribing" ? "Writing it down" : on ? "Stop" : "Hold to talk";
  return (
    <button
      type="button" className={`btn ${big ? s.big : "btn-icon"} ${on ? s.on : ""}`} disabled={disabled || rec.state === "transcribing"} aria-pressed={on} aria-label={big ? undefined : label} title={big ? undefined : "Hold to talk, or tap to start and stop"}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        startedAt.current = on ? 0 : performance.now();
        if (!on) void rec.start();
      }}
      onPointerUp={() => {
        // Released while the browser was still asking for permission: keep going once it is granted.
        if (rec.state !== "recording") return;
        const tapped = startedAt.current && performance.now() - startedAt.current < 450;
        if (!tapped) rec.stop();
      }}
      onPointerCancel={() => { if (startedAt.current) rec.stop(); }}
      onClick={(e) => { if (e.detail === 0) { if (on) rec.stop(); else void rec.start(); } }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {rec.state === "transcribing" ? <Spinner /> : <Icon name={on ? "stop" : "mic"} size={big ? 18 : 16} />}
      {big && <span>{label}</span>}
    </button>
  );
}

/** Recording time shown as a dimension line growing toward the 30 second limit. */
export function RecordingLine({ rec }: { rec: Recorder }) {
  if (rec.state !== "recording" && rec.state !== "starting") return null;
  const pct = Math.min(100, (rec.seconds / MAX_RECORDING_S) * 100);
  return (
    <div className={s.line} role="timer" aria-label={`Recording, ${Math.floor(rec.seconds)} of ${MAX_RECORDING_S} seconds`}>
      <div className={s.track}><div className={s.fill} style={{ width: `${pct}%`, height: `${4 + rec.level * 22}px` }} /></div>
      <span className="dim">{Math.floor(rec.seconds)} of {MAX_RECORDING_S} s</span>
    </div>
  );
}
