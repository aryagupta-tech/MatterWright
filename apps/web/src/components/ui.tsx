"use client";
import type { CheckResult } from "@matterwright/ir";
import { useEffect, useId, useRef, type ReactNode } from "react";
import { ApiFailure } from "../lib/api";
import { RESULT } from "../lib/words";
import { Icon } from "./icons";
import s from "./ui.module.css";

/**
 * Check status by shape, so it never depends on colour: filled tick, filled
 * cross, dashed ring (not run), slashed ring (cannot be checked), half ring
 * (waiting for a person). Only a real pass is ever green.
 */
export function StatusMark({ result, size = 18, label }: { result: CheckResult; size?: number; label?: boolean }) {
  const r = RESULT[result];
  const ring = { cx: 9, cy: 9, r: 7.25, fill: "none", stroke: "currentColor", strokeWidth: 1.5 };
  const mark = (
    <svg width={size} height={size} viewBox="0 0 18 18" className={s[`mark_${r.tone}`]} role={label ? undefined : "img"} aria-label={label ? undefined : r.label} aria-hidden={label ? true : undefined}>
      {r.tone === "pass" && <><circle cx="9" cy="9" r="8" fill="currentColor" /><path d="M5 9.4l2.7 2.7L13 6.5" stroke="var(--sheet)" strokeWidth="1.8" fill="none" /></>}
      {r.tone === "fail" && <><path d="M5.7 1h6.6L17 5.7v6.6L12.3 17H5.7L1 12.3V5.7Z" fill="currentColor" /><path d="M6 6l6 6M12 6l-6 6" stroke="var(--sheet)" strokeWidth="1.8" /></>}
      {r.tone === "idle" && <circle {...ring} strokeDasharray="2.6 2.2" />}
      {r.tone === "off" && <><circle {...ring} /><path d="M4 14L14 4" stroke="currentColor" strokeWidth="1.5" /></>}
      {r.tone === "review" && <><circle {...ring} /><path d="M9 1.75a7.25 7.25 0 0 1 0 14.5Z" fill="currentColor" /></>}
    </svg>
  );
  return label ? <span className={s.status}>{mark}<span>{r.label}</span></span> : mark;
}

/** A dimension line with its value set into the break, the way a drawing states a size. */
export function Dimension({ children, className = "", vertical = false }: { children: ReactNode; className?: string; vertical?: boolean }) {
  return <span className={`${vertical ? s.dimV : s.dimH} dim ${className}`}><i aria-hidden="true" /><span>{children}</span><i aria-hidden="true" /></span>;
}

export function Notice({ tone = "info", children, action }: { tone?: "info" | "fail" | "mark"; children: ReactNode; action?: ReactNode }) {
  return <div className={`notice ${tone === "fail" ? "notice-fail" : tone === "mark" ? "notice-mark" : ""}`} role={tone === "fail" ? "alert" : "status"}><div className="grow">{children}</div>{action}</div>;
}

const ADVICE: Record<string, string> = {
  stale_head: "Someone else changed this design while you were working. The latest version is on screen now; make your change again.",
  unauthenticated: "This session has ended. Start a new design from the front page.",
};
/** Errors say what happened and what to do next. */
export function Trouble({ error, retry }: { error: unknown; retry?: () => void }) {
  if (!error) return null;
  const text = error instanceof ApiFailure ? ADVICE[error.code] ?? error.message : "Something went wrong on this page. Reloading usually fixes it.";
  return <Notice tone="fail" action={retry && !(error instanceof ApiFailure && error.code === "quota") && <button type="button" className="btn btn-sm" onClick={retry}>Try again</button>}><p>{text}</p></Notice>;
}

export function Segmented<T extends string>({ label, value, options, onChange, disabled }: { label: string; value: T; options: { value: T; label: ReactNode; title?: string }[]; onChange: (v: T) => void; disabled?: boolean }) {
  const move = (e: React.KeyboardEvent, i: number) => {
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = (i + step + options.length) % options.length;
    onChange(options[next]!.value);
    (e.currentTarget.parentElement?.children[next] as HTMLElement | undefined)?.focus();
  };
  return (
    <div className="seg" role="radiogroup" aria-label={label}>
      {options.map((o, i) => (
        <button key={o.value} type="button" role="radio" aria-checked={o.value === value} title={o.title} disabled={disabled} tabIndex={o.value === value || (!options.some((x) => x.value === value) && i === 0) ? 0 : -1} onKeyDown={(e) => move(e, i)} onClick={() => onChange(o.value)}>{o.label}</button>
      ))}
    </div>
  );
}

export function Slider({ label, value, min, max, step = 1, unit = "", format, onChange, disabled, hideLabel }: { label: string; value: number; min: number; max: number; step?: number; unit?: string; format?: (v: number) => string; onChange: (v: number) => void; disabled?: boolean; hideLabel?: boolean }) {
  const id = useId();
  const text = format ? format(value) : `${Math.round(value * 100) / 100}${unit ? ` ${unit}` : ""}`;
  return (
    <div className={s.sliderRow}>
      <label htmlFor={id} className={hideLabel ? "sr" : undefined}>{label}</label>
      {!hideLabel && <output htmlFor={id} className="dim">{text}</output>}
      <input id={id} className="slider" type="range" min={min} max={max} step={step} value={value} aria-valuetext={text} disabled={disabled} onChange={(e) => onChange(Number(e.target.value))} />
    </div>
  );
}

export function Stepper({ label, value, min, max, onChange, disabled }: { label: string; value: number; min: number; max: number; onChange: (v: number) => void; disabled?: boolean }) {
  return (
    <div className={s.stepper} role="group" aria-label={label}>
      <span>{label}</span>
      <button type="button" aria-label={`Fewer: ${label.toLowerCase()}`} disabled={disabled || value <= min} onClick={() => onChange(value - 1)}><Icon name="minus" size={14} /></button>
      <output className="dim" aria-live="polite">{value}</output>
      <button type="button" aria-label={`More: ${label.toLowerCase()}`} disabled={disabled || value >= max} onClick={() => onChange(value + 1)}><Icon name="plus" size={14} /></button>
    </div>
  );
}

export function Sheet({ title, open, onClose, children }: { title: string; open: boolean; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} className="sheet" aria-labelledby={id} onClose={onClose} onClick={(e) => { if (e.target === ref.current) onClose(); }}>
      {open && <><div className="sheet-head"><h2 id={id} style={{ fontSize: "var(--t-lg)" }}>{title}</h2><button type="button" className="btn btn-quiet btn-icon btn-sm" aria-label="Close" onClick={onClose}><Icon name="close" /></button></div><div className="sheet-body">{children}</div></>}
    </dialog>
  );
}

export function Spinner({ size = 16 }: { size?: number }) {
  return <svg className="turning" width={size} height={size} viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" strokeOpacity=".25" strokeWidth="1.5" /><path d="M8 1.75A6.25 6.25 0 0 1 14.25 8" fill="none" stroke="currentColor" strokeWidth="1.5" /></svg>;
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return <div className={s.empty}><h3>{title}</h3>{children && <p>{children}</p>}{action}</div>;
}
