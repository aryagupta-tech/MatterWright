"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { MOCK } from "../lib/api";
import { useOffline } from "../lib/hooks";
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

export function ThemeButton() {
  const [dark, setDark] = useState(false);
  useEffect(() => {
    const t = document.documentElement.dataset.theme;
    setDark(t ? t === "dark" : matchMedia("(prefers-color-scheme: dark)").matches);
  }, []);
  return (
    <button type="button" className="btn btn-quiet btn-icon btn-sm" aria-label={dark ? "Use the light theme" : "Use the dark theme"} onClick={() => {
      const next = dark ? "light" : "dark";
      document.documentElement.dataset.theme = next;
      try { localStorage.setItem("mw-theme", next); } catch { /* storage blocked */ }
      window.dispatchEvent(new Event("mw-theme"));
      setDark(!dark);
    }}><Icon name={dark ? "sun" : "moon"} /></button>
  );
}

const NAV = [["/library", "Projects"], ["/parts", "Parts"], ["/about", "How it works"], ["/settings", "Settings"]] as const;

export function Shell({ children }: { children: ReactNode }) {
  const path = usePathname();
  return (
    <>
      <header className={s.header}>
        <Logo />
        <nav aria-label="Main" className={s.nav}>{NAV.map(([href, label]) => <Link key={href} href={href} aria-current={path.startsWith(href) ? "page" : undefined}>{label}</Link>)}</nav>
        <div className={s.right}><ModeTags /><ThemeButton /></div>
      </header>
      <main id="main">{children}</main>
    </>
  );
}
