import type { NextRequest } from "next/server";

/**
 * Same-origin proxy to the API. The target is read per request, so one built
 * image works against any MW_API_URL, and event streams pass through unbuffered.
 */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const HOP = new Set(["connection", "keep-alive", "transfer-encoding", "upgrade", "host", "content-length", "te", "trailer", "proxy-authorization", "proxy-authenticate", "accept-encoding", "expect"]);

async function forward(req: NextRequest): Promise<Response> {
  const base = process.env.MW_API_URL ?? "http://localhost:8787";
  const target = new URL(req.nextUrl.pathname + req.nextUrl.search, base);
  const headers = new Headers();
  req.headers.forEach((value, key) => { if (!HOP.has(key)) headers.set(key, value); });
  headers.set("x-forwarded-host", req.headers.get("host") ?? "");

  const read = req.method === "GET" || req.method === "HEAD";
  const ask = () => fetch(target, {
    method: req.method,
    headers,
    body: read ? undefined : req.body,
    // Node's fetch needs this to send a streamed body.
    duplex: "half",
    redirect: "manual",
    signal: req.signal,
    cache: "no-store",
  } as RequestInit & { duplex: "half" });

  let upstream: Response;
  try {
    // An idle connection can close just as it is used again. Asking twice is safe for a read, never for a change.
    upstream = await (read ? ask().catch(async (e: unknown) => { if (req.signal.aborted) throw e; await new Promise((r) => setTimeout(r, 150)); return ask(); }) : ask());
  } catch (e) {
    const cause = e instanceof Error ? (e.cause as { code?: string } | undefined)?.code ?? e.name : "unknown";
    if (!req.signal.aborted) console.error(JSON.stringify({ level: "error", event: "api_unreachable", at: new Date().toISOString(), method: req.method, cause }));
    return Response.json({ error: { code: "api_unreachable", message: "The MatterWright server is not answering. Your work is saved; this page will pick up again when it is back." } }, { status: 503 });
  }

  const out = new Headers();
  upstream.headers.forEach((value, key) => { if (!HOP.has(key) && key !== "content-encoding" && key !== "set-cookie") out.set(key, value); });
  for (const cookie of upstream.headers.getSetCookie()) out.append("set-cookie", cookie);
  if (upstream.headers.get("content-type")?.startsWith("text/event-stream")) {
    // no-transform keeps compression from holding events back.
    out.set("cache-control", "no-cache, no-transform");
    out.set("x-accel-buffering", "no");
  }
  return new Response(upstream.body, { status: upstream.status, headers: out });
}

export { forward as GET, forward as POST, forward as PUT, forward as PATCH, forward as DELETE };
