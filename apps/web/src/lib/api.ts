import type {
  DatasheetView, GateView, Me, MessageView, OrderStatus, OrderView, Operation, Part, ProjectCard, ProjectEvent, ProjectView, ProposalView, PrototypeView, QuoteView, RevisionView, Role, TestProcedure,
} from "@matterwright/ir";
import type { ApiKeyView, BenchNote, Capabilities, Comparison, KeyScope, Member, Provider, Transcript, Usage } from "./types";

export class ApiFailure extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly details?: unknown) {
    super(message);
    this.name = "ApiFailure";
  }
}

export interface ResultInput { procedureId: string; value?: number; observation: string; pass?: boolean; instrument?: string; calibrationDue?: string; conditions: string }
export type StreamState = "connecting" | "live" | "reconnecting";
export interface StreamHandlers { onEvent: (e: ProjectEvent) => void; onState: (s: StreamState) => void }

/** Everything the studio asks of the server. The HTTP client and the sample-data client both implement it. */
export interface Api {
  me(): Promise<Me | null>;
  guest(): Promise<Me>;
  logout(): Promise<void>;
  capabilities(): Promise<Capabilities>;
  parts(q: string): Promise<Part[]>;
  transcribe(audio: Blob, seconds: number): Promise<Transcript>;
  /** A spoken test note, turned into an observation and a number to confirm. */
  benchNote(audio: Blob, seconds: number): Promise<BenchNote>;
  usage(): Promise<Usage>;
  datasheets(): Promise<DatasheetView[]>;
  uploadDatasheet(file: File, partId: string | null): Promise<DatasheetView>;
  reviewFact(id: string, factId: string, decision: "confirmed" | "rejected"): Promise<DatasheetView>;
  speak(text: string, language: string): Promise<Blob>;
  projects(): Promise<ProjectCard[]>;
  createProject(b: { text: string; language?: string; channel?: "text" | "voice"; english?: string }): Promise<ProjectView>;
  project(id: string): Promise<ProjectView>;
  retry(id: string): Promise<ProjectView>;
  deleteProject(id: string): Promise<void>;
  answers(id: string, answers: { questionId: string; value: string }[]): Promise<ProjectView>;
  selectCandidate(id: string, candidateId: string): Promise<RevisionView>;
  message(id: string, b: { text: string; language?: string }): Promise<{ message: MessageView; proposal: ProposalView | null }>;
  propose(id: string, b: { operations: Operation[]; expectedHead: string }): Promise<ProposalView>;
  accept(proposalId: string, expectedHead: string): Promise<RevisionView>;
  reject(proposalId: string, expectedHead: string): Promise<ProposalView>;
  duplicate(id: string): Promise<ProjectView>;
  members(id: string): Promise<Member[]>;
  addMember(id: string, b: { email: string; role: Role }): Promise<Member[]>;
  removeMember(id: string, userId: string): Promise<void>;
  revision(id: string): Promise<RevisionView>;
  build(id: string): Promise<RevisionView>;
  cancel(id: string): Promise<RevisionView>;
  repair(id: string): Promise<{ proposals: ProposalView[]; unrepairable: string[] }>;
  compare(id: string, otherId: string): Promise<Comparison>;
  testPlan(id: string): Promise<TestProcedure[]>;
  approve(id: string, b: { statement: string; scope: string }): Promise<GateView>;
  prototypes(id: string): Promise<PrototypeView[]>;
  addPrototype(id: string, b: { serial: string; revisionId: string }): Promise<PrototypeView>;
  addResult(prototypeId: string, b: ResultInput, photo?: File | null): Promise<PrototypeView>;
  syntheticRun(prototypeId: string): Promise<PrototypeView>;
  quotes(id: string): Promise<{ quotes: QuoteView[]; providers: Provider[] }>;
  addQuote(id: string, b: { quantity: number; providerId: string }): Promise<QuoteView>;
  quoteAction(id: string, action: "request" | "approve"): Promise<QuoteView>;
  recordQuote(id: string, b: { lines: { label: string; category: string; amountUsd: number }[]; leadTimeDays: number; validUntil: string; reference: string }): Promise<QuoteView>;
  orders(projectId: string): Promise<OrderView[]>;
  order(quoteId: string): Promise<OrderView>;
  transition(orderId: string, b: { to: OrderStatus; note: string }): Promise<OrderView>;
  keys(): Promise<ApiKeyView[]>;
  addKey(b: { name: string; scopes: KeyScope[] }): Promise<ApiKeyView>;
  deleteKey(id: string): Promise<void>;
  subscribe(projectId: string, h: StreamHandlers): () => void;
  bytes(url: string): Promise<ArrayBuffer>;
  text(url: string): Promise<string>;
}

const BASE = "/api/v1";

async function failure(res: Response): Promise<ApiFailure> {
  const body = await res.json().catch(() => null) as { error?: { code?: string; message?: string; details?: unknown } } | null;
  return new ApiFailure(res.status, body?.error?.code ?? `http_${res.status}`, body?.error?.message ?? "The server did not explain what went wrong. Try again in a moment.", body?.error?.details);
}

async function send(method: string, path: string, body?: unknown): Promise<Response> {
  const headers: Record<string, string> = { accept: "application/json" };
  let payload: BodyInit | undefined;
  if (body instanceof FormData) payload = body;
  else if (body !== undefined) { headers["content-type"] = "application/json"; payload = JSON.stringify(body); }
  if (method !== "GET") headers["idempotency-key"] = crypto.randomUUID();
  let res: Response;
  try {
    res = await fetch(path.startsWith("/api/") ? path : BASE + path, { method, headers, body: payload, credentials: "same-origin", cache: "no-store" });
  } catch {
    throw new ApiFailure(0, "unreachable", "Cannot reach MatterWright right now. Check your connection and try again.");
  }
  if (!res.ok) throw await failure(res);
  return res;
}
const get = async <T>(path: string): Promise<T> => (await send("GET", path)).json() as Promise<T>;
const post = async <T>(path: string, body?: unknown): Promise<T> => (await send("POST", path, body ?? {})).json() as Promise<T>;

const enc = encodeURIComponent;
function recording(audio: Blob, seconds: number): FormData {
  const form = new FormData();
  const ext = audio.type.includes("mp4") ? "m4a" : audio.type.includes("ogg") ? "ogg" : "webm";
  form.append("audio", audio, `recording.${ext}`);
  form.append("seconds", seconds.toFixed(1));
  return form;
}

export const http: Api = {
  me: () => get<Me>("/me").catch((e: unknown) => { if (e instanceof ApiFailure && e.status === 401) return null; throw e; }),
  guest: () => post("/auth/guest"),
  logout: async () => { await send("POST", "/auth/logout", {}); },
  capabilities: () => get("/capabilities"),
  parts: async (q) => (await get<{ parts: Part[] }>(`/catalog/parts?q=${enc(q)}`)).parts,
  transcribe: async (audio, seconds) => (await send("POST", "/voice/transcribe", recording(audio, seconds))).json() as Promise<Transcript>,
  benchNote: async (audio, seconds) => (await send("POST", "/voice/note", recording(audio, seconds))).json() as Promise<BenchNote>,
  usage: () => get("/usage"),
  datasheets: async () => (await get<{ datasheets: DatasheetView[] }>("/datasheets")).datasheets,
  uploadDatasheet: async (file, partId) => { const form = new FormData(); form.append("file", file); if (partId) form.append("partId", partId); return (await send("POST", "/datasheets", form)).json() as Promise<DatasheetView>; },
  reviewFact: (id, factId, decision) => post(`/datasheets/${enc(id)}/facts/${enc(factId)}/review`, { decision }),
  speak: async (text, language) => (await send("POST", "/voice/speak", { text, language })).blob(),
  projects: async () => (await get<{ projects: ProjectCard[] }>("/projects")).projects,
  createProject: (b) => post("/projects", b),
  project: (id) => get(`/projects/${enc(id)}`),
  retry: (id) => post(`/projects/${enc(id)}/retry`),
  deleteProject: async (id) => { await send("DELETE", `/projects/${enc(id)}`); },
  answers: (id, answers) => post(`/projects/${enc(id)}/answers`, { answers }),
  selectCandidate: (id, c) => post(`/projects/${enc(id)}/candidates/${enc(c)}/select`),
  message: (id, b) => post(`/projects/${enc(id)}/messages`, b),
  propose: (id, b) => post(`/projects/${enc(id)}/proposals`, b),
  accept: (id, expectedHead) => post(`/proposals/${enc(id)}/accept`, { expectedHead }),
  reject: (id, expectedHead) => post(`/proposals/${enc(id)}/reject`, { expectedHead }),
  duplicate: (id) => post(`/projects/${enc(id)}/duplicate`),
  members: async (id) => (await get<{ members: Member[] }>(`/projects/${enc(id)}/members`)).members,
  removeMember: async (id, u) => { await send("DELETE", `/projects/${enc(id)}/members/${enc(u)}`); },
  addMember: async (id, b) => (await post<{ members: Member[] }>(`/projects/${enc(id)}/members`, b)).members,
  revision: (id) => get(`/revisions/${enc(id)}`),
  build: (id) => post(`/revisions/${enc(id)}/build`),
  cancel: (id) => post(`/revisions/${enc(id)}/cancel`),
  repair: (id) => post(`/revisions/${enc(id)}/repair`),
  compare: (id, other) => get(`/revisions/${enc(id)}/compare/${enc(other)}`),
  testPlan: async (id) => (await get<{ procedures: TestProcedure[] }>(`/revisions/${enc(id)}/test-plan`)).procedures,
  approve: (id, b) => post(`/revisions/${enc(id)}/approvals`, b),
  prototypes: async (id) => (await get<{ prototypes: PrototypeView[] }>(`/projects/${enc(id)}/prototypes`)).prototypes,
  addPrototype: (id, b) => post(`/projects/${enc(id)}/prototypes`, b),
  addResult: (id, b, photo) => {
    if (!photo) return post(`/prototypes/${enc(id)}/results`, b);
    const form = new FormData();
    form.append("reading", JSON.stringify(b));
    form.append("file", photo);
    return post(`/prototypes/${enc(id)}/results`, form);
  },
  syntheticRun: (id) => post(`/prototypes/${enc(id)}/synthetic-run`),
  quotes: (id) => get(`/revisions/${enc(id)}/quotes`),
  addQuote: (id, b) => post(`/revisions/${enc(id)}/quotes`, b),
  quoteAction: (id, a) => post(`/quotes/${enc(id)}/${a}`),
  recordQuote: (id, b) => post(`/quotes/${enc(id)}/record`, b),
  orders: async (id) => (await get<{ orders: OrderView[] }>(`/projects/${enc(id)}/orders`)).orders,
  order: (id) => post(`/quotes/${enc(id)}/order`, { confirm: "ORDER" }),
  transition: (id, b) => post(`/orders/${enc(id)}/transition`, b),
  keys: async () => (await get<{ keys: ApiKeyView[] }>("/keys")).keys,
  addKey: (b) => post("/keys", b),
  deleteKey: async (id) => { await send("DELETE", `/keys/${enc(id)}`); },
  subscribe: (id, h) => {
    h.onState("connecting");
    let source: EventSource | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let wait = 1000;
    let stopped = false;
    const open = () => {
      source = new EventSource(`${BASE}/projects/${enc(id)}/events`);
      source.onopen = () => { wait = 1000; h.onState("live"); };
      source.onmessage = (m) => {
        try { h.onEvent(JSON.parse(m.data as string) as ProjectEvent); } catch { /* keep-alive or partial line */ }
      };
      source.onerror = () => {
        h.onState("reconnecting");
        // The browser retries on its own unless the server closed the stream for good.
        if (source?.readyState === EventSource.CLOSED && !stopped) {
          timer = setTimeout(open, wait);
          wait = Math.min(wait * 2, 15000);
        }
      };
    };
    open();
    return () => { stopped = true; clearTimeout(timer); source?.close(); };
  },
  bytes: async (url) => (await send("GET", url)).arrayBuffer(),
  text: async (url) => (await send("GET", url)).text(),
};

/**
 * Sample data exists only in development. Both constants are inlined at build
 * time, so a production build drops the branch and never bundles src/mock.
 */
export const MOCK = process.env.NODE_ENV !== "production" && process.env.NEXT_PUBLIC_MW_MOCK === "1";

let sample: Promise<Api> | undefined;
export function getApi(): Promise<Api> {
  if (process.env.NODE_ENV !== "production" && process.env.NEXT_PUBLIC_MW_MOCK === "1") {
    return (sample ??= import("../mock/client").then((m) => m.mockApi));
  }
  return Promise.resolve(http);
}

/** Call an endpoint on whichever client is active. */
export async function call<T>(fn: (api: Api) => Promise<T>): Promise<T> {
  return fn(await getApi());
}
