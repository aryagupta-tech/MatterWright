import { hashOf, sha256Hex } from "@matterwright/ir";
import { z } from "zod";

/**
 * The only place that talks to a model provider. Every call is budgeted,
 * cached by content hash, retried a bounded number of times, and recorded with
 * its cost. A failed live call raises; it is never replaced by canned output.
 */
export type SarvamService = "chat" | "decide" | "translate" | "transcribe" | "dictate" | "speak" | "embed" | "document";

export interface CallRecord { service: SarvamService; model: string; costInr: number; cached: boolean; ok: boolean; latencyMs: number; units: Record<string, number>; requestId: string | null; error?: string }
export interface GatewayHooks {
  cacheGet(key: string): Promise<unknown | undefined>;
  cacheSet(key: string, service: SarvamService, value: unknown): Promise<void>;
  record(call: CallRecord, scope: Scope): Promise<void>;
  /** Rupees this scope may still spend, after what running calls have been promised. */
  remainingInr(scope: Scope, held: { org: number; all: number }): Promise<number>;
}
export interface Scope { orgId: string; projectId?: string }

export class AiError extends Error {
  code: "offline" | "budget" | "auth" | "credits" | "rate_limited" | "unavailable" | "bad_output" | "rejected";
  retryable: boolean;
  constructor(code: AiError["code"], message: string, retryable = false) { super(message); this.code = code; this.retryable = retryable; }
}

export const MODELS = {
  reasoning: "sarvam-105b",
  decisions: "sarvam-prism",
  embeddings: "embeddinggemma-2",
  translate: "mayura:v1",
  translateWide: "sarvam-translate:v1",
  speechToText: "saaras:v4",
  textToSpeech: "bulbul:v4-flash",
} as const;

/** Pay-as-you-go list prices in rupees, docs.sarvam.ai/api/getting-started/pricing, read 2026-12-26. */
export const PRICES = {
  "sarvam-105b": { inPerM: 10, cachedPerM: 0.25, outPerM: 25 },
  "sarvam-prism": { inPerM: 4, cachedPerM: 4, outPerM: 0 },
  "embeddinggemma-2": { inPerM: 2, cachedPerM: 2, outPerM: 0 },
  translatePer1kChars: 2, sttPerMinute: 0.49, dictatePerMinute: 0.5, ttsPer1kChars: 2, documentParsePerPage: 0.5,
} as const;

/** The 11 languages Mayura, Saaras and Bulbul all cover: the full voice loop works in these. */
export const VOICE_LANGUAGES = { "en-IN": "English", "hi-IN": "हिन्दी", "bn-IN": "বাংলা", "ta-IN": "தமிழ்", "te-IN": "తెలుగు", "kn-IN": "ಕನ್ನಡ", "ml-IN": "മലയാളം", "mr-IN": "मराठी", "gu-IN": "ગુજરાતી", "pa-IN": "ਪੰਜਾਬੀ", "od-IN": "ଓଡ଼ିଆ" } as const;
/** Text in and out through Sarvam-Translate; no spoken replies. */
export const TEXT_LANGUAGES = { "as-IN": "অসমীয়া", "brx-IN": "बड़ो", "doi-IN": "डोगरी", "kok-IN": "कोंकणी", "ks-IN": "کٲشُر", "mai-IN": "मैथिली", "mni-IN": "ꯃꯤꯇꯩꯂꯣꯟ", "ne-IN": "नेपाली", "sa-IN": "संस्कृतम्", "sat-IN": "ᱥᱟᱱᱛᱟᱲᱤ", "sd-IN": "سنڌي", "ur-IN": "اردو" } as const;
export const isVoiceLanguage = (l: string): l is keyof typeof VOICE_LANGUAGES => l in VOICE_LANGUAGES;

export type Noul = { type: "noul"; instructions: string; criteria?: { true?: string; false?: string } };
export type Choice = { type: "choice"; instructions: string; criteria: Record<string, string> };

const Usage = z.object({ prompt_tokens: z.number(), completion_tokens: z.number().optional().default(0), prompt_tokens_details: z.object({ cached_tokens: z.number().nullish() }).nullish() }).partial({ prompt_tokens: true });

const SCRIPTS: [RegExp, string[]][] = [
  [/\p{Script=Devanagari}/gu, ["hi-IN", "mr-IN", "ne-IN", "kok-IN", "sa-IN", "mai-IN", "doi-IN", "brx-IN"]],
  [/\p{Script=Bengali}/gu, ["bn-IN", "as-IN", "mni-IN"]], [/\p{Script=Meetei_Mayek}/gu, ["mni-IN"]], [/\p{Script=Tamil}/gu, ["ta-IN"]], [/\p{Script=Telugu}/gu, ["te-IN"]],
  [/\p{Script=Kannada}/gu, ["kn-IN"]], [/\p{Script=Malayalam}/gu, ["ml-IN"]], [/\p{Script=Gujarati}/gu, ["gu-IN"]],
  [/\p{Script=Gurmukhi}/gu, ["pa-IN"]], [/\p{Script=Oriya}/gu, ["od-IN"]], [/\p{Script=Arabic}/gu, ["ur-IN", "ks-IN", "sd-IN"]], [/\p{Script=Ol_Chiki}/gu, ["sat-IN"]],
];
/** The language of a text, read from its letters. The chosen language decides between languages that share a script. */
export function languageOf(text: string, chosen: string): string {
  const best = SCRIPTS.map(([re, langs]) => ({ n: text.match(re)?.length ?? 0, langs })).sort((a, b) => b.n - a.n)[0]!;
  if (best.n > 0) return best.langs.includes(chosen) ? chosen : best.langs[0]!;
  return chosen === "en-IN" ? "en-IN" : "auto";
}

/**
 * Two everyday English loanwords that the translator reads as Hindi: "केस" (case) became "hair", and "की" (key) vanished.
 * People here describe devices, so these are put back in English first. "की" is only the noun when a postposition follows it.
 */
const LOANWORDS: [RegExp, string][] = [
  [/(?<![\p{L}\p{M}])केस(?![\p{L}\p{M}])/gu, "case"],
  [/(?<![\p{L}\p{M}])की(?=\s+(?:को|का|के|में|से|पर|वाला|वाली|वाले)(?![\p{L}\p{M}]))/gu, "key"],
];

export class SarvamGateway {
  private readonly key: string | null;
  private readonly hooks: GatewayHooks;
  private readonly base: string;
  private readonly fetchImpl: typeof fetch;
  /** Collapses identical concurrent requests into one paid call. */
  private readonly inflight = new Map<string, Promise<unknown>>();

  /** Money promised to calls that are still running, so parallel calls cannot all spend the same rupee. */
  private readonly held = new Map<string, number>();
  private heldAll = 0;

  constructor(opts: { apiKey: string | null; hooks: GatewayHooks; baseUrl?: string; fetch?: typeof fetch }) {
    this.key = opts.apiKey || null;
    this.hooks = opts.hooks;
    this.base = opts.baseUrl ?? "https://api.sarvam.ai";
    this.fetchImpl = opts.fetch ?? fetch;
  }
  get live(): boolean { return this.key !== null; }

  private hold(scope: Scope, inr: number): void { this.heldAll += inr; this.held.set(scope.orgId, (this.held.get(scope.orgId) ?? 0) + inr); }
  private release(scope: Scope, inr: number): void {
    this.heldAll -= inr;
    const left = (this.held.get(scope.orgId) ?? 0) - inr;
    if (left > 1e-9) this.held.set(scope.orgId, left); else this.held.delete(scope.orgId);
  }
  /** Throws when the budget cannot cover this much on top of what is already running. */
  async canSpend(inr: number, scope: Scope): Promise<void> {
    if ((await this.hooks.remainingInr(scope, { org: this.held.get(scope.orgId) ?? 0, all: this.heldAll })) < inr) throw new AiError("budget", "The AI budget is used up for now. The visual controls still work without it");
  }

  private async request(path: string, init: RequestInit, timeoutMs: number): Promise<{ body: unknown; requestId: string | null }> {
    if (!this.key) throw new AiError("offline", "No Sarvam API key is configured");
    let last: AiError | null = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt) await new Promise((r) => setTimeout(r, 600 * 2 ** (attempt - 1) + Math.random() * 300));
      let res: Response;
      try {
        res = await this.fetchImpl(this.base + path, { ...init, headers: { "api-subscription-key": this.key, ...(init.headers as Record<string, string>) }, signal: AbortSignal.timeout(timeoutMs), redirect: "error" });
      } catch (e) {
        last = new AiError("unavailable", (e as Error).name === "TimeoutError" ? `Sarvam did not answer within ${timeoutMs / 1000} s` : "Sarvam could not be reached", true);
        continue;
      }
      const text = await res.text();
      let body: unknown = null;
      try { body = JSON.parse(text); } catch { /* handled below */ }
      if (res.ok && body !== null) return { body, requestId: res.headers.get("x-request-id") ?? (body as { request_id?: string }).request_id ?? (body as { id?: string }).id ?? null };
      const message = String((body as { error?: { message?: unknown } })?.error?.message ?? `HTTP ${res.status}`).slice(0, 300);
      if (res.status === 401 || res.status === 403) throw new AiError("auth", "Sarvam rejected the API key");
      if (res.status === 402) throw new AiError("credits", "The Sarvam account is out of credits");
      if (res.status === 429) { last = new AiError("rate_limited", "Sarvam rate limit reached", true); continue; }
      if (res.status >= 500 || res.ok) { last = new AiError("unavailable", `Sarvam had a problem: ${message}`, true); continue; }
      throw new AiError("rejected", `Sarvam did not accept the request: ${message}`);
    }
    throw last!;
  }

  private async cached<T>(service: SarvamService, model: string, keyParts: unknown, scope: Scope, estimateInr: number, run: () => Promise<{ value: T; costInr: number; units: Record<string, number>; requestId: string | null }>): Promise<T> {
    const key = hashOf({ v: 1, service, model, keyParts });
    const hit = await this.hooks.cacheGet(key);
    if (hit !== undefined) {
      await this.hooks.record({ service, model, costInr: 0, cached: true, ok: true, latencyMs: 0, units: {}, requestId: null }, scope);
      return hit as T;
    }
    const pending = this.inflight.get(key);
    if (pending) return pending as Promise<T>;
    const task = (async () => {
      await this.canSpend(estimateInr, scope);
      this.hold(scope, estimateInr);
      const t = performance.now();
      try {
        // Checked again now that this call is counted: of several that started together, only those that fit go on.
        if (this.heldAll > estimateInr) { this.release(scope, estimateInr); try { await this.canSpend(estimateInr, scope); } finally { this.hold(scope, estimateInr); } }
        const r = await run();
        await this.hooks.record({ service, model, costInr: r.costInr, cached: false, ok: true, latencyMs: Math.round(performance.now() - t), units: r.units, requestId: r.requestId }, scope);
        await this.hooks.cacheSet(key, service, r.value);
        return r.value;
      } catch (e) {
        if (e instanceof AiError && e.code === "budget") throw e;
        // An unusable answer was still paid for, and counts toward the budget.
        const paid = e as { costInr?: number; units?: Record<string, number>; requestId?: string | null };
        await this.hooks.record({ service, model, costInr: paid.costInr ?? 0, cached: false, ok: false, latencyMs: Math.round(performance.now() - t), units: paid.units ?? {}, requestId: paid.requestId ?? null, error: (e as Error).message }, scope);
        throw e;
      } finally { this.release(scope, estimateInr); }
    })();
    this.inflight.set(key, task);
    try { return await task; } finally { this.inflight.delete(key); }
  }

  private json(body: unknown, headers: Record<string, string> = {}): RequestInit { return { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }; }

  /** Schema-constrained generation. The reply is parsed and validated; one corrective retry, then it fails. */
  async structured<S extends z.ZodType>(o: { name: string; schema: S; system: string; user: string; maxTokens?: number; effort?: "low" | "medium" | null; session?: string }, scope: Scope): Promise<z.infer<S>> {
    const model = MODELS.reasoning, p = PRICES[model], maxTokens = o.maxTokens ?? 1800;
    const jsonSchema = plainSchema(z.toJSONSchema(o.schema, { target: "draft-7" }));
    const effort = o.effort === undefined ? "low" : o.effort;
    const est = ((o.system.length + o.user.length) / 3) * (p.inPerM / 1e6) + maxTokens * (p.outPerM / 1e6);
    return this.cached("chat", model, { n: o.name, s: o.system, u: o.user, j: jsonSchema, m: maxTokens, e: effort }, scope, est, async () => {
      const messages: { role: string; content: string }[] = [{ role: "system", content: o.system }, { role: "user", content: o.user }];
      let costInr = 0, requestId: string | null = null, problem = "";
      const units = { input: 0, cachedInput: 0, output: 0 };
      for (let attempt = 0; attempt < 2; attempt++) {
        const r = await this.request("/v2/chat/completions", this.json({
          model, messages, max_tokens: maxTokens, reasoning_effort: effort, temperature: 0,
          response_format: { type: "json_schema", json_schema: { name: o.name, strict: true, schema: jsonSchema } },
        }, o.session ? { "x-session-affinity": o.session } : {}), 60_000);
        const body = r.body as { choices?: { message?: { content?: string | null }; finish_reason?: string }[]; usage?: unknown };
        const usage = Usage.safeParse(body.usage ?? {}).data;
        const input = usage?.prompt_tokens ?? 0, cachedInput = usage?.prompt_tokens_details?.cached_tokens ?? 0, output = usage?.completion_tokens ?? 0;
        units.input += input; units.cachedInput += cachedInput; units.output += output;
        costInr += ((input - cachedInput) * p.inPerM + cachedInput * p.cachedPerM + output * p.outPerM) / 1e6;
        requestId = r.requestId;
        const content = body.choices?.[0]?.message?.content ?? "";
        // The decoder sometimes runs on whitespace until the limit. Asked once more, it nearly always finishes.
        if (body.choices?.[0]?.finish_reason === "length") {
          problem = "the reply was cut off";
          messages.splice(2, messages.length, { role: "user", content: "Your last reply was cut off. Send the complete JSON on one line, with no extra spaces." });
          continue;
        }
        let parsed: unknown;
        try { parsed = JSON.parse(content); } catch { problem = "the reply was not valid JSON"; continue; }
        const ok = o.schema.safeParse(parsed);
        if (ok.success) return { value: ok.data, costInr, units, requestId };
        problem = ok.error.issues.slice(0, 4).map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
        messages.push({ role: "assistant", content }, { role: "user", content: `That did not match the schema (${problem}). Send the corrected JSON only.` });
      }
      throw Object.assign(new AiError("bad_output", `The model's answer could not be used: ${problem}`, true), { costInr, units, requestId });
    });
  }

  /** Calibrated yes/no and multiple-choice answers. No text is generated. */
  async decide(state: string, questions: Record<string, Noul | Choice>, scope: Scope): Promise<Record<string, { p?: number; choice?: string; probabilities?: Record<string, number> }>> {
    const model = MODELS.decisions;
    return this.cached("decide", model, { state, questions }, scope, 0.01, async () => {
      const r = await this.request("/v2/systemone", this.json({ model, state, questions }), 30_000);
      const parsed = z.object({ answers: z.record(z.string(), z.object({ noul: z.number().optional(), choice: z.string().optional(), probabilities: z.record(z.string(), z.number()).optional() })), usage: z.record(z.string(), z.unknown()).optional() }).safeParse(r.body);
      if (!parsed.success || Object.keys(questions).some((q) => !parsed.data.answers[q])) throw new AiError("bad_output", "Sarvam Prism did not answer every question", true);
      const tokens = Number(parsed.data.usage?.prompt_tokens ?? parsed.data.usage?.input_tokens ?? parsed.data.usage?.total_tokens ?? 0);
      return { value: Object.fromEntries(Object.entries(parsed.data.answers).map(([k, a]) => [k, { p: a.noul, choice: a.choice, probabilities: a.probabilities }])), costInr: (tokens * PRICES[model].inPerM) / 1e6, units: { input: tokens }, requestId: r.requestId };
    });
  }

  /**
   * Sarvam-Translate with the language stated kept every requirement in our comparison (bench/results/translation.json);
   * Mayura handles Indian languages typed in Latin letters, where the language has to be detected.
   */
  async translate(text: string, chosen: string, to: string, scope: Scope): Promise<{ text: string; source: string }> {
    const from = languageOf(text, chosen);
    if (from === to || !text.trim()) return { text, source: from };
    const latin = from === "auto";
    if (latin && !isVoiceLanguage(to)) throw new AiError("rejected", "Choose the language first; it cannot be detected automatically");
    const model = latin ? MODELS.translate : MODELS.translateWide;
    const limit = model === MODELS.translate ? 950 : 1900;
    const plain = from === "hi-IN" ? LOANWORDS.reduce((t, [word, english]) => t.replace(word, english), text) : text;
    const parts = splitText(plain, limit);
    const out = await Promise.all(parts.map((input) => this.cached("translate", model, { input, from, to }, scope, (input.length / 1000) * PRICES.translatePer1kChars, async () => {
      const r = await this.request("/translate", this.json({ input, source_language_code: from, target_language_code: to, model, mode: "formal", numerals_format: "international" }), 30_000);
      const b = z.object({ translated_text: z.string(), source_language_code: z.string().nullish() }).safeParse(r.body);
      if (!b.success) throw new AiError("bad_output", "The translation came back empty", true);
      return { value: { text: b.data.translated_text, source: b.data.source_language_code ?? from }, costInr: (input.length / 1000) * PRICES.translatePer1kChars, units: { characters: input.length }, requestId: r.requestId };
    })));
    return { text: out.map((o) => o.text).join(" "), source: out[0]!.source };
  }

  async transcribe(audio: Uint8Array, mime: string, language: string | null, seconds: number, scope: Scope): Promise<{ text: string; language: string }> {
    return this.cached("transcribe", MODELS.speechToText, { digest: sha256Hex(audio), language }, scope, 0.3, async () => {
      const form = new FormData();
      form.set("file", new Blob([audio as BlobPart], { type: mime }), `clip.${mime.split("/")[1]?.split(";")[0] ?? "wav"}`);
      form.set("model", MODELS.speechToText);
      form.set("mode", "transcribe");
      form.set("language_code", language ?? "unknown");
      form.set("keyterms", JSON.stringify(["OLED", "USB", "RP2040", "LED", "rotary knob", "macro pad", "encoder"])); // one JSON array, as the live API asks
      const r = await this.request("/speech-to-text", { method: "POST", body: form }, 45_000);
      const b = z.object({ transcript: z.string(), language_code: z.string().nullish() }).safeParse(r.body);
      if (!b.success) throw new AiError("bad_output", "The recording could not be transcribed", true);
      return { value: { text: b.data.transcript.trim(), language: b.data.language_code ?? language ?? "en-IN" }, costInr: (seconds / 60) * PRICES.sttPerMinute, units: { seconds }, requestId: r.requestId };
    });
  }

  /** Bench notes spoken by a test operator become a clean sentence plus typed fields. */
  async dictate(audio: Uint8Array, mime: string, outputRules: string, seconds: number, scope: Scope): Promise<{ text: string; output: string | null; language: string | null }> {
    return this.cached("dictate", "dictate", { d: sha256Hex(audio), outputRules }, scope, 0.3, async () => {
      const form = new FormData();
      form.set("file", new Blob([audio as BlobPart], { type: mime }), `note.${mime.split("/")[1]?.split(";")[0] ?? "wav"}`);
      form.set("output_rules", outputRules);
      const r = await this.request("/v2/dictate", { method: "POST", body: form }, 45_000);
      const b = z.object({ text: z.string(), language_code: z.string().nullish(), output: z.object({ text: z.string().nullish() }).loose().nullish() }).safeParse(r.body);
      if (!b.success) throw new AiError("bad_output", "The note could not be processed", true);
      return { value: { text: b.data.text, output: b.data.output?.text ?? null, language: b.data.language_code ?? null }, costInr: (seconds / 60) * PRICES.dictatePerMinute, units: { seconds }, requestId: r.requestId };
    });
  }

  /** Returns base64 MP3. */
  async speak(text: string, language: string, scope: Scope): Promise<string> {
    if (!isVoiceLanguage(language)) throw new AiError("rejected", "Spoken replies are not available in this language");
    const input = text.slice(0, 1200);
    return this.cached("speak", MODELS.textToSpeech, { input, language }, scope, (input.length / 1000) * PRICES.ttsPer1kChars, async () => {
      const r = await this.request("/text-to-speech", this.json({ text: input, language_code: language, model: MODELS.textToSpeech, output_audio_codec: "mp3", speech_sample_rate: 24000, enable_preprocessing: true }), 45_000);
      const b = z.object({ audios: z.array(z.string()).min(1) }).safeParse(r.body);
      if (!b.success) throw new AiError("bad_output", "No audio was returned", true);
      return { value: b.data.audios[0]!, costInr: (input.length / 1000) * PRICES.ttsPer1kChars, units: { characters: input.length }, requestId: r.requestId };
    });
  }

  async embed(texts: string[], scope: Scope): Promise<number[][]> {
    const model = MODELS.embeddings;
    return this.cached("embed", model, texts, scope, 0.05, async () => {
      const r = await this.request("/v2/embeddings", this.json({ model, input: texts }), 30_000);
      const b = z.object({ data: z.array(z.object({ embedding: z.array(z.number()) })), usage: Usage.nullish() }).safeParse(r.body);
      if (!b.success || b.data.data.length !== texts.length) throw new AiError("bad_output", "Embeddings were incomplete", true);
      const tokens = b.data.usage?.prompt_tokens ?? 0;
      return { value: b.data.data.map((d) => d.embedding.map((x) => Math.round(x * 1e5) / 1e5)), costInr: (tokens * PRICES[model].inPerM) / 1e6, units: { input: tokens }, requestId: r.requestId };
    });
  }

  /** Datasheet pages to Markdown blocks for the catalog review queue. */
  async parseDocument(pdf: Uint8Array, name: string, pages: number, scope: Scope): Promise<{ page: number; text: string }[]> {
    return this.cached("document", "sarvam-vision-v1", { d: sha256Hex(pdf) }, scope, pages * PRICES.documentParsePerPage, async () => {
      const form = new FormData();
      form.set("file", new Blob([pdf as BlobPart], { type: "application/pdf" }), name);
      form.set("language", "en-IN");
      form.set("output_format", "md");
      const job = z.object({ job_id: z.string() }).parse((await this.request("/doc-ai/v1/job/parse", { method: "POST", body: form }, 60_000)).body);
      const id = encodeURIComponent(job.job_id);
      for (let i = 0; i < 60; i++) {
        await new Promise((r) => setTimeout(r, 4000));
        const st = z.object({ status: z.string() }).loose().parse((await this.request(`/doc-ai/v1/job/${id}/status`, { method: "GET" }, 30_000)).body);
        if (st.status === "completed" || st.status === "partially_completed") {
          const res = await this.request(`/doc-ai/v1/job/${id}/results`, { method: "GET" }, 60_000);
          // Keep the text only. The reply also carries signed links to the uploaded file, which must not reach our cache.
          const doc = DocResult.parse(res.body);
          const value = doc.documents.flatMap((d) => d.pages.map((p) => ({ page: p.page_num, text: p.blocks.map((b) => b.text).join("\n") })));
          const n = doc.usage?.pages_processed ?? pages;
          return { value, costInr: n * PRICES.documentParsePerPage, units: { pages: n }, requestId: job.job_id };
        }
        if (st.status === "failed" || st.status === "rejected") throw new AiError("rejected", `Document AI could not read the file (${st.status})`);
      }
      throw new AiError("unavailable", "Document AI took too long", true);
    });
  }
}

const DocResult = z.object({ usage: z.object({ pages_processed: z.number() }).optional(), documents: z.array(z.object({ pages: z.array(z.object({ page_num: z.number(), blocks: z.array(z.object({ text: z.string().default("") })) })) })) });

/** Drop keywords that only cost tokens or that constrained decoding may not support; Zod still enforces them. */
function plainSchema(s: unknown): unknown {
  if (Array.isArray(s)) return s.map(plainSchema);
  if (s === null || typeof s !== "object") return s;
  return Object.fromEntries(Object.entries(s).filter(([k]) => !["$schema", "minimum", "maximum"].includes(k)).map(([k, v]) => [k, plainSchema(v)]));
}

export function splitText(text: string, limit: number): string[] {
  if (text.length <= limit) return [text];
  const out: string[] = [];
  let rest = text;
  while (rest.length > limit) {
    const window = rest.slice(0, limit);
    const cut = Math.max(window.lastIndexOf("। "), window.lastIndexOf(". "), window.lastIndexOf("\n"), window.lastIndexOf("? "));
    const at = cut > limit * 0.4 ? cut + 1 : Math.max(window.lastIndexOf(" "), limit * 0.5) | 0;
    out.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  if (rest) out.push(rest);
  return out;
}
