"use client";
import type { MessageView } from "@matterwright/ir";
import { useEffect, useRef, useState } from "react";
import { mutate } from "swr";
import { call } from "../../lib/api";
import { useAction, useMe, usePref } from "../../lib/hooks";
import { htmlLang, languageName, languageOf, LANGUAGES, textDir } from "../../lib/languages";
import { useRecorder, useSpeech } from "../../lib/voice";
import { LanguagePicker } from "../LanguagePicker";
import { Icon } from "../icons";
import { Spinner, Trouble } from "../ui";
import { RecordingLine, TalkButton } from "../Voice";
import { useWorkspace } from "./context";
import s from "./Talk.module.css";


export function Talk({ text, setText, onProposal }: { text: string; setText: (next: string) => void; onProposal: () => void }) {
  const { project: p, design, setProposal, editable, clearDraft } = useWorkspace();
  const keys = design.components.filter((c) => /^SW\d/.test(c.ref)).length;
  const ideas = [design.firmware.matrix ? (keys === 20 ? "Make it 40 keys" : "Make it a number pad") : keys === 0 ? "Add a button" : keys === 6 ? "Make it four buttons" : "Make it six buttons", design.firmware.matrix ? "Make it tilted" : "Make the corners rounder", "Bring the cost down"];
  const { data: me } = useMe();
  const offline = me?.ai.mode === "offline";
  const [lang, setLang] = usePref<string>("language", p.intent.language);
  const [aloud, setAloud] = usePref<"on" | "off">("aloud", "off");
  const [pending, setPending] = useState<{ text: string; language: string } | null>(null);
  const speech = useSpeech();
  const list = useRef<HTMLOListElement>(null);

  const send = useAction(async (body: string, language: string) => {
    setPending({ text: body, language }); setText("");
    try {
      const r = await call((a) => a.message(p.id, { text: body, language }));
      await mutate(["project", p.id]);
      if (r.proposal) { clearDraft(); setProposal(r.proposal); onProposal(); }
      if (aloud === "on") void say(r.message);
    } catch (e) { setText(body); throw e; } finally { setPending(null); }
  });
  // The speech service takes English and translates it, so send the English text when there is one.
  const say = (m: MessageView) => { const l = languageOf(m.language && m.language !== "en-IN" ? m.language : lang); return speech.speak(m.id, m.english ?? m.text, l?.voice ? l.code : "en-IN"); };
  const rec = useRecorder((t) => {
    const known = LANGUAGES.find((l) => l.code === t.language);
    if (known) setLang(known.code);
    void send.run(t.text, t.language);
  });
  // Only the list moves. Scrolling the last line into view would drag a phone page away from the device.
  useEffect(() => { const l = list.current; if (l) l.scrollTop = l.scrollHeight; }, [p.messages.length, pending]);

  return (
    <div className={s.talk}>
      <ol ref={list} className={s.list} aria-live="polite" aria-label="Messages">
        <li className={s.brief}><span className="muted small">{p.intent.channel === "voice" ? "You said" : "You asked for"}</span><p lang={htmlLang(p.intent.language)} dir={textDir(p.intent.language)}>{p.intent.text}</p>{p.intent.english && p.intent.english !== p.intent.text && <p className="muted small">{p.intent.english}</p>}</li>
        {p.messages.filter((m, i) => !(i === 0 && m.role === "user" && m.text === p.intent.text)).map((m) => (
          <li key={m.id} className={m.role === "user" ? s.you : m.role === "system" ? s.note : s.reply}>
            <p lang={htmlLang(m.language)} dir={textDir(m.language)}>{m.text}</p>
            {m.english && m.english !== m.text && <p className="muted small">{m.english}</p>}
            {m.role === "assistant" && !offline && <button type="button" className={s.hear} aria-label={speech.speaking === m.id ? "Stop reading aloud" : "Read this aloud"} onClick={() => (speech.speaking === m.id ? speech.stop() : void say(m))}><Icon name={speech.speaking === m.id ? "stop" : "speaker"} size={14} /></button>}
          </li>
        ))}
        {pending && <><li className={s.you}><p lang={htmlLang(pending.language)} dir={textDir(pending.language)}>{pending.text}</p></li><li className={s.reply} role="status"><span className="row muted"><Spinner size={14} /> Working out what would change</span></li></>}
        {p.messages.length < 2 && !pending && editable && <li className={s.ideas}>{ideas.map((i) => <button key={i} type="button" className="btn btn-sm" onClick={() => void send.run(i, "en-IN")}>{i}</button>)}</li>}
      </ol>
      <form className={s.box} onSubmit={(e) => { e.preventDefault(); if (text.trim() && !send.busy) void send.run(text.trim(), lang); }}>
        <Trouble error={send.error} />
        {(rec.error || speech.error) && <p className="small" role="alert">{rec.error ?? speech.error}</p>}
        {rec.state === "recording" ? <RecordingLine rec={rec} /> : (
          <textarea className="input" rows={2} aria-label="Ask for a change" placeholder={editable ? "Ask for a change in any language" : "This version cannot be changed"} lang={htmlLang(lang)} dir={textDir(lang)} value={text} disabled={!editable || send.busy || rec.state === "transcribing"}
            onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); } }} />
        )}
        <div className={s.bar}>
          <TalkButton rec={rec} disabled={!editable || offline || send.busy} />
          <LanguagePicker className={s.lang} value={lang} onChange={setLang} />
          {!offline && <button type="button" className="btn btn-quiet btn-icon" aria-pressed={aloud === "on"} aria-label={`Read replies aloud in ${languageName(lang)}: ${aloud}`} title={aloud === "on" ? "Replies are read aloud" : "Read replies aloud"} onClick={() => { if (aloud === "on") speech.stop(); setAloud(aloud === "on" ? "off" : "on"); }}><Icon name="speaker" style={{ opacity: aloud === "on" ? 1 : 0.45 }} /></button>}
          <button type="submit" className="btn btn-icon btn-main" aria-label="Send" disabled={!text.trim() || send.busy || !editable}><Icon name="send" /></button>
        </div>
        {offline && <p className="muted xs">AI is offline. Simple requests in English still work; voice does not.</p>}
      </form>
    </div>
  );
}
