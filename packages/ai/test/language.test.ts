import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import { languageOf, SarvamGateway } from "../src/index.ts";

test("the script decides the language, and the choice decides between languages that share one", () => {
  assert.equal(languageOf("मुझे चार बटन चाहिए", "en-IN"), "hi-IN");
  assert.equal(languageOf("मला चार बटणे हवीत", "mr-IN"), "mr-IN");
  assert.equal(languageOf("ஒரு OLED screen வேண்டும்", "hi-IN"), "ta-IN");
  assert.equal(languageOf("six keys and a knob", "en-IN"), "en-IN");
  assert.equal(languageOf("mujhe chaar button wala pad chahiye", "hi-IN"), "auto");
});

test("native scripts go to Sarvam-Translate with the language stated; Latin letters go to Mayura", async () => {
  const sent: { model: string; source_language_code: string }[] = [];
  const ai = new SarvamGateway({ apiKey: "test", hooks: { cacheGet: async () => undefined, cacheSet: async () => {}, record: async () => {}, remainingInr: async () => 100 }, fetch: (async (_u: string, init: RequestInit) => { sent.push(JSON.parse(init.body as string)); return Response.json({ translated_text: "x", source_language_code: "hi-IN" }); }) as unknown as typeof fetch });
  await ai.translate("मुझे चार बटन चाहिए", "en-IN", "en-IN", { orgId: "o" });
  const latin = await ai.translate("mujhe chaar button chahiye", "hi-IN", "en-IN", { orgId: "o" });
  await ai.translate("Two buttons were added", "en-IN", "ta-IN", { orgId: "o" });
  assert.deepEqual(sent.map((s) => [s.model, s.source_language_code]), [["sarvam-translate:v1", "hi-IN"], ["mayura:v1", "auto"], ["sarvam-translate:v1", "en-IN"]]);
  assert.equal(latin.source, "hi-IN");
});
test("listening hints are sent as one JSON list, the form the live API accepts", async () => {
  let form: FormData | undefined;
  const ai = new SarvamGateway({ apiKey: "test", hooks: { cacheGet: async () => undefined, cacheSet: async () => {}, record: async () => {}, remainingInr: async () => 100 }, fetch: (async (_u: string, init: RequestInit) => { form = init.body as FormData; return Response.json({ transcript: "four buttons", language_code: "en-IN" }); }) as unknown as typeof fetch });
  assert.equal((await ai.transcribe(new Uint8Array(200), "audio/webm;codecs=opus", null, 3, { orgId: "o" })).text, "four buttons");
  assert.equal(form!.getAll("keyterms").length, 1);
  assert.ok((JSON.parse(form!.get("keyterms") as string) as string[]).includes("OLED"));
});

test("English words written in Hindi letters are kept: a case is not hair and a key is not a preposition", async () => {
  const sent: string[] = [];
  const ai = new SarvamGateway({ apiKey: "test", hooks: { cacheGet: async () => undefined, cacheSet: async () => {}, record: async () => {}, remainingInr: async () => 100 }, fetch: (async (_u: string, init: RequestInit) => { sent.push((JSON.parse(init.body as string) as { input: string }).input); return Response.json({ translated_text: "x" }); }) as unknown as typeof fetch });
  for (const t of ["केस का रंग नीला कर दो", "बैकस्पेस वाली की को डिलीट बना दो", "कमरे की रोशनी दिखाओ", "केसरी रंग", "20 की वाला नंबर पैड"]) await ai.translate(t, "hi-IN", "en-IN", { orgId: "o" });
  assert.deepEqual(sent, ["case का रंग नीला कर दो", "बैकस्पेस वाली key को डिलीट बना दो", "कमरे की रोशनी दिखाओ", "केसरी रंग", "20 key वाला नंबर पैड"]);
});

test("a reply that was cut off is asked for once more, then reported", async () => {
  let calls = 0;
  const ai = (good: number) => new SarvamGateway({ apiKey: "test", hooks: { cacheGet: async () => undefined, cacheSet: async () => {}, record: async () => {}, remainingInr: async () => 100 }, fetch: (async () => { calls++; return Response.json(calls >= good ? { choices: [{ message: { content: '{"a":1}' }, finish_reason: "stop" }] } : { choices: [{ message: { content: '{"a":   ' }, finish_reason: "length" }] }); }) as unknown as typeof fetch });
  assert.deepEqual(await ai(2).structured({ name: "t", schema: z.object({ a: z.number() }), system: "s", user: "u" }, { orgId: "o" }), { a: 1 });
  calls = 0;
  await assert.rejects(ai(9).structured({ name: "t", schema: z.object({ a: z.number() }), system: "s", user: "u" }, { orgId: "o" }), /cut off/);
  assert.equal(calls, 2);
});
