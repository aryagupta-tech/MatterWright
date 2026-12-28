"use client";
import type { Me, NodeView, ProjectView, RevisionView } from "@matterwright/ir";
import { useCallback, useEffect, useState } from "react";
import useSWR, { mutate as globalMutate } from "swr";
import { ApiFailure, call, getApi, type StreamState } from "./api";

/** A lost connection or a restarting server mends itself, so keep asking. A refusal will not change. */
const RETRY = { shouldRetryOnError: (e: ApiFailure) => e.status === 0 || e.status >= 500, errorRetryInterval: 1000 };

export const useMe = () => useSWR<Me | null, ApiFailure>("me", () => call((a) => a.me()), { revalidateOnFocus: false, ...RETRY });

/** Whether AI is off. A visitor without a session is told too, from the public description of this server. */
export function useOffline(): boolean {
  const { data: me } = useMe();
  const { data: cap } = useSWR(me === null ? "capabilities" : null, () => call((a) => a.capabilities()), { revalidateOnFocus: false, shouldRetryOnError: false });
  return (me?.ai.mode ?? cap?.ai?.mode) === "offline";
}

/** Anyone can begin. If there is no session yet, start a guest one quietly. */
let starting: Promise<Me> | null = null;
export function ensureSession(): Promise<Me> { return (starting ??= begin().finally(() => { starting = null; })); }
async function begin(): Promise<Me> {
  const me = await call((a) => a.me());
  if (me) return me;
  const guest = await call((a) => a.guest());
  await globalMutate("me", guest, { revalidate: false });
  return guest;
}

/** For pages that need a session to show anything. Starts one if there is none. */
export function useSession() {
  const me = useMe();
  const none = me.data === null;
  useEffect(() => { if (none) void ensureSession().catch(() => {}); }, [none]);
  return me;
}

export const useProject = (id: string) =>
  useSWR<ProjectView, ApiFailure>(["project", id], () => call((a) => a.project(id)), { keepPreviousData: true, ...RETRY });
export const useRevision = (id: string | null | undefined) =>
  useSWR<RevisionView, ApiFailure>(id ? ["revision", id] : null, () => call((a) => a.revision(id!)), { keepPreviousData: true, ...RETRY });

/** Live updates. Node events patch the cached revision in place; everything else refetches. */
export function useProjectEvents(projectId: string, enabled: boolean): StreamState {
  const [state, setState] = useState<StreamState>("connecting");
  useEffect(() => {
    if (!enabled) return;
    let close: (() => void) | undefined;
    let gone = false;
    let everLive = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refetch = () => { clearTimeout(timer); timer = setTimeout(() => void globalMutate(["project", projectId]), 80); };
    void getApi().then((api) => {
      if (gone) return;
      close = api.subscribe(projectId, {
        onState: (s) => {
          setState(s);
          if (s === "live") {
            // Catch up on anything missed while disconnected.
            if (everLive) { refetch(); void globalMutate((k) => Array.isArray(k) && k[0] === "revision"); }
            everLive = true;
          }
        },
        onEvent: (e) => {
          if (e.type === "node") {
            void globalMutate<RevisionView>(["revision", e.revisionId], (r) => (r ? { ...r, nodes: upsert(r.nodes, e.node) } : r), { revalidate: false });
            if (e.node.status === "succeeded" || e.node.status === "failed") void globalMutate(["revision", e.revisionId]);
          } else if (e.type === "revision") { void globalMutate(["revision", e.revisionId]); refetch(); }
          else if (e.type === "message") {
            void globalMutate<ProjectView>(["project", projectId], (p) => (p && !p.messages.some((m) => m.id === e.message.id) ? { ...p, messages: [...p.messages, e.message] } : p), { revalidate: false });
          } else refetch();
        },
      });
    });
    return () => { gone = true; clearTimeout(timer); close?.(); };
  }, [projectId, enabled]);
  return state;
}
const upsert = (nodes: NodeView[], node: NodeView) => (nodes.some((n) => n.kind === node.kind) ? nodes.map((n) => (n.kind === node.kind ? node : n)) : [...nodes, node]);

/** Run one server action at a time, with its error kept next to the button that caused it. */
export function useAction<A extends unknown[], T>(fn: (...a: A) => Promise<T>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiFailure | Error | null>(null);
  const run = useCallback(async (...a: A): Promise<T | undefined> => {
    setBusy(true); setError(null);
    try { return await fn(...a); }
    catch (e) { setError(e instanceof Error ? e : new Error(String(e))); return undefined; }
    finally { setBusy(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fn]);
  return { run, busy, error, clear: () => setError(null) };
}

/** A remembered per-browser preference. */
export function usePref<T extends string>(key: string, initial: T): [T, (v: T) => void] {
  const [value, setValue] = useState<T>(initial);
  useEffect(() => {
    try { const v = localStorage.getItem(`mw-${key}`); if (v) setValue(v as T); } catch { /* storage blocked */ }
    const sync = (e: Event) => setValue((e as CustomEvent<T>).detail);
    window.addEventListener(`mw-pref-${key}`, sync);
    return () => window.removeEventListener(`mw-pref-${key}`, sync);
  }, [key]);
  return [value, useCallback((v: T) => {
    setValue(v);
    try { localStorage.setItem(`mw-${key}`, v); } catch { /* storage blocked */ }
    window.dispatchEvent(new CustomEvent(`mw-pref-${key}`, { detail: v }));
  }, [key])];
}

export function useMedia(query: string): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const m = matchMedia(query);
    const f = () => setOn(m.matches);
    f(); m.addEventListener("change", f);
    return () => m.removeEventListener("change", f);
  }, [query]);
  return on;
}
