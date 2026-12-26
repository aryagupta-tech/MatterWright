"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import useSWR from "swr";
import { call } from "../lib/api";
import { when } from "../lib/format";
import { ensureSession, useAction, useMe, useOffline, usePref } from "../lib/hooks";
import { htmlLang, languageName, LANGUAGES, textDir } from "../lib/languages";
import type { Transcript } from "../lib/types";
import { useRecorder } from "../lib/voice";
import { LEVEL, STAGE } from "../lib/words";
import { Showpiece } from "./Showpiece";
import { DeviceSketch, type SketchSpec } from "./DeviceSketch";
import { Icon } from "./icons";
import { Notice, Spinner, Trouble } from "./ui";
import { RecordingLine, TalkButton } from "./Voice";
import s from "./Start.module.css";

const EXAMPLES: { lang: string; text: string; english?: string; name: string; slug: string; sketch: SketchSpec }[] = [
  {
    lang: "hi-IN", name: "Desk controller", slug: "desk-controller",
    text: "मुझे मेज़ के लिए एक कंट्रोलर चाहिए: चार बटन, आवाज़ के लिए एक नॉब और छोटी OLED स्क्रीन, 3200 रुपये से कम में।",
    english: "A controller for my desk: four buttons, a volume knob and a small OLED screen, under 3200 rupees.",
    sketch: { w: 104, d: 84, keys: [4, 1, 11, 54], knob: [80, 26, 14], screen: [14, 14, 40, 24], notes: [{ text: "छोटी OLED स्क्रीन", at: [34, 14], to: [54, 24], side: "left" }, { text: "नॉब", at: [80, 12], to: [168, 24], side: "right" }, { text: "चार बटन", at: [83, 72], to: [180, 142], side: "right" }] },
  },
  {
    lang: "ta-IN", name: "Room climate display", slug: "room-climate",
    text: "என் அறையின் வெப்பநிலையையும் ஈரப்பதத்தையும் காட்டும் ஒரு சிறிய திரை வேண்டும்.",
    english: "A small screen that shows the temperature and humidity of my room.",
    sketch: { w: 92, d: 58, screen: [12, 13, 44, 30], vents: [64, 20], notes: [{ text: "சிறிய திரை", at: [30, 13], to: [66, 24], side: "left" }, { text: "வெப்பநிலை, ஈரப்பதம்", at: [70, 38], to: [134, 132], side: "left" }] },
  },
  {
    lang: "bn-IN", name: "Table light", slug: "desk-light",
    text: "টেবিলের জন্য একটা ছোট আলো চাই, তিনটে LED ধীরে ধীরে জ্বলবে আর নিভবে।",
    english: "A small light for my table, where three LEDs slowly fade in and out.",
    sketch: { w: 108, d: 40, r: 14, lights: [[27, 20], [54, 20], [81, 20]], notes: [{ text: "তিনটে LED", at: [27, 14], to: [74, 32], side: "left" }] },
  },
  {
    lang: "en-IN", name: "Macro pad", slug: "macro-pad",
    text: "A macro pad with six keys for video editing, in dark grey.",
    sketch: { w: 78, d: 58, r: 4, keys: [3, 2, 9, 9], notes: [{ text: "six keys", at: [60, 18], to: [172, 28], side: "right" }] },
  },
];

export function Start() {
  const router = useRouter();
  const { data: me } = useMe();
  const [lang, setLang] = usePref<string>("language", "en-IN");
  const [text, setText] = useState("");
  const [heard, setHeard] = useState<Transcript | null>(null);
  const [piece, setPiece] = useState(0);
  const box = useRef<HTMLTextAreaElement>(null);
  const rec = useRecorder((t) => {
    // Speaking twice adds to the brief instead of throwing the first part away.
    setText((old) => (old.trim() && heard ? `${old.trim()} ${t.text}` : t.text));
    setHeard((old) => (old ? { ...t, text: `${old.text} ${t.text}`, english: `${old.english} ${t.english}` } : t));
    if (LANGUAGES.some((l) => l.code === t.language)) setLang(t.language);
    box.current?.focus();
  }, { before: ensureSession });
  const make = useAction(async () => {
    await ensureSession();
    const p = await call((a) => a.createProject({ text: text.trim(), language: lang, channel: heard ? "voice" : "text", ...(heard?.english ? { english: heard.english } : {}) }));
    router.push(`/p/${p.id}`);
    return p;
  });
  const recent = useSWR(me ? "projects" : null, () => call((a) => a.projects()), { shouldRetryOnError: false });

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [text]);

  const offline = useOffline();
  const ready = text.trim().length > 7 && !make.busy;
  return (
    <div className={s.start}>
      <div className={s.hero}>
      <section className={s.brief} aria-labelledby="ask">
        <h1 id="ask">What do you want to <span>make?</span></h1>
        <form className={s.sheet} onSubmit={(e) => { e.preventDefault(); if (ready) void make.run(); }}>
          <textarea
            ref={box} id="brief" aria-labelledby="ask" rows={2} maxLength={2000} lang={htmlLang(lang)} dir={textDir(lang)} value={text} autoFocus
            placeholder="Say what it should do, what you press or see, and how much it can cost"
            onChange={(e) => { setText(e.target.value); setHeard(null); }}
            onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && ready) { e.preventDefault(); void make.run(); } }}
          />
          {heard && heard.english && heard.language !== "en-IN" && <p className={s.english}><span className="muted">Heard in {languageName(heard.language)}. In English:</span> {heard.english}</p>}
          <div className={s.tools}>
            <label className={s.lang}><span className="sr">Language you are writing in</span>
              <select className="input" value={lang} onChange={(e) => setLang(e.target.value)}>
                {LANGUAGES.map((l) => <option key={l.code} value={l.code}>{l.own}{l.own === l.name ? "" : ` (${l.name})`}</option>)}
              </select>
            </label>
            <TalkButton rec={rec} big disabled={make.busy || offline} />
            <RecordingLine rec={rec} />
            <button type="submit" className={`btn btn-main ${s.make}`} disabled={!ready}>{make.busy ? <><Spinner /> Starting</> : "Design it"}</button>
          </div>
        </form>
        {rec.error && <Notice action={<button type="button" className="link" onClick={rec.clearError}>Dismiss</button>}><p>{rec.error}</p></Notice>}
        <Trouble error={make.error} retry={() => void make.run()} />
        <p className={`${s.foot} muted small`}>
          {offline ? "AI is offline, so voice and translation are off and briefs are read in English with built-in rules." : "No sign-up. Your projects stay private to this browser for 30 days."}{" "}
          <Link href="/about">What can it make?</Link>
        </p>
      </section>
      <Showpiece slug={EXAMPLES[piece]!.slug} name={EXAMPLES[piece]!.name} />
      </div>

      <section className={s.examples} aria-labelledby="ex">
        <h2 id="ex">Or start from one of these</h2>
        <ul>
          {EXAMPLES.map((x, i) => (
            <li key={x.lang}>
              <button type="button" aria-pressed={i === piece} onClick={() => { setPiece(i); setText(offline ? x.english ?? x.text : x.text); setHeard(null); setLang(offline ? "en-IN" : x.lang); box.current?.focus({ preventScroll: true }); window.scrollTo({ top: 0, behavior: "smooth" }); }}>
                <DeviceSketch spec={x.sketch} lang={htmlLang(x.lang)} />
                <span className={s.say} lang={htmlLang(x.lang)}>{x.text}</span>
                {x.english && <span className={s.gloss}>{x.english}</span>}
              </button>
            </li>
          ))}
        </ul>
      </section>

      {recent.data && recent.data.length > 0 && (
        <section className={s.recent} aria-labelledby="rec">
          <div className="row between"><h2 id="rec">Your recent projects</h2><Link href="/library">See all</Link></div>
          <ul>
            {recent.data.slice(0, 4).map((p) => (
              <li key={p.id}><Link href={`/p/${p.id}`}><strong>{p.name}</strong><span className="muted">{p.summary}</span><span>{p.level ? LEVEL[p.level].label : STAGE[p.stage]}</span><span className="muted dim">{when(p.updatedAt)}</span><Icon name="send" /></Link></li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
