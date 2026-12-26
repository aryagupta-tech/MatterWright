/** Speaks a request in several languages through Bulbul, listens to it again through Saaras, and shows what survived. Costs a few rupees at most. */
import { mkdirSync, writeFileSync } from "node:fs";
const base = `${process.env.MW_URL ?? "http://127.0.0.1:8787"}/api/v1`;
const g = await fetch(`${base}/auth/guest`, { method: "POST" }), cookie = g.headers.get("set-cookie")!.split(";")[0]!;
const text = "I want a desk controller with four buttons, one knob and a small screen.";
const cases = [];
for (const language of ["en-IN", "hi-IN", "ta-IN", "bn-IN", "kn-IN"]) {
  const s = await fetch(`${base}/voice/speak`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ text, language }) });
  if (!s.ok) { cases.push({ language, ok: false, error: await s.text() }); console.log(language, s.status); continue; }
  const type = s.headers.get("content-type")!, audio = new Uint8Array(await s.arrayBuffer()), form = new FormData();
  form.set("audio", new Blob([audio], { type }), "a.mp3"); form.set("seconds", "8");
  const t = await fetch(`${base}/voice/transcribe`, { method: "POST", headers: { cookie }, body: form }), r = await t.json() as { text?: string; language?: string; english?: string };
  const kept = t.ok && /four|4/i.test(r.english ?? "") && /button|key/i.test(r.english ?? "") && /knob|dial/i.test(r.english ?? "") && /screen|display/i.test(r.english ?? "");
  cases.push({ language, heardAs: r.language, text: r.text, english: r.english, kept }); console.log(kept ? "ok  " : "MISS", language, r.language, "|", r.text, "|", r.english ?? JSON.stringify(r));
}
mkdirSync(new URL("../bench/results", import.meta.url), { recursive: true });
writeFileSync(new URL("../bench/results/voice.json", import.meta.url), JSON.stringify({ ran: new Date().toISOString(), note: "Synthetic speech, clean audio. Real voices in a room are harder.", spoken: text, cases }, null, 1));
