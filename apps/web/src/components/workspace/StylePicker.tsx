"use client";
import { useState } from "react";
import type { CaseStyle } from "../../lib/caseStyles";
import s from "./StylePicker.module.css";

type Colours = { body: string; base: string; accent: string };

/** Case styles as pictures. Works from any table of styles, so new ones need no change here. */
export function StylePicker({ styles, value, colours, disabled, onChange }: { styles: readonly CaseStyle[]; value: string; colours: Colours; disabled?: boolean; onChange: (id: CaseStyle["id"]) => void }) {
  return (
    <div className={s.styles} role="radiogroup" aria-label="Case style">
      {styles.map((x) => (
        <button key={x.id} type="button" role="radio" aria-checked={x.id === value} title={x.about} disabled={disabled} onClick={() => onChange(x.id)}>
          <Picture id={x.id} colours={colours} /><span>{x.name}<span className="sr">. {x.about}</span></span>
        </button>
      ))}
    </div>
  );
}

function Picture({ id, colours: c }: { id: string; colours: Colours }) {
  const [missing, setMissing] = useState(false);
  if (!missing) return <img src={`/styles/${id}.webp`} alt="" loading="lazy" decoding="async" onError={() => setMissing(true)} />;
  // A side view: the slope and the corners are what tell the styles apart.
  const r = id === "crisp" ? 1 : 7, slope = id === "wedge" ? 11 : 0;
  return (
    <svg viewBox="0 0 80 48" aria-hidden="true">
      <path d={`M8 38V${17 + slope + r}q0 ${-r} ${r} ${-r - slope * 0.1}L${72 - r} 17q${r} 0 ${r} ${r}V38Z`} fill={c.body} stroke="currentColor" />
      <path d="M8 31H72V36q0 4-4 4H12q-4 0-4-4Z" fill={c.base} stroke="currentColor" />
      <path d={`M50 ${17 + slope * 0.3}v-7h11v7Z`} fill={c.accent} stroke="currentColor" />
    </svg>
  );
}
