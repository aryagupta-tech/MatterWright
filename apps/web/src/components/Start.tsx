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
import { LanguagePicker } from "./LanguagePicker";
import { Icon } from "./icons";
import { Notice, Spinner, Trouble } from "./ui";
import { RecordingLine, TalkButton } from "./Voice";
import s from "./Start.module.css";

const EXAMPLES: { lang: string; text: string; english?: string; name: string; slug: string }[] = [
  {
    lang: "hi-IN", name: "Desk controller", slug: "desk-controller",
    text: "मुझे मेज़ के लिए एक कंट्रोलर चाहिए: चार बटन, आवाज़ के लिए एक नॉब और छोटी OLED स्क्रीन, 3200 रुपये से कम में।",
    english: "A controller for my desk: four buttons, a volume knob and a small OLED screen, under 3200 rupees.",
  },
  {
    lang: "ta-IN", name: "Room climate display", slug: "room-climate",
    text: "என் அறையின் வெப்பநிலையையும் ஈரப்பதத்தையும் காட்டும் ஒரு சிறிய திரை வேண்டும்.",
    english: "A small screen that shows the temperature and humidity of my room.",
  },
  {
    lang: "bn-IN", name: "Table light", slug: "desk-light",
    text: "টেবিলের জন্য একটা ছোট আলো চাই, তিনটে LED ধীরে ধীরে জ্বলবে আর নিভবে।",
    english: "A small light for my table, where three LEDs slowly fade in and out.",
  },
  {
    lang: "en-IN", name: "Macro pad", slug: "macro-pad",
    text: "A macro pad with six keys for video editing, in dark grey.",
  },
];

export function Start() {
  const router = useRouter();
  const { data: me } = useMe();
  const [lang, setLang] = usePref<string>("language", "en-IN");
  const [text, setText] = useState("");
  const [heard, setHeard] = useState<Transcript | null>(null);
  const [columns] = usePref<"2" | "3">("columns", "3");
  const examples = useRef<HTMLUListElement>(null);
  const step = (direction: number) => {
    const list = examples.current;
    if (list?.firstElementChild) list.scrollBy({ left: direction * (list.firstElementChild.clientWidth + 16), behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  };
  const [piece, setPiece] = useState(0);
  const box = useRef<HTMLTextAreaElement>(null);
  // Words typed while the page was still loading are in the box, but React has not heard of them.
  useEffect(() => { const early = box.current?.value; if (early) setText((now) => now || early); }, []);
  // Coming back to change a request that did not work out.
  useEffect(() => {
    try {
      const again = JSON.parse(sessionStorage.getItem("brief") ?? "null") as { text: string; language: string } | null;
      sessionStorage.removeItem("brief");
      if (again) { setText((now) => now || again.text); if (LANGUAGES.some((l) => l.code === again.language)) setLang(again.language); }
    } catch { /* storage is off: the box stays empty */ }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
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
  const ready = text.trim().length > 2 && !make.busy;
  return (
    <div className={s.start}>
      <div className={s.hero}>
      <section className={s.brief} aria-labelledby="ask">
        <h1 id="ask">What do you want<br /> to make?</h1>
        <p className={s.lead}>Describe a USB device. Get a circuit board, a printable case and firmware you can try in your browser.</p>
        <form className={s.sheet} onSubmit={(e) => { e.preventDefault(); if (ready) void make.run(); }}>
          <textarea
            ref={box} id="brief" aria-labelledby="ask" rows={2} maxLength={2000} lang={htmlLang(lang)} dir={textDir(lang)} value={text} autoFocus
            placeholder="A desk controller with four buttons and a volume knob…"
            onChange={(e) => { setText(e.target.value); setHeard(null); }}
            onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && ready) { e.preventDefault(); void make.run(); } }}
          />
          {heard && heard.english && heard.language !== "en-IN" && <p className={s.english}><span className="muted">Heard in {languageName(heard.language)}. In English:</span> {heard.english}</p>}
          <div className={s.tools}>
            <LanguagePicker className={s.lang} value={lang} onChange={setLang} />
            <TalkButton rec={rec} big disabled={make.busy || offline} />
            <RecordingLine rec={rec} />
            <button type="submit" className={`btn btn-main ${s.make}`} disabled={!ready}>{make.busy ? <><Spinner /> Starting</> : <>Design it <Icon name="send" size={17} /></>}</button>
          </div>
        </form>
        {rec.error && <Notice action={<button type="button" className="link" onClick={rec.clearError}>Dismiss</button>}><p>{rec.error}</p></Notice>}
        <Trouble error={make.error} retry={() => void make.run()} />
        <p className={`${s.foot} muted small`}>
          {offline ? "AI is offline, so voice and translation are off and briefs are read in English with built-in rules." : "Private to this browser for 30 days."}
        </p>
      </section>
      <Showpiece slug={EXAMPLES[piece]!.slug} name={EXAMPLES[piece]!.name} />
      </div>

      <section className={s.examples} aria-labelledby="ex">
        <div className={s.sectionTitle}>
          <h2 id="ex">Start with an example</h2>
          <button type="button" aria-label="Previous example" onClick={() => step(-1)}><Icon name="left" /></button>
          <button type="button" aria-label="Next example" onClick={() => step(1)}><Icon name="left" style={{ transform: "rotate(180deg)" }} /></button>
        </div>
        <ul ref={examples} data-columns={columns}>
          {EXAMPLES.map((x, i) => (
            <li key={x.lang}>
              <button type="button" aria-pressed={i === piece} onClick={() => { setPiece(i); setText(offline ? x.english ?? x.text : x.text); setHeard(null); setLang(offline ? "en-IN" : x.lang); box.current?.focus({ preventScroll: true }); window.scrollTo({ top: 0, behavior: "smooth" }); }}>
                <img src={`/devices/${x.slug}.webp?v=2`} width={160} height={128} alt="" />
                <span className={s.details}>
                  <strong>{x.name}</strong>
                  <span className={s.say} lang={htmlLang(x.lang)}>{x.text}</span>
                  {x.english && <span className={s.gloss}>{x.english}</span>}
                </span>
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
              <li key={p.id}><Link href={`/p/${p.id}`}><strong>{p.name}</strong><span>{p.level ? LEVEL[p.level].label : STAGE[p.stage]}</span><span className="muted dim">{when(p.updatedAt)}</span></Link></li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
