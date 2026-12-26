import assert from "node:assert/strict";
import test from "node:test";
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
