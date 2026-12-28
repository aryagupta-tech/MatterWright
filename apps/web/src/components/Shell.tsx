"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { MOCK } from "../lib/api";
import { useOffline, usePref } from "../lib/hooks";
import { languageOf } from "../lib/languages";
import { LanguagePicker } from "./LanguagePicker";
import { Postcard } from "./Postcard";
import { Icon } from "./icons";
import s from "./Shell.module.css";

export function Logo({ compact = false }: { compact?: boolean }) {
  return (
    <Link href="/" className={s.logo} aria-label="MatterWright, start page">
      <svg width="26" height="26" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="4" fill="var(--mark)" /><path d="M6 7v18M26 7v18M6 16h20M10.5 11.5 6 16l4.5 4.5M21.5 11.5 26 16l-4.5 4.5" fill="none" stroke="var(--on-mark)" strokeWidth="2.6" /></svg>
      {!compact && <span>MatterWright</span>}
    </Link>
  );
}

/** Labels that must never be missed: made-up data, and AI that is not running. */
export function ModeTags() {
  const offline = useOffline();
  return (
    <>
      {MOCK && <span className="tag tag-mark" title="Everything on this screen is made-up development data">Sample data</span>}
      {offline && <span className="tag" title="No AI service is connected. Briefs are read with built-in rules, in English, and voice is off.">AI offline</span>}
    </>
  );
}

const links = [
  ["/parts", "Parts library", "parts"], ["/about", "How it works", "info"], ["/settings", "Settings", "adjust"],
] as const;

export function StudioMenu({ workspace = false }: { workspace?: boolean }) {
  const [open, setOpen] = useState(false);
  const [dark, setDark] = useState(false);
  const [lang, setLang] = usePref<string>("language", "en-IN");
  const [columns, setColumns] = usePref<"2" | "3">("columns", "3");
  const [scene, setScene] = useState("");
  const root = useRef<HTMLDivElement>(null), button = useRef<HTMLButtonElement>(null);
  const id = useId();
  const path = usePathname();
  useEffect(() => {
    const media = matchMedia("(prefers-color-scheme: dark)");
    function sync() {
      const theme = document.documentElement.dataset.theme;
      setDark(theme ? theme === "dark" : media.matches);
    }
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);
  useEffect(() => {
    if (!open) return;
    function outside(e: Event) {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [open]);
  useEffect(() => {
    if (!scene) return;
    const timer = setTimeout(() => setScene(""), 4250);
    return () => clearTimeout(timer);
  }, [scene]);

  function theme(next: "light" | "dark") {
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem("mw-theme", next); } catch { /* storage blocked */ }
    window.dispatchEvent(new Event("mw-theme"));
    setDark(next === "dark");
  }
  const drawing = languageOf(scene);
  return (
    <div className={`${s.menu} ${workspace ? "" : s.beside}`} ref={root} onKeyDown={e => {
      if (e.key === "Escape" && open) { setOpen(false); button.current?.focus(); }
    }}>
      <button ref={button} className={s.toggle} type="button" aria-label="Studio menu" aria-controls={open ? id : undefined}
        aria-expanded={open} onClick={() => { setScene(""); setOpen(!open); }}>
        <Icon name="menu" size={20} strokeWidth={1.8} strokeLinecap="round" />
      </button>
      {open && <div id={id} className={s.popup}>
        <nav aria-label="Main" className={s.links}>
          {drawing && <Postcard language={drawing} confirmed scenery />}
          {links.map(([href, label, icon]) => <Link key={href} href={href} aria-current={path.startsWith(href) ? "page" : undefined} onClick={() => setOpen(false)}><Icon name={icon} size={19} />{label}</Link>)}
        </nav>
        <div className={s.options}>
          <div><span>Theme</span><div className={s.switch} role="group" aria-label="Theme">
            <button type="button" aria-label="Light theme" aria-pressed={!dark} onClick={() => theme("light")}><Icon name="sun" size={18} /></button>
            <button type="button" aria-label="Dark theme" aria-pressed={dark} onClick={() => theme("dark")}><Icon name="moon" size={18} /></button>
          </div></div>
          <div className={workspace ? s.studioColumns : undefined}><span>Columns</span><div className={s.switch} role="group" aria-label="Desktop columns" title="Example cards and wide workspace panels">
            <button type="button" aria-label="Two columns" aria-pressed={columns === "2"} onClick={() => setColumns("2")}><Icon name="two" strokeWidth={2.5} /></button>
            <button type="button" aria-label="Three columns" aria-pressed={columns === "3"} onClick={() => setColumns("3")}><Icon name="three" strokeWidth={2.5} /></button>
          </div></div>
          <div><span>I write in</span><LanguagePicker compact value={lang} onChange={code => { setLang(code); setScene(code); }} /></div>
        </div>
      </div>}
    </div>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const home = usePathname() === "/";
  return (
    <>
      <header className={s.header}>
        <Logo />
        <div className={s.right}>
          <ModeTags />
          <Link href="/about" className={s.about}>How it works</Link>
          {home ? <Link href="/library" className={s.nav}>Projects</Link> : <Link href="/" className={s.action}>New design</Link>}
          <StudioMenu />
        </div>
      </header>
      <main id="main">{children}</main>
    </>
  );
}
