"use client";
import Link from "next/link";
import { useState } from "react";
import useSWR from "swr";
import { Shell } from "../../components/Shell";
import { Empty, Notice, Trouble } from "../../components/ui";
import { call } from "../../lib/api";
import { day, inr, when } from "../../lib/format";
import { useAction, useMe } from "../../lib/hooks";
import type { ApiKeyView, KeyScope } from "../../lib/types";
import s from "./settings.module.css";

const SCOPE: Record<KeyScope, { label: string; can: string }> = {
  read: { label: "Look", can: "See projects, files and check results" },
  design: { label: "Design", can: "Create projects and propose changes" },
  quote: { label: "Estimate", can: "Prepare price estimates" },
};
/** Service names from the gateway, in plain words. Unknown ones are shown as they come. */
const SERVICE: Record<string, string> = { chat: "Reading briefs and conversation", decide: "Safety and intent decisions", prism: "Safety and intent decisions", translate: "Translation", stt: "Speech to text", speech: "Speech to text", transcribe: "Speech to text", tts: "Spoken replies", embed: "Finding parts by meaning" };

export default function Settings() {
  const { data: me, error, isLoading, mutate } = useMe();
  if (isLoading) return <Shell><div className="page"><h1>Settings</h1></div></Shell>;
  return (
    <Shell>
      <div className={`page ${s.settings}`}>
        <h1>Settings</h1>
        <Trouble error={error} retry={() => void mutate()} />
        {!me && !error && <Empty title="Sign in to see your settings" action={<Link className="btn btn-main" href="/login?next=/settings">Sign in</Link>} />}
        {me && <>
          <section aria-labelledby="u"><h2 id="u">AI usage</h2><Usage spent={me.ai.spentInr} budget={me.ai.budgetInr} offline={me.ai.mode === "offline"} /></section>
          <section aria-labelledby="k"><h2 id="k">Access keys</h2>{me.user.guest ? <p className="muted">Keys let your own tools and agents use MatterWright. <Link href="/login?next=/settings">Create an account</Link> to make one.</p> : <Keys />}</section>
        </>}
      </div>
    </Shell>
  );
}

function Usage({ spent, budget, offline }: { spent: number; budget: number; offline: boolean }) {
  const { data, error, mutate } = useSWR("usage", () => call((a) => a.usage()));
  const part = budget > 0 ? Math.min(1, spent / budget) : 0;
  return (
    <div className="stack">
      {offline && <Notice><p><strong>AI is offline.</strong> No AI service is connected to this server, so nothing is being spent.</p></Notice>}
      <div className={s.meter}><p><strong>{inr(spent)}</strong> <span className="muted">of {inr(budget)} used</span></p><div role="meter" aria-label="AI budget used" aria-valuemin={0} aria-valuemax={budget} aria-valuenow={spent} aria-valuetext={`${inr(spent)} of ${inr(budget)}`}><i style={{ width: `${part * 100}%` }} /></div>{part >= 0.8 && <p className="small">When this runs out, voice and conversation stop. You can still edit with the controls and build.</p>}</div>
      <Trouble error={error} retry={() => void mutate()} />
      {data && data.byService.length > 0 && <div className="scroll-x"><table className={s.table}><thead><tr><th>Used for</th><th>Requests</th><th>Answered from memory</th><th>Cost</th></tr></thead><tbody>{data.byService.map((r) => <tr key={r.service + r.model}><td>{SERVICE[r.service] ?? r.service}<br /><span className="muted small">{r.model}{r.failed > 0 && `, ${r.failed} failed`}</span></td><td>{r.calls}</td><td>{r.cached}</td><td>{inr(Number(r.cost_inr))}</td></tr>)}</tbody></table></div>}
      {data && !data.byService.length && <p className="muted">No AI requests yet.</p>}
    </div>
  );
}

function Keys() {
  const { data, error, mutate } = useSWR<ApiKeyView[]>("keys", () => call((a) => a.keys()));
  const [name, setName] = useState(""), [scopes, setScopes] = useState<KeyScope[]>(["read"]), [made, setMade] = useState<string | null>(null), [copied, setCopied] = useState(false);
  const add = useAction(async () => { const k = await call((a) => a.addKey({ name: name.trim(), scopes })); setMade(k.key ?? null); setCopied(false); setName(""); await mutate(); });
  const remove = useAction(async (id: string) => { await call((a) => a.deleteKey(id)); await mutate(); });
  return (
    <div className="stack">
      <p className="muted">Let your own tools and agents use MatterWright. A key can never approve, order or enter test results. Only people can.</p>
      {made && <Notice tone="mark"><p><strong>Copy this key now. It is not shown again.</strong></p><p className="mono">{made}</p><p><button type="button" className="btn btn-sm" onClick={() => void navigator.clipboard.writeText(made).then(() => setCopied(true))}>{copied ? "Copied" : "Copy"}</button></p></Notice>}
      <Trouble error={error ?? remove.error} />
      {data && data.length > 0 && <ul className={s.keys}>{data.map((k) => <li key={k.id}><div className="grow"><strong>{k.name}</strong><p className="muted small">{k.scopes.map((x) => SCOPE[x as KeyScope]?.label ?? x).join(", ")}. {k.createdAt && `Made ${day(k.createdAt)}. `}{k.lastUsedAt ? `Last used ${when(k.lastUsedAt)}.` : "Never used."}</p></div><button type="button" className="btn btn-sm" disabled={remove.busy} onClick={() => void remove.run(k.id)} aria-label={`Remove ${k.name}`}>Remove</button></li>)}</ul>}
      <form className={s.add} onSubmit={(e) => { e.preventDefault(); void add.run(); }}>
        <label className="field"><span>Name for a new key</span><input className="input" required maxLength={60} placeholder="For example, laptop agent" value={name} onChange={(e) => setName(e.target.value)} /></label>
        <fieldset><legend className="small">It can</legend>{(Object.keys(SCOPE) as KeyScope[]).map((x) => <label key={x} className="row"><input type="checkbox" checked={scopes.includes(x)} onChange={(e) => setScopes(e.target.checked ? [...scopes, x] : scopes.filter((y) => y !== x))} /><span><strong>{SCOPE[x].label}</strong>. {SCOPE[x].can}</span></label>)}</fieldset>
        <Trouble error={add.error} />
        <button className="btn" disabled={add.busy || !scopes.length || !name.trim()}>Make a key</button>
        <p className="muted small">Give a key only what it needs.</p>
      </form>
    </div>
  );
}
