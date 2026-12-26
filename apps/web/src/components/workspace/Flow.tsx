"use client";
import type { CandidateView, ProjectView, Question, Requirement } from "@matterwright/ir";
import { useRouter } from "next/navigation";
import { Fragment, useMemo, useState } from "react";
import { mutate } from "swr";
import { call } from "../../lib/api";
import { mm, plural, rupees } from "../../lib/format";
import { useAction } from "../../lib/hooks";
import { htmlLang, languageName } from "../../lib/languages";
import { canEdit, howChecked } from "../../lib/words";
import { Notice, Spinner, Trouble } from "../ui";
import s from "./Flow.module.css";

/** Everything before the first build, on one page that grows as the brief becomes a design. */
export function Flow({ project: p }: { project: ProjectView }) {
  const busy = p.stage === "compiling";
  const answered = p.questions.length > 0 && p.stage !== "clarifying";
  return (
    <div className={s.flow}>
      <Words p={p} />
      {busy && <Working text={p.stageDetail ?? "Reading your brief"} />}
      {p.stage === "rejected" && <Rejected p={p} />}
      {p.stage === "error" && <Stopped p={p} />}
      {p.stage === "clarifying" && <Questions p={p} />}
      {answered && !busy && p.stage !== "rejected" && <section className={s.part}><h2>Your answers</h2><dl className={s.answers}>{p.questions.map((q) => <div key={q.id}><dt>{q.question}</dt><dd>{answerText(q)}</dd></div>)}</dl></section>}
      {p.stage === "choosing" && <Candidates p={p} />}
      {p.spec && p.stage !== "rejected" && !busy && <Spec p={p} />}
      {p.stage === "designing" && !p.headRevisionId && <Working text="Setting up the design" />}
    </div>
  );
}
const answerText = (q: Question) => q.options.find((o) => o.value === q.answer)?.label ?? q.answer ?? "Skipped";

function Words({ p }: { p: ProjectView }) {
  const foreign = p.intent.english && p.intent.english !== p.intent.text;
  // Underline the exact phrases that became requirements.
  const quotes = useMemo(() => (p.spec?.requirements ?? []).flatMap((r) => (r.source.type === "user" ? [r.source.quote] : [])), [p.spec]);
  return (
    <section className={s.words} aria-labelledby="w">
      <h2 id="w">{p.intent.channel === "voice" ? "What you said" : "What you asked for"}</h2>
      <blockquote lang={htmlLang(p.intent.language)}><Marked text={p.intent.text} quotes={quotes} /></blockquote>
      {foreign && <p className="muted">From {languageName(p.intent.language)}: <Marked text={p.intent.english} quotes={quotes} /></p>}
    </section>
  );
}
function Marked({ text, quotes }: { text: string; quotes: string[] }) {
  const spans = quotes.flatMap((q) => { const i = q ? text.toLowerCase().indexOf(q.toLowerCase()) : -1; return i < 0 ? [] : [[i, i + q.length] as const]; }).sort((a, b) => a[0] - b[0]);
  const out: React.ReactNode[] = [];
  let at = 0;
  for (const [a, b] of spans) { if (a < at) continue; out.push(text.slice(at, a), <mark key={a}>{text.slice(a, b)}</mark>); at = b; }
  return <>{out}{text.slice(at)}</>;
}

function Working({ text }: { text: string }) {
  return <div className={s.working} role="status"><Spinner size={18} /><div><p>{text}</p><p className="muted small">You can leave this page. It carries on without you.</p></div></div>;
}

function Questions({ p }: { p: ProjectView }) {
  const [answers, setAnswers] = useState<Record<string, string>>(() => Object.fromEntries(p.questions.flatMap((q) => (q.answer ? [[q.id, q.answer]] : []))));
  const send = useAction(async () => {
    const next = await call((a) => a.answers(p.id, Object.entries(answers).filter(([, v]) => v.trim()).map(([questionId, value]) => ({ questionId, value }))));
    await mutate(["project", p.id], next, { revalidate: false });
  });
  const missing = p.questions.filter((q) => !answers[q.id]?.trim()).length;
  const can = canEdit(p.role);
  return (
    <section className={s.part} aria-labelledby="q">
      <h2 id="q">{p.questions.length === 1 ? "One question first" : `${plural(p.questions.length, "question")} first`}</h2>
      <form className={s.questions} onSubmit={(e) => { e.preventDefault(); void send.run(); }}>
        {p.questions.map((q) => {
          const listed = q.options.some((o) => o.value === answers[q.id]);
          return (
            <fieldset key={q.id} disabled={!can || send.busy}>
              <legend>{q.local ? <><span lang={htmlLang(p.intent.language)}>{q.local.question}</span><span className="muted small" style={{ display: "block", fontWeight: 400 }}>{q.question}</span></> : q.question}</legend>
              <p className="muted small">{q.local ? <><span lang={htmlLang(p.intent.language)}>{q.local.why}</span><br />{q.why}</> : q.why}</p>
              <div className={s.chips}>
                {q.options.map((o) => <label key={o.value}><input type="radio" name={q.id} value={o.value} checked={answers[q.id] === o.value} onChange={() => setAnswers((a) => ({ ...a, [q.id]: o.value }))} /><span>{o.label}</span></label>)}
                {q.allowOther && <input className="input" aria-label={`Something else: ${q.question}`} placeholder="Something else" value={listed ? "" : answers[q.id] ?? ""} onChange={(e) => setAnswers((a) => ({ ...a, [q.id]: e.target.value }))} />}
              </div>
            </fieldset>
          );
        })}
        <Trouble error={send.error} />
        <div className="row wrap"><button type="submit" className="btn btn-main" disabled={send.busy || !can || missing > 0}>{send.busy ? <><Spinner /> Sending</> : "Continue"}</button>{missing > 0 && can && <span className="muted small">{plural(missing, "question")} left</span>}{!can && <span className="muted small">Only the owner or an engineer can answer.</span>}</div>
      </form>
    </section>
  );
}

const SOURCE = { user: "You said", clarification: "You answered", assumption: "We assumed" } as const;
export function RequirementSource({ r }: { r: Requirement }) {
  const src = r.source;
  return (
    <div className={s.source}>
      {src.type === "assumption" ? <span className="tag tag-mark">{SOURCE.assumption}</span> : <span className="muted small">{SOURCE[src.type]}</span>}
      <span>{src.type === "user" ? <q>{src.quote}</q> : src.type === "clarification" ? src.answer : src.reason}</span>
    </div>
  );
}
const PRIORITY = { must: "Must have", should: "Should have", could: "Nice to have" } as const;

function Spec({ p }: { p: ProjectView }) {
  const spec = p.spec!;
  return (
    <section className={s.part} aria-labelledby="s">
      <h2 id="s">What it has to do</h2>
      <div className={s.spec} role="table" aria-label="Specification">
        <div role="row" className={s.specHead}><span role="columnheader">Requirement</span><span role="columnheader">Where it came from</span><span role="columnheader">How it will be checked</span></div>
        {spec.requirements.map((r) => (
          <div role="row" key={r.id}>
            <div role="cell"><p>{r.statement}</p>{r.priority !== "must" && <p className="muted small">{PRIORITY[r.priority]}</p>}</div>
            <div role="cell"><RequirementSource r={r} /></div>
            <div role="cell" className="small">{howChecked(r)}</div>
          </div>
        ))}
      </div>
      {spec.assumptions.length > 0 && <div className={s.assume}><h3>Also assumed</h3><ul>{spec.assumptions.map((a) => <li key={a}>{a}</li>)}</ul><p className="muted small">If one of these is wrong, say so in the conversation after you choose a design.</p></div>}
      {spec.conflicts.map((c) => <Notice key={c.message} tone="mark"><p>{c.message}</p></Notice>)}
      {spec.unsupported.map((u) => <Notice key={u.message}><p><strong>Left out:</strong> {u.message}</p>{u.alternative && <p>{u.alternative}</p>}</Notice>)}
    </section>
  );
}

const CARD = { w: 85.6, d: 54 }; // ISO/IEC 7810 ID-1, the size of a bank card

/** All options at one scale, standing on one line, next to something everyone has held. */
function Candidates({ p }: { p: ProjectView }) {
  const router = useRouter();
  const pick = useAction(async (id: string) => {
    const r = await call((a) => a.selectCandidate(p.id, id));
    await mutate(["revision", r.id], r, { revalidate: false });
    await mutate(["project", p.id]);
    router.replace(`/p/${p.id}`);
  });
  const [choosing, setChoosing] = useState<string | null>(null);
  const list = p.candidates, real = list.filter((c) => c.metrics.widthMm > 0);
  const maxW = Math.max(CARD.w, ...real.map((c) => c.metrics.widthMm)), maxD = Math.max(CARD.d, ...real.map((c) => c.metrics.depthMm)), maxH = Math.max(20, ...real.map((c) => c.metrics.heightMm));
  const can = canEdit(p.role);
  const feasible = list.filter((c) => c.feasible).length;
  return (
    <section className={`${s.part} ${s.candidates}`} aria-labelledby="c">
      <div className={s.candHead}><h2 id="c">{feasible > 1 ? "Choose a design" : feasible === 1 ? "One design fits" : "Nothing fits all your limits yet"}</h2><p className="muted small">Drawn to the same scale. The dashed outline is a bank card.</p></div>
      <Trouble error={pick.error} />
      <ul className={s.cands} style={{ "--n": list.length } as React.CSSProperties}>
        {list.map((c) => (
          <li key={c.id} className={c.feasible ? "" : s.out}>
            {c.metrics.widthMm > 0 ? <Silhouette c={c} max={[maxW, maxD, maxH]} /> : <div className={s.noShape}>No shape to show</div>}
            <div className={s.candText}>
              <div className="row between"><h3>{c.name}</h3>{c.recommended && <span className="tag tag-mark">Best match</span>}</div>
              <p className="small muted">{c.tagline}</p>
              {c.metrics.unitCostUsd > 0 && <p className={s.price}><strong>{rupees(c.metrics.unitCostUsd)}</strong> <span className="small muted">for one, estimated</span></p>}
              {c.feasible ? (
                <ul className={s.trade}>{c.tradeoffs.good.map((t) => <li key={t} data-sign="+">{t}</li>)}{c.tradeoffs.bad.map((t) => <li key={t} data-sign="−">{t}</li>)}</ul>
              ) : <div className={s.why}><p><strong>Why it is ruled out</strong></p>{c.problems.map((x) => <p key={x} className="small">{x}</p>)}</div>}
              <p className="small muted dim">{c.parts.map((x) => `${x.quantity > 1 ? `${x.quantity} × ` : ""}${x.name}`).join(", ")}</p>
            </div>
            <div className={s.pick}>
              {c.feasible && <button type="button" className={`btn ${c.recommended ? "btn-main" : ""}`} disabled={!can || pick.busy} onClick={() => { setChoosing(c.id); void pick.run(c.id); }}>{pick.busy && choosing === c.id ? <><Spinner /> Starting</> : <>Build this<span className="sr">: {c.name}</span></>}</button>}
            </div>
          </li>
        ))}
      </ul>
      {!can && <p className="muted small">Only the owner or an engineer can choose.</p>}
      {(p.spec?.excluded?.length ?? 0) > 0 && <details className="small"><summary>Parts we did not use</summary><ul className="stack" style={{ gap: 6, paddingTop: 8 }}>{p.spec!.excluded!.map((x) => <li key={x} className="muted">{x}</li>)}</ul></details>}
    </section>
  );
}

function Silhouette({ c, max: [mw, md, mh] }: { c: CandidateView; max: [number, number, number] }) {
  const { widthMm: w, depthMm: d, heightMm: h } = c.metrics, pad = 14, W = mw + pad * 2 + 8, gap = 16, H = md + gap + mh + pad + 18;
  const x = (W - w) / 2 + 4, y = 4 + md - d, floor = 4 + md + gap + mh;
  const arrow = (x1: number, x2: number, yy: number) => `M${x1} ${yy - 2.5}v5M${x2} ${yy - 2.5}v5M${x1} ${yy}H${x2}M${x1 + 3} ${yy - 1.6}L${x1} ${yy}l3 1.6M${x2 - 3} ${yy - 1.6}L${x2} ${yy}l-3 1.6`;
  const up = (yy1: number, yy2: number, xx: number) => `M${xx - 2.5} ${yy1}h5M${xx - 2.5} ${yy2}h5M${xx} ${yy1}V${yy2}`;
  return (
    <svg className={s.sil} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${mm(w)} by ${mm(d)} millimetres on the desk, ${mm(h)} millimetres high`}>
      <rect className={s.silBody} x={x} y={y} width={w} height={d} rx="6" />
      <rect className={s.silCard} x={(W - CARD.w) / 2 + 4} y={4 + md - CARD.d} width={CARD.w} height={CARD.d} rx="3.2" />
      <path className={s.silDim} d={up(y, 4 + md, x - 6)} />
      <text x={x - 8.5} y={y + d / 2} transform={`rotate(-90 ${x - 8.5} ${y + d / 2})`} textAnchor="middle">{mm(d)}</text>
      <rect className={s.silBody} x={x} y={floor - h} width={w} height={h} rx="3" />
      <path className={s.silFloor} d={`M0 ${floor}H${W}`} />
      <path className={s.silDim} d={up(floor - h, floor, x - 6)} />
      <text x={x - 8.5} y={floor - h / 2} transform={`rotate(-90 ${x - 8.5} ${floor - h / 2})`} textAnchor="middle">{mm(h)}</text>
      <path className={s.silDim} d={arrow(x, x + w, floor + 7)} />
      <text x={x + w / 2} y={floor + 16} textAnchor="middle">{mm(w)} mm</text>
    </svg>
  );
}

function Rejected({ p }: { p: ProjectView }) {
  const router = useRouter();
  const alternatives = (p.spec?.unsupported ?? []).filter((u) => u.alternative);
  const start = useAction(async (text: string) => { const n = await call((a) => a.createProject({ text, language: "en-IN", channel: "text" })); router.push(`/p/${n.id}`); });
  return (
    <section className={s.part} aria-labelledby="r">
      <h2 id="r">We should not design this one</h2>
      {p.spec?.localDetail && <p className={s.lead} lang={htmlLang(p.intent.language)}>{p.spec.localDetail}</p>}
      <p className={p.spec?.localDetail ? "muted" : s.lead}>{p.stageDetail ?? p.spec?.envelope.reasons[0]}</p>
      {p.spec && p.spec.unsupported.length > 0 && <ul className={s.reasons}>{p.spec.unsupported.map((u) => <li key={u.message}>{u.message}</li>)}</ul>}
      {alternatives.length > 0 && <div className={s.alt}><h3>What we can make instead</h3>{alternatives.map((u, i) => <Fragment key={i}><p>{u.alternative}</p><button type="button" className="btn btn-main" disabled={start.busy} onClick={() => void start.run(u.alternative!)}>{start.busy ? <><Spinner /> Starting</> : "Design this instead"}</button></Fragment>)}</div>}
      <Trouble error={start.error} />
      <p className="small muted"><a href="/">Write a new brief</a> or read <a href="/about">what is supported</a>.</p>
    </section>
  );
}
function Stopped({ p }: { p: ProjectView }) {
  const again = useAction(async () => { await mutate(["project", p.id], await call((a) => a.retry(p.id)), { revalidate: false }); });
  // Trying the same words again cannot help when they are in a language that cannot be read right now.
  const english = p.stageDetail?.startsWith("AI is offline, so requests") ?? false;
  return (
    <section className={s.part}>
      <h2>This stopped before a design was ready</h2>
      <p className={s.lead}>{p.stageDetail ?? "The brief could not be turned into a specification."}</p>
      <Trouble error={again.error} />
      <div className="row wrap">{english && <a className="btn btn-main" href="/">Write it in English</a>}{canEdit(p.role) && <button type="button" className={english ? "btn" : "btn btn-main"} disabled={again.busy} onClick={() => void again.run()}>{again.busy ? <><Spinner /> Trying again</> : "Try again"}</button>}{!english && <a className="btn" href="/">Write a new brief</a>}</div>
    </section>
  );
}
