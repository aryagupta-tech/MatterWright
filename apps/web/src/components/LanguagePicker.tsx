"use client";
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { htmlLang, LANGUAGES, languageOf, textDir, type Language } from "../lib/languages";
import { Icon } from "./icons";
import { Postcard } from "./Postcard";
import s from "./LanguagePicker.module.css";

export function LanguagePicker({ value, onChange, className, compact = false }: {
  value: string; onChange: (code: string) => void; className?: string; compact?: boolean;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const search = useRef({ text: "", time: 0 });
  const selected = languageOf(value) ?? LANGUAGES[0]!;
  const [active, setActive] = useState<Language | null>(null);
  const [preview, setPreview] = useState<Language | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const highlighted = preview ?? active;
  const open = active !== null;
  const visible = open || confirmed;

  function close() {
    setActive(null);
    setPreview(null);
    setConfirmed(false);
    search.current.text = "";
  }

  function choose(language: Language) {
    close();
    if (language !== selected) {
      onChange(language.code);
      setConfirmed(!compact);
    }
    trigger.current?.focus({ preventScroll: true });
  }

  // Keep the list clear of the viewport edges, including in the narrow chat panel.
  useLayoutEffect(() => {
    if (!visible) return;
    const button = trigger.current!, panel = popup.current!;
    function position() {
      const rect = button.getBoundingClientRect();
      const below = window.innerHeight - rect.bottom;
      const above = compact || (below < 394 && rect.top > below);
      if (compact) {
        panel.style.right = Math.max(8, window.innerWidth - rect.right) + "px";
        panel.style.bottom = window.innerHeight - rect.bottom + "px";
        panel.style.maxHeight = rect.bottom - 8 + "px";
        panel.style.transformOrigin = "right bottom";
        return;
      }
      panel.style.left = Math.max(8, Math.min(rect.left, document.documentElement.clientWidth - panel.offsetWidth - 8)) + "px";
      panel.style.maxHeight = Math.max(0, (above ? rect.top : below) - 16) + "px";
      panel.style.top = above ? "auto" : rect.bottom + 8 + "px";
      panel.style.bottom = above ? window.innerHeight - rect.top + 8 + "px" : "auto";
      panel.style.transformOrigin = above ? "24px bottom" : "24px top";
    }
    function outside(e: Event) {
      if (!button.contains(e.target as Node) && !panel.contains(e.target as Node)) close();
    }
    position();
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [visible, compact]);

  useLayoutEffect(() => {
    if (active) list.current?.children[LANGUAGES.indexOf(active)]?.scrollIntoView({ block: "nearest" });
  }, [active]);

  useEffect(() => {
    if (!confirmed) return;
    const timeout = setTimeout(() => setConfirmed(false), 1800);
    return () => clearTimeout(timeout);
  }, [confirmed]);

  function keyDown(e: KeyboardEvent<HTMLButtonElement>) {
    if (e.ctrlKey || e.altKey || e.metaKey || e.nativeEvent.isComposing) return;
    const index = LANGUAGES.indexOf(highlighted ?? selected);
    const last = LANGUAGES.length - 1;
    let next: Language | undefined;
    switch (e.key) {
      case "Tab": close(); return;
      case "Escape": if (visible) { e.preventDefault(); e.stopPropagation(); close(); } return;
      case "Enter": case " ":
        e.preventDefault();
        if (highlighted) choose(highlighted);
        else { setConfirmed(false); setActive(selected); }
        return;
      case "ArrowDown": next = active ? LANGUAGES[Math.min(last, index + 1)] : selected; break;
      case "ArrowUp": next = active ? LANGUAGES[Math.max(0, index - 1)] : selected; break;
      case "Home": next = LANGUAGES[0]; break;
      case "End": next = LANGUAGES[last]; break;
      default: {
        if (e.key.length !== 1) return;
        const now = Date.now();
        const key = e.key.toLowerCase();
        const prefix = now - search.current.time < 800 ? search.current.text + key : key;
        const match = (q: string) => LANGUAGES.find(l => l.name.toLowerCase().startsWith(q) || l.own.startsWith(q));
        next = match(prefix);
        search.current = { time: now, text: next ? prefix : key };
        next ??= match(key);
      }
    }
    e.preventDefault();
    if (next) { setPreview(null); setConfirmed(false); setActive(next); }
  }

  return (
    <div className={className}>
      <button type="button" ref={trigger} className={s.trigger} data-compact={compact} role="combobox" aria-label={`Input language, ${selected.name}${selected.own === selected.name ? "" : ", " + selected.own}`}
        aria-expanded={open} aria-controls={open ? id : undefined} aria-activedescendant={highlighted ? `${id}-${highlighted.code}` : undefined}
        onKeyDown={keyDown} onClick={() => { close(); if (!open) setActive(selected); }}>
        <Icon name="globe" size={17} />
        <bdi key={selected.code} lang={htmlLang(selected.code)} dir={textDir(selected.code)}>{selected.own}</bdi>
        {!compact && <Icon name="down" size={14} />}
      </button>
      {visible && <div ref={popup} className={s.panel} data-compact={compact} data-confirmed={confirmed} onMouseDown={e => e.preventDefault()}>
        {!compact && <Postcard language={highlighted ?? selected} confirmed={confirmed} />}
        {active && <ul id={id} role="listbox" aria-label="Input language" ref={list} className={s.list} onPointerLeave={() => setPreview(null)} onScroll={() => setPreview(null)}>
          {LANGUAGES.map(l => (
            <li role="option" key={l.code} id={`${id}-${l.code}`} aria-selected={l === selected}
              data-active={l === highlighted} onPointerMove={e => { if (e.pointerType === "mouse" && (e.movementX || e.movementY)) setPreview(l); }} onClick={() => choose(l)}>
              <bdi lang={htmlLang(l.code)} dir={textDir(l.code)}>{l.own}</bdi>
              {l.own !== l.name && <span>{l.name}</span>}
              {l === selected && <Icon name="check" />}
            </li>
          ))}
        </ul>}
      </div>}
    </div>
  );
}
