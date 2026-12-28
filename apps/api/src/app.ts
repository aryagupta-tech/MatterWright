import { MODELS, PROHIBITED, SarvamGateway, TEXT_LANGUAGES, VOICE_LANGUAGES, AiError, isVoiceLanguage, readDatasheet } from "@matterwright/ai";
import { ENGINE_PROTOCOL, HOME_PRINT_COLS, IR_VERSION, KEYBOARD_LAYOUTS, Operation, type DatasheetReading, type DatasheetView, type Me, type Part, type ProjectEvent } from "@matterwright/ir";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { secureHeaders } from "hono/secure-headers";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { actorFromKey, actorFromSession, createAccount, upgradeGuest, createKey, hashToken, login, openSession, type Actor, type Scope } from "./auth.ts";
import { newId, type Config } from "./config.ts";
import type { Db, Row } from "./db.ts";
import { countPages } from "./pdf.ts";
import { ApiFailure, forbidden, notFound } from "./errors.ts";
import { Reading } from "./lab.ts";
import { Make, PROVIDERS } from "./make.ts";
import { MODULES } from "./modules.ts";
import { fileSlug } from "./report.ts";
import { log, type Orchestrator } from "./orchestrator.ts";
import { Projects } from "./projects.ts";
import type { BlobStore } from "./store.ts";

type Env = { Variables: { actor: Actor; requestId: string } };
export interface Deps { config: Config; db: Db; store: BlobStore; orch: Orchestrator; ai: SarvamGateway; catalog: Map<string, Part>; projects: Projects }

/** Fixed-window limiter. One API process is supported, so memory is enough. */
class Limiter {
  private hits = new Map<string, { n: number; reset: number }>();
  take(key: string, max: number, windowMs: number): void {
    const now = Date.now();
    if (this.hits.size > 20_000) for (const [k, v] of this.hits) if (v.reset < now) this.hits.delete(k);
    const h = this.hits.get(key);
    if (!h || h.reset < now) { this.hits.set(key, { n: 1, reset: now + windowMs }); return; }
    if (++h.n > max) throw new ApiFailure(429, "rate_limited", "Too many requests. Wait a moment and try again.");
  }
}

const Email = z.email().max(200).transform((s) => s.toLowerCase());
const Lang = z.enum([...Object.keys(VOICE_LANGUAGES), ...Object.keys(TEXT_LANGUAGES)] as [string, ...string[]]);
const Text = (max: number) => z.string().trim().min(1).max(max);

export function createApp(d: Deps): Hono<Env> {
  const { config, db, projects } = d;
  const make = new Make(projects, d.store);
  const limit = new Limiter();
  const app = new Hono<Env>();
  const started = Date.now();
  const counters = { requests: 0, errors: 0 };

  app.use(secureHeaders());
  app.use(async (c, next) => {
    counters.requests++;
    c.set("requestId", crypto.randomUUID());
    c.header("x-request-id", c.get("requestId"));
    await next();
    if (c.res.status >= 500) counters.errors++;
  });
  app.onError((e, c) => {
    if (e instanceof ApiFailure) return c.json({ error: { code: e.code, message: e.message, ...(e.details === undefined ? {} : { details: e.details }) } }, e.status);
    if (e instanceof AiError) return c.json({ error: { code: `ai_${e.code}`, message: e.message } }, e.code === "budget" || e.code === "credits" ? 402 : e.code === "rejected" ? 422 : 503);
    if (e instanceof z.ZodError) return c.json({ error: { code: "invalid", message: "Some of the information sent is not valid", details: e.issues.slice(0, 10).map((i) => ({ path: i.path.join("."), message: i.message })) } }, 422);
    if (e instanceof SyntaxError) return c.json({ error: { code: "invalid", message: "The request body is not valid JSON" } }, 400);
    log("request_failed", { requestId: c.get("requestId"), path: c.req.path, message: (e as Error).stack }, "error");
    return c.json({ error: { code: "internal", message: "Something went wrong on our side. Try again.", details: { requestId: c.get("requestId") } } }, 500);
  });
  app.notFound((c) => c.json({ error: { code: "not_found", message: "There is nothing at this address" } }, 404));

  app.get("/healthz", async (c) => { await db.query("select 1"); return c.json({ ok: true }); });

  const api = new Hono<Env>();
  const tooLarge = () => { throw new ApiFailure(413, "too_large", "That is too large to upload"); };
  const small = bodyLimit({ maxSize: 64 * 1024, onError: tooLarge }), large = bodyLimit({ maxSize: 11 * 1024 * 1024, onError: tooLarge });
  /** Files are read only after sign-in, and only a few at a time, so strangers cannot fill the memory. */
  const isUpload = (c: Context) => c.req.method === "POST" && (/\/(datasheets|voice\/(transcribe|note))$/.test(c.req.path)
    || (/\/prototypes\/[^/]+\/results$/.test(c.req.path) && !!c.req.header("content-type")?.startsWith("multipart/form-data")));
  let uploads = 0;
  api.use((c, next) => (isUpload(c) ? next() : small(c, next)));
  /** Cookie requests that change something must come from the studio's own origin. */
  api.use(async (c, next) => {
    if (!["GET", "HEAD", "OPTIONS"].includes(c.req.method) && !c.req.header("authorization")) {
      const site = c.req.header("sec-fetch-site"), origin = c.req.header("origin");
      if ((site && !["same-origin", "same-site", "none"].includes(site)) || (origin && !config.allowedOrigins.includes(origin))) throw forbidden("This request came from another site");
    }
    await next();
  });
  /** Behind the studio every visitor arrives from one address, so the nearest proxy's note of the real one is used when it is trusted. */
  const ip = (c: Context) => (config.trustProxy && c.req.header("x-forwarded-for")?.split(",").at(-1)?.trim()) || ((c.env as { incoming?: { socket?: { remoteAddress?: string } } })?.incoming?.socket?.remoteAddress ?? "local");
  const json = async <S extends z.ZodType>(c: Context, s: S): Promise<z.infer<S>> => s.parse(await c.req.json());

  const start = async (c: Context<Env>, a: { userId: string; orgId: string }, days: number) => {
    const token = await openSession(db, a.userId, a.orgId, days);
    setCookie(c, "mw_session", token, { httpOnly: true, sameSite: "Lax", secure: config.cookieSecure, path: "/", maxAge: days * 86400 });
    return c.json(await me((await actorFromSession(db, token))!));
  };
  const me = async (a: Actor): Promise<Me> => {
    const o = (await db.query("select o.name, o.ai_budget_inr, coalesce((select sum(cost_inr) from ai_calls where org_id = o.id), 0) as spent from orgs o where o.id = $1", [a.orgId]))[0]!;
    return { user: { id: a.userId, email: a.email, name: a.name, guest: a.guest, qualifiedReviewer: await projects.qualified(a) }, org: { id: a.orgId, name: o.name, role: a.role }, ai: { mode: d.ai.live ? "live" : "offline", spentInr: Math.round(Number(o.spent) * 100) / 100, budgetInr: Number(o.ai_budget_inr) } };
  };

  // ---- public -------------------------------------------------------------
  api.post("/auth/signup", async (c) => { limit.take(`auth:${ip(c)}`, 20, 600_000); const b = await json(c, z.object({ email: Email, password: z.string().min(10, "Use at least 10 characters").max(200), name: Text(60) })); const token = getCookie(c, "mw_session"), was = token ? await actorFromSession(db, token) : null;
    return start(c, was?.guest ? await upgradeGuest(db, was, b) : await createAccount(db, { ...b, guest: false }), 30); });
  api.post("/auth/login", async (c) => { limit.take(`auth:${ip(c)}`, 20, 600_000); const b = await json(c, z.object({ email: Email, password: z.string().max(200) })); limit.take(`login:${b.email}`, 8, 600_000); return start(c, await login(db, b.email, b.password), 30); });
  api.post("/auth/guest", async (c) => { limit.take(`guest:${ip(c)}`, 20, 3_600_000); return start(c, await createAccount(db, { email: null, password: null, name: "Guest", guest: true }), config.guestDays); });
  api.post("/auth/logout", async (c) => { const t = getCookie(c, "mw_session"); if (t) await db.query("delete from sessions where token_hash = $1", [hashToken(t)]); deleteCookie(c, "mw_session", { path: "/" }); return c.body(null, 204); });
  api.get("/capabilities", async (c) => c.json({
    apiVersion: "v1", irVersion: IR_VERSION, engineProtocol: ENGINE_PROTOCOL,
    deviceClasses: ["desk-controller", "sensor-display", "environment-monitor", "led-accessory", "keyboard"],
    blocks: { buttons: { max: 12 }, keyboards: { max: 1, keys: KEYBOARD_LAYOUTS.map((l) => l.keys.length), homePrintMaxKeys: Math.max(...KEYBOARD_LAYOUTS.filter((l) => l.cols <= HOME_PRINT_COLS).map((l) => l.keys.length)) }, encoders: { max: 2 }, displays: { max: 1 }, leds: { max: 6 }, climateSensors: { max: 1 }, lightSensors: { max: 1 }, buzzers: { max: 1 } },
    electrical: { supply: "USB 5 V", logic: "3.3 V", layers: 2 },
    prohibited: Object.entries(PROHIBITED).map(([id, p]) => ({ id, label: p.label, why: p.why, alternative: p.alternative })),
    languages: { voiceAndText: VOICE_LANGUAGES, textOnly: TEXT_LANGUAGES },
    ai: { mode: d.ai.live ? "live" : "offline", models: MODELS },
    engines: await d.orch.health(),
    outputs: ["KiCad 9 project", "Gerber and drill", "STEP", "STL", "UF2 firmware", "firmware source"],
    providers: PROVIDERS,
    prototypeApproval: { roles: ["owner", "reviewer"], qualifiedCredential: true, guest: false, apiKey: false, manualQuoteMaxUnits: 1 },
    requiresPerson: ["prototype approval", "physical test entry", "quote approval", "ordering"],
    notProvided: ["certification", "real supplier integration", "strength, thermal or EMC simulation"],
    operations: z.toJSONSchema(Operation),
  }));
  api.get("/modules", (c) => c.json({ modules: MODULES }));

  // ---- everything below needs an identity ----------------------------------
  api.use(async (c, next) => {
    const auth = c.req.header("authorization");
    let actor: Actor | null = null;
    if (auth) { const m = /^Bearer (mwk_[A-Za-z0-9_-]+)$/.exec(auth); actor = m ? await actorFromKey(db, m[1]!) : null; }
    else { const t = getCookie(c, "mw_session"); actor = t ? await actorFromSession(db, t) : null; }
    if (!actor) throw new ApiFailure(401, "unauthenticated", "Sign in to continue");
    limit.take(`actor:${actor.keyId ?? actor.userId}`, 1200, 60_000);
    const write = !["GET", "HEAD"].includes(c.req.method);
    const need: Scope = !write ? "read" : /\/quotes|\/orders/.test(c.req.path) ? "quote" : "design";
    if (!actor.scopes.includes(need)) throw forbidden(`This key does not have the "${need}" permission`);
    c.set("actor", actor);

    if (isUpload(c)) {
      limit.take(`upload:${actor.orgId}`, 30, 60_000);
      if (uploads >= 6) throw new ApiFailure(503, "busy", "Several files are being received right now. Try again in a moment.");
      uploads++;
      try { return await large(c, next) as never; } finally { uploads--; }
    }
    // The reply to a new key holds the key itself, so it is never kept.
    const idem = write && !/\/keys(\/|$)/.test(c.req.path) ? c.req.header("idempotency-key") : undefined;
    if (!idem) return next();
    if (idem.length > 100) throw new ApiFailure(400, "bad_idempotency_key", "The idempotency key is too long");
    const key = hashToken(`${actor.userId}\n${c.req.method}\n${c.req.path}\n${idem}`);
    const claimed = await db.query("insert into idempotency (key, status, body) values ($1, 0, '') on conflict do nothing returning key", [key]);
    if (!claimed.length) {
      const old = (await db.query("select status, body from idempotency where key = $1", [key]))[0];
      if (!old || old.status === 0) throw new ApiFailure(409, "in_progress", "The same request is still being processed");
      c.res = new Response(old.body, { status: old.status, headers: { "content-type": "application/json", "idempotent-replay": "true" } });
      return;
    }
    await next();
    if (c.res.status < 400 && c.res.headers.get("content-type")?.includes("json")) await db.query("update idempotency set status = $2, body = $3 where key = $1", [key, c.res.status, await c.res.clone().text()]);
    else await db.query("delete from idempotency where key = $1", [key]);
  });
  const who = (c: Context<Env>) => c.get("actor");
  const id = (c: Context, k = "id") => c.req.param(k)!;

  api.get("/me", async (c) => c.json(await me(who(c))));
  api.get("/usage", async (c) => c.json({ byService: await db.query("select service, model, count(*)::int as calls, count(*) filter (where cached)::int as cached, sum(cost_inr) as cost_inr, count(*) filter (where not ok)::int as failed from ai_calls where org_id = $1 group by service, model order by service", [who(c).orgId]) }));

  // ---- catalog ------------------------------------------------------------
  const partText = (p: Part) => `title: ${p.name} | text: ${p.manufacturer} ${p.mpn}. ${p.description} ${p.category} ${p.tags.join(" ")}`;
  api.get("/catalog/parts", async (c) => {
    const q = c.req.query("q")?.trim().slice(0, 200), all = [...d.catalog.values()];
    if (!q) return c.json({ parts: all, method: "all" });
    const hit = all.filter((p) => `${p.name} ${p.mpn} ${p.manufacturer} ${p.category} ${p.tags.join(" ")}`.toLowerCase().includes(q.toLowerCase()));
    // Exact text first; meaning-based search only when words alone find nothing.
    if (hit.length || !d.ai.live) return c.json({ parts: hit, method: "text" });
    const scope = { orgId: who(c).orgId };
    const [docs, query] = await Promise.all([d.ai.embed(all.map(partText), scope), d.ai.embed([`task: search result | query: ${q}`], scope)]);
    const ranked = all.map((p, i) => ({ p, s: docs[i]!.reduce((t, x, k) => t + x * query[0]![k]!, 0) })).sort((a, b) => b.s - a.s);
    return c.json({ parts: ranked.slice(0, 6).map((r) => r.p), method: "meaning" });
  });
  api.get("/catalog/parts/:id", (c) => { const p = d.catalog.get(id(c)); if (!p) throw notFound("part"); return c.json(p); });
  api.get("/catalog/parts/:id/alternatives", (c) => {
    const p = d.catalog.get(id(c));
    if (!p) throw notFound("part");
    return c.json({ parts: [...d.catalog.values()].filter((x) => x.category === p.category && x.id !== p.id && x.status === "VERIFIED"), note: "A swap is always previewed and checked again before it becomes part of a design." });
  });

  // ---- datasheets ---------------------------------------------------------
  /** Reads a component datasheet for the review queue. Results never change the catalog by themselves. */
  api.post("/datasheets", async (c) => {
    const a = who(c);
    if (!d.ai.live) throw new ApiFailure(503, "ai_offline", "Reading datasheets needs a Sarvam API key");
    limit.take(`datasheet:${a.orgId}`, 10, 600_000);
    const form = await c.req.formData(), f = form.get("file"), partId = form.get("partId");
    if (!(f instanceof File) || f.size < 100) throw new ApiFailure(422, "no_file", "Choose a PDF file");
    if (f.size > 8_000_000) throw new ApiFailure(413, "too_large", "Keep the PDF under 8 MB");
    const bytes = new Uint8Array(await f.arrayBuffer());
    if (new TextDecoder("latin1").decode(bytes.subarray(0, 5)) !== "%PDF-") throw new ApiFailure(422, "not_pdf", "This file is not a PDF");
    const pages = countPages(bytes);
    if (!pages) throw new ApiFailure(422, "unreadable_pdf", "The pages of this PDF cannot be counted. Print it to a new PDF and try that one.");
    if (pages > 12) throw new ApiFailure(422, "too_many_pages", `This file has ${pages} pages. Upload only the pages with electrical characteristics, at most 12.`);
    const part = typeof partId === "string" && partId ? d.catalog.get(partId) : null;
    if (part === undefined) throw notFound("part");
    if ((await db.query("select count(*)::int as n from datasheets where org_id = $1", [a.orgId]))[0]!.n >= (a.guest ? 5 : 100)) throw new ApiFailure(429, "quota", "This workspace has reached its datasheet limit");
    await d.ai.canSpend(pages * 0.5, { orgId: a.orgId });
    const did = newId("dsh"), sha = await d.store.put(bytes), name = f.name.replace(/[^\w .()-]/g, "_").slice(0, 120) || "datasheet.pdf";
    await db.query("insert into datasheets (id, org_id, part_id, name, sha256, status, created_by) values ($1,$2,$3,$4,$5,'reading',$6)", [did, a.orgId, part?.id ?? null, name, sha, a.name]);
    projects.run(readDatasheet(bytes, "datasheet.pdf", pages, part, d.ai, { orgId: a.orgId }).then(
      (r) => db.query("update datasheets set status = 'review', result = $2 where id = $1", [did, JSON.stringify(r)]),
      (e) => db.query("update datasheets set status = 'failed', error = $2 where id = $1", [did, e instanceof AiError ? e.message : "The file could not be read"]),
    ));
    await projects.audit(a, "datasheet.upload", did, { part: part?.id ?? null, sha256: sha });
    return c.json(await sheet(a, did), 201);
  });
  const sheetView = (r: Row): DatasheetView => ({ id: r.id, partId: r.part_id, name: r.name, sha256: r.sha256, status: r.status, error: r.error, createdBy: r.created_by, createdAt: r.created_at, reading: r.result as DatasheetReading | null, note: "Reviewed values support a catalog change. They do not verify a part by themselves." });
  const sheet = async (a: Actor, sid: string) => { const r = (await db.query("select * from datasheets where id = $1 and org_id = $2", [sid, a.orgId]))[0]; if (!r) throw notFound("datasheet"); return sheetView(r); };
  api.get("/datasheets", async (c) => c.json({ datasheets: (await db.query("select * from datasheets where org_id = $1 order by created_at desc limit 50", [who(c).orgId])).map(sheetView) }));
  api.get("/datasheets/:id", async (c) => c.json(await sheet(who(c), id(c))));
  api.post("/datasheets/:id/facts/:fact/review", async (c) => {
    const a = who(c), b = await json(c, z.object({ decision: z.enum(["confirmed", "rejected"]) }));
    if (a.via !== "session" || a.role === "viewer") throw forbidden("Values have to be reviewed by a signed-in person");
    await db.tx(async (t) => {
      const r = (await t.query("select result from datasheets where id = $1 and org_id = $2 for update", [id(c), a.orgId]))[0];
      const reading = r?.result as DatasheetReading | null | undefined, fact = reading?.facts.find((x) => x.id === id(c, "fact"));
      if (!reading || !fact) throw notFound("value");
      Object.assign(fact, { review: b.decision, reviewer: a.name, reviewedAt: new Date().toISOString() });
      await t.query("update datasheets set result = $2 where id = $1", [id(c), JSON.stringify(reading)]);
    });
    await projects.audit(a, "datasheet.review", id(c), { fact: id(c, "fact"), decision: b.decision });
    return c.json(await sheet(a, id(c)));
  });

  // ---- voice --------------------------------------------------------------
  /** The longest clip accepted. Budgets count every clip as this long, because its real length is only known to the caller. */
  const CLIP_S = 30;
  api.post("/voice/transcribe", async (c) => {
    const a = who(c);
    limit.take(`voice:${a.orgId}`, 30, 60_000);
    const form = await c.req.formData();
    const f = form.get("audio"), lang = form.get("language");
    if (!(f instanceof Blob) || f.size === 0) throw new ApiFailure(422, "no_audio", "No recording was received");
    if (f.size > 10_000_000) throw new ApiFailure(413, "too_large", "Keep recordings under 30 seconds");
    if (!/^(audio|video)\/(webm|ogg|wav|x-wav|wave|mpeg|mp3|mp4|m4a|x-m4a|aac|flac)/.test(f.type)) throw new ApiFailure(422, "bad_audio", "This kind of recording is not supported");
    const bytes = new Uint8Array(await f.arrayBuffer());
    const t = await d.ai.transcribe(bytes, f.type, typeof lang === "string" && lang && lang !== "auto" ? Lang.parse(lang) : null, CLIP_S, { orgId: a.orgId });
    if (!t.text) throw new ApiFailure(422, "no_speech", "No words were recognised. Try again a little closer to the microphone.");
    const english = t.language === "en-IN" ? t.text : (await d.ai.translate(t.text, t.language, "en-IN", { orgId: a.orgId })).text;
    return c.json({ text: t.text, language: t.language, english });
  });
  api.post("/voice/speak", async (c) => {
    const a = who(c), b = await json(c, z.object({ text: Text(1200), language: Lang }));
    limit.take(`voice:${a.orgId}`, 30, 60_000);
    const text = b.language === "en-IN" ? b.text : (await d.ai.translate(b.text, "en-IN", b.language, { orgId: a.orgId })).text;
    const audio = Buffer.from(await d.ai.speak(text, b.language, { orgId: a.orgId }), "base64");
    return c.body(new Uint8Array(audio), 200, { "content-type": "audio/mpeg", "cache-control": "private, max-age=86400" });
  });
  /** Spoken bench notes for the test lab, through Dictate. */
  api.post("/voice/note", async (c) => {
    const a = who(c), form = await c.req.formData(), f = form.get("audio");
    limit.take(`voice:${a.orgId}`, 30, 60_000);
    if (!(f instanceof Blob) || !f.size || f.size > 10_000_000) throw new ApiFailure(422, "no_audio", "No usable recording was received");
    const r = await d.ai.dictate(new Uint8Array(await f.arrayBuffer()), f.type, 'Write one JSON object with key "value" (the measured number, or null if none was spoken). Never invent a number.', CLIP_S, { orgId: a.orgId });
    let value: number | null = null;
    try { const o = JSON.parse((r.output ?? "").replace(/^```(json)?|```$/g, "")) as { value?: unknown }; if (typeof o.value === "number") value = o.value; } catch { /* the plain text still stands */ }
    return c.json({ transcript: r.text, observation: r.text, value, note: "Check the number before you save it." });
  });

  // ---- projects -----------------------------------------------------------
  api.get("/projects", async (c) => { limit.take(`list:${who(c).userId}`, 60, 60_000); return c.json({ projects: await projects.list(who(c)) }); });
  api.post("/projects", async (c) => { limit.take(`create:${who(c).orgId}`, 20, 600_000); const b = await json(c, z.object({ text: Text(3000), language: Lang.optional(), channel: z.enum(["text", "voice"]).optional(), english: z.string().max(4000).optional() })); return c.json(await projects.create(who(c), { text: b.text, ...(b.language ? { language: b.language } : {}), ...(b.english ? { english: b.english } : {}), channel: who(c).via === "key" ? "api" : (b.channel ?? "text") }), 201); });
  api.get("/projects/:id", async (c) => c.json(await projects.view(who(c), id(c))));
  api.delete("/projects/:id", async (c) => { const { row, role } = await projects.access(who(c), id(c), "edit"); if (role !== "owner" || row.org_id !== who(c).orgId) throw forbidden("Only the owner can delete a project"); if (row.head_revision_id) await d.orch.cancel(row.head_revision_id); await db.query("delete from projects where id = $1", [id(c)]); await projects.audit(who(c), "project.delete", id(c)); return c.body(null, 204); });
  api.get("/projects/:id/events", async (c) => {
    const { row } = await projects.access(who(c), id(c));
    return streamSSE(c, async (s) => {
      const queue: ProjectEvent[] = [];
      let wake: () => void = () => {};
      const on = (e: ProjectEvent) => { if (queue.length < 500) queue.push(e); wake(); };
      d.orch.events.on(row.id, on);
      s.onAbort(() => { d.orch.events.off(row.id, on); wake(); });
      try {
        await s.writeSSE({ data: JSON.stringify({ type: "project", projectId: row.id }) });
        while (!s.aborted && !s.closed) {
          if (!queue.length) await Promise.race([new Promise<void>((r) => { wake = r; }), s.sleep(20_000)]);
          if (queue.length) while (queue.length) await s.writeSSE({ data: JSON.stringify(queue.shift()) });
          else await s.write(": keep-alive\n\n");
        }
      } finally { d.orch.events.off(row.id, on); }
    });
  });
  /** Builds use shared machines, so one workspace cannot fill the queue. */
  const building = (c: Context<Env>) => limit.take(`build:${who(c).orgId}`, who(c).guest ? 20 : 60, 3_600_000);
  api.post("/projects/:id/answers", async (c) => c.json(await projects.answer(who(c), id(c), (await json(c, z.object({ answers: z.array(z.object({ questionId: z.string(), value: Text(100) })).min(1).max(10) }))).answers)));
  api.post("/projects/:id/retry", async (c) => c.json(await projects.retry(who(c), id(c))));
  api.post("/projects/:id/candidates/:cid/select", async (c) => { building(c); return c.json(await projects.select(who(c), id(c), id(c, "cid")), 201); });
  api.post("/projects/:id/messages", async (c) => { limit.take(`chat:${who(c).orgId}`, 30, 60_000); const b = await json(c, z.object({ text: Text(1500), language: Lang.default("en-IN") })); return c.json(await projects.message(who(c), id(c), b.text, b.language)); });
  api.post("/projects/:id/proposals", async (c) => { const b = await json(c, z.object({ operations: z.array(Operation).min(1).max(20), expectedHead: z.string() })); return c.json(await projects.propose(who(c), id(c), b.operations, b.expectedHead, who(c).via === "key" ? "api" : "control"), 201); });
  api.post("/projects/:id/duplicate", async (c) => { building(c); return c.json(await projects.duplicate(who(c), id(c)), 201); });
  const members = async (c: Context<Env>) => { await projects.access(who(c), id(c)); return c.json({ members: await db.query("select u.id, u.name, u.email, m.role from project_members m join users u on u.id = m.user_id where m.project_id = $1 order by u.name", [id(c)]) }); };
  api.get("/projects/:id/members", members);
  api.post("/projects/:id/members", async (c) => {
    const { row, role } = await projects.access(who(c), id(c), "edit");
    if (role !== "owner" || who(c).via !== "session") throw forbidden("Only the owner can share a project");
    const b = await json(c, z.object({ email: Email, role: z.enum(["engineer", "reviewer", "viewer"]) }));
    const u = (await db.query("select id from users where email = $1", [b.email]))[0];
    if (!u) throw new ApiFailure(422, "no_such_user", "Ask them to create an account first, then share the project");
    if (b.role === "reviewer" && !(await db.query("select 1 from reviewer_credentials where user_id = $1 and verified_at <= now() and expires_at > now()", [u.id])).length)
      throw new ApiFailure(422, "not_qualified", "This person has no current reviewer credential. No access was granted.");
    await db.query("insert into project_members (project_id, user_id, role) values ($1,$2,$3) on conflict (project_id, user_id) do update set role = excluded.role", [row.id, u.id, b.role]);
    await projects.audit(who(c), "project.share", row.id, { user: u.id, role: b.role });
    return members(c);
  });

  /** The owner can remove anyone; anyone can leave. */
  api.delete("/projects/:id/members/:user", async (c) => {
    const { row, role } = await projects.access(who(c), id(c)), user = id(c, "user");
    if (who(c).via !== "session" || (role !== "owner" && user !== who(c).userId)) throw forbidden("Only the owner can remove other people");
    await db.query("delete from project_members where project_id = $1 and user_id = $2", [row.id, user]);
    await projects.audit(who(c), "project.unshare", row.id, { user });
    return c.body(null, 204);
  });

  const Decide = z.object({ expectedHead: z.string().optional() }).default({});
  const body = async (c: Context) => { const t = await c.req.text(); return t.trim() ? JSON.parse(t) as unknown : {}; };
  api.get("/proposals/:id", async (c) => { const p = (await db.query("select * from proposals where id = $1", [id(c)]))[0]; if (!p) throw notFound("change"); await projects.access(who(c), p.project_id); return c.json({ ...p.body, id: p.id, status: p.status }); });
  api.post("/proposals/:id/accept", async (c) => { building(c); return c.json((await projects.decide(who(c), id(c), true, Decide.parse(await body(c)).expectedHead)).revision, 201); });
  api.post("/proposals/:id/reject", async (c) => c.json((await projects.decide(who(c), id(c), false)).proposal));

  // ---- revisions ----------------------------------------------------------
  api.get("/revisions/:id", async (c) => c.json(await projects.revision(who(c), id(c))));
  api.post("/revisions/:id/build", async (c) => { building(c); await projects.revisionAccess(who(c), id(c), "edit"); await d.orch.resume(id(c)); return c.json(await projects.revision(who(c), id(c))); });
  api.post("/revisions/:id/cancel", async (c) => { await projects.revisionAccess(who(c), id(c), "edit"); await d.orch.cancel(id(c)); return c.json(await projects.revision(who(c), id(c))); });
  api.post("/revisions/:id/repair", async (c) => c.json(await projects.repair(who(c), id(c))));
  api.get("/revisions/:id/compare/:other", async (c) => c.json(await projects.compare(who(c), id(c), id(c, "other"))));
  api.get("/artifacts/:id/content", async (c) => {
    const a = (await db.query("select a.*, p.name as project_name, r.number from artifacts a join projects p on p.id = a.project_id join revisions r on r.id = a.revision_id where a.id = $1", [id(c)]))[0];
    if (!a) throw notFound("file");
    await projects.access(who(c), a.project_id).catch((e) => { throw e instanceof ApiFailure && e.status === 404 ? notFound("file") : e; });
    const etag = `"${a.sha256}"`;
    if (c.req.header("if-none-match") === etag) return c.body(null, 304);
    const inline = c.req.query("download") === undefined && ["image/svg+xml", "image/png", "model/gltf-binary", "application/json", "text/plain", "text/csv"].includes(a.media_type);
    return c.body(new Uint8Array(await d.store.get(a.sha256)), 200, {
      "content-type": a.media_type, etag, "cache-control": "private, max-age=31536000, immutable", "content-disposition": `${inline ? "inline" : "attachment"}; filename="${a.kind === "engineering-package" ? `${fileSlug(a.project_name)}-v${a.number}.zip` : String(a.name).split("/").at(-1)!.replace(/[^A-Za-z0-9._-]/g, "_")}"`,
      // Engine output is untrusted: even an SVG opened directly may not run anything.
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; sandbox", "x-content-type-options": "nosniff",
    });
  });

  // ---- test lab, quotes, orders --------------------------------------------
  api.get("/revisions/:id/check-report", async (c) => { const r = await projects.checkReport(who(c), id(c)); return c.body(r.text, 200, { "content-type": "text/markdown; charset=utf-8", "cache-control": "private, no-store", "content-disposition": `attachment; filename="${r.name}"`, "x-content-type-options": "nosniff" }); });
  api.get("/revisions/:id/test-plan", async (c) => c.json({ procedures: await make.plan(who(c), id(c)) }));
  api.post("/revisions/:id/approvals", async (c) => { const b = await json(c, z.object({ statement: z.string().trim().min(20, "Say in a sentence what you reviewed").max(1000), scope: Text(200) })); return c.json(await make.approve(who(c), id(c), b.statement, b.scope), 201); });
  api.get("/projects/:id/prototypes", async (c) => c.json({ prototypes: await make.prototypes(who(c), id(c)) }));
  api.post("/projects/:id/prototypes", async (c) => { const b = await json(c, z.object({ serial: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{1,31}$/, "Use letters, digits and dashes"), revisionId: z.string() })); return c.json(await make.registerPrototype(who(c), id(c), b.serial, b.revisionId), 201); });
  /** JSON, or a form with the same JSON in "reading" and a photo or instrument screenshot in "file". */
  api.post("/prototypes/:id/results", async (c) => {
    if (!isUpload(c)) return c.json(await make.record(who(c), id(c), await json(c, Reading)), 201);
    await make.checkOperator(who(c), id(c));
    const form = await c.req.formData(), f = form.get("file"), reading = form.get("reading");
    if (!(f instanceof File)) throw new ApiFailure(422, "no_file", "Choose a photo or screenshot");
    return c.json(await make.record(who(c), id(c), Reading.parse(JSON.parse(typeof reading === "string" ? reading : "")), "physical", f), 201);
  });
  api.get("/prototypes/:id/results/:result/capture", async (c) => {
    const r = await make.capture(who(c), id(c), id(c, "result"));
    return c.body(new Uint8Array(r.bytes), 200, { "content-type": r.mediaType, "cache-control": "private, no-store", "content-disposition": `inline; filename="${r.filename}"`, "content-security-policy": "default-src 'none'; sandbox", "x-content-type-options": "nosniff" });
  });
  api.post("/prototypes/:id/synthetic-run", async (c) => c.json(await make.syntheticRun(who(c), id(c)), 201));
  api.get("/revisions/:id/quotes", async (c) => c.json({ quotes: await make.quotes(who(c), id(c)), providers: PROVIDERS }));
  api.post("/revisions/:id/quotes", async (c) => { const b = await json(c, z.object({ quantity: z.number().int().min(1).max(1000), providerId: z.string() })); return c.json(await make.draftQuote(who(c), id(c), b.quantity, b.providerId), 201); });
  api.post("/quotes/:id/request", async (c) => c.json(await make.requestQuote(who(c), id(c))));
  api.post("/quotes/:id/record", async (c) => { const b = await json(c, z.object({ lines: z.array(z.object({ label: Text(80), category: Text(40), amountUsd: z.number().nonnegative().max(1e6) })).min(1).max(40), leadTimeDays: z.number().int().min(0).max(365), validUntil: z.iso.date(), reference: Text(80) })); return c.json(await make.recordQuote(who(c), id(c), b.lines, b.leadTimeDays, b.validUntil, b.reference)); });
  api.post("/quotes/:id/approve", async (c) => c.json(await make.approveQuote(who(c), id(c))));
  api.post("/quotes/:id/order", async (c) => { await json(c, z.object({ confirm: z.literal("ORDER") })); return c.json(await make.order(who(c), id(c)), 201); });
  api.get("/projects/:id/orders", async (c) => c.json({ orders: await make.orders(who(c), id(c)) }));
  api.post("/orders/:id/transition", async (c) => { const b = await json(c, z.object({ to: z.enum(["IN_PRODUCTION", "INSPECTION", "SHIPPED", "DELIVERED", "PARTIALLY_FULFILLED", "REWORK", "FAILED", "CANCELLED"]), note: Text(300) })); return c.json(await make.transition(who(c), id(c), b.to, b.note)); });

  // ---- keys and operations --------------------------------------------------
  const person = (c: Context<Env>) => { if (who(c).via !== "session") throw forbidden("Manage keys while signed in, not with another key"); return who(c); };
  api.get("/keys", async (c) => c.json({ keys: await db.query("select id, name, scopes, created_at as \"createdAt\", last_used_at as \"lastUsedAt\" from api_keys where org_id = $1 order by created_at desc", [person(c).orgId]) }));
  api.post("/keys", async (c) => { const a = person(c); const b = await json(c, z.object({ name: Text(60), scopes: z.array(z.enum(["read", "design", "quote"])).min(1) })); const k = await createKey(db, a, b.name, [...new Set(b.scopes)]); await projects.audit(a, "key.create", k.id, { scopes: b.scopes }); return c.json(k, 201); });
  api.delete("/keys/:id", async (c) => { const a = person(c); await db.query("delete from api_keys where id = $1 and org_id = $2", [id(c), a.orgId]); await projects.audit(a, "key.delete", id(c)); return c.body(null, 204); });
  api.get("/status", async (c) => {
    const q = (await db.query("select count(*) filter (where n.status = 'queued')::int as queued, count(*) filter (where n.status = 'running')::int as running, coalesce(extract(epoch from now() - min(n.queued_at) filter (where n.status = 'queued')), 0)::float as oldest_wait_s from nodes n join revisions r on r.id = n.revision_id join projects p on p.id = r.project_id where p.org_id = $1", [who(c).orgId]))[0]!;
    return c.json({ uptimeS: Math.round((Date.now() - started) / 1000), ...counters, engines: await d.orch.health(), orchestrator: d.orch.stats, queue: q });
  });

  app.route("/api/v1", api);
  return app;
}
