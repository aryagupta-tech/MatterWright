"use client";
import type { CandidateView, Part, ProjectView, Question, Requirement } from "@matterwright/ir";
import { useRouter } from "next/navigation";
import { Fragment, useMemo, useState } from "react";
import useSWR, { mutate } from "swr";
import { call } from "../../lib/api";
import { mm, plural, rupees } from "../../lib/format";
import { useAction, useMe } from "../../lib/hooks";
import { htmlLang, languageName } from "../../lib/languages";
import { canEdit, howChecked } from "../../lib/words";
import { Notice, Spinner, Trouble } from "../ui";
import s from "./Flow.module.css";

/** Everything before the first build, on one page that grows as the brief becomes a design. */
export function Flow({ project: p }: { project: ProjectView }) {
  const busy = p.stage === "compiling";
  return (
    <div className={s.flow}>
      <Words p={p} />
      {busy && <Working text={p.stageDetail ?? "Reading your brief"} />}
      {p.stage === "rejected" && <Rejected p={p} />}
      {p.stage === "error" && <Stopped p={p} />}
      {p.stage === "clarifying" && <Questions p={p} />}
      {p.spec && p.stage !== "rejected" && !busy && <Heed p={p} />}
      {p.stage === "choosing" && <Candidates p={p} />}
      {p.spec && p.stage !== "rejected" && !busy && <Spec p={p} />}
      {p.stage === "designing" && !p.headRevisionId && <Working text="Setting up the design" />}
    </div>
  );
}
const answerText = (q: Question) => q.options.find((o) => o.value === q.answer)?.label ?? q.answer ?? "Skipped";

const foreign = (p: ProjectView) => !!p.intent.english && p.intent.english !== p.intent.text;
/** The exact phrases that became requirements, to underline. */
const quotesOf = (p: ProjectView) => (p.spec?.requirements ?? []).flatMap((r) => (r.source.type === "user" ? [r.source.quote] : []));

function Words({ p }: { p: ProjectView }) {
  const quotes = useMemo(() => quotesOf(p), [p]);
  // While choosing, the designs matter most, so a long brief is cut short here and kept whole in the details.
  return (
    <section className={`${s.words} ${p.stage === "choosing" ? s.brief : ""}`} aria-labelledby="w">
      <h2 id="w">{p.intent.channel === "voice" ? "What you said" : "What you asked for"}</h2>
      <blockquote lang={htmlLang(p.intent.language)}><Marked text={p.intent.text} quotes={quotes} /></blockquote>
      {foreign(p) && <p className="muted">From {languageName(p.intent.language)}: <Marked text={p.intent.english} quotes={quotes} /></p>}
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

/** What the person has to know before choosing. Never folded away. */
function Heed({ p }: { p: ProjectView }) {
  const { conflicts, unsupported } = p.spec!;
  if (!conflicts.length && !unsupported.length) return null;
  return (
    <div className="stack">
      {conflicts.map((c) => <Notice key={c.message} tone="mark"><p>{c.message}</p></Notice>)}
      {unsupported.map((u) => <Notice key={u.message}><p><strong>Left out:</strong> {u.message}</p>{u.alternative && <p>{u.alternative}</p>}</Notice>)}
    </div>
  );
}

function Spec({ p }: { p: ProjectView }) {
  const spec = p.spec!, excluded = spec.excluded ?? [], quotes = quotesOf(p);
  return (
    <details className={s.more}>
      <summary>How we read your request{" "}<span className="muted small">{[plural(spec.requirements.length, "requirement"), ...(spec.assumptions.length ? [plural(spec.assumptions.length, "assumption")] : [])].join(", ")}</span></summary>
      <div className={s.moreBody}>
        {p.stage === "choosing" && <section><h3>Your words</h3><p lang={htmlLang(p.intent.language)}><Marked text={p.intent.text} quotes={quotes} /></p>{foreign(p) && <p className="muted"><Marked text={p.intent.english} quotes={quotes} /></p>}</section>}
        {p.questions.length > 0 && <section><h3>Your answers</h3><dl className={s.answers}>{p.questions.map((q) => <div key={q.id}><dt>{q.question}</dt><dd>{answerText(q)}</dd></div>)}</dl></section>}
        {spec.assumptions.length > 0 && <section className={s.assume}><h3>What we assumed</h3><ul>{spec.assumptions.map((a) => <li key={a}>{a}</li>)}</ul><p className="muted small">If one is wrong, say so in the conversation after you choose a design.</p></section>}
        {spec.requirements.length > 0 && <section>
          <h3>What it has to do</h3>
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
        </section>}
        {excluded.length > 0 && <section><h3>Parts we did not use</h3><ul className={`${s.excluded} muted small`}>{excluded.map((x) => <li key={x}>{x}</li>)}</ul></section>}
      </div>
    </details>
  );
}

const CARD = { w: 85.6, d: 54 }; // ISO/IEC 7810 ID-1, the size of a bank card
/** The card prints price and size as numbers, so these are not repeated in words. */
const PRINTED = /cheapest|costs more|desk space|footprint/i;
const PRICE_GAP = /cost leaves out|no listed price/i;

/** At most two lines that set one design apart: what it is for, or a strength, then a drawback. The rest is under Details. */
function differences(c: CandidateView, all: CandidateView[]): { sign: "+" | "−"; text: string }[] {
  const shared = (t: string) => all.filter((o) => o.tradeoffs.good.includes(t) || o.tradeoffs.bad.includes(t)).length;
  const rare = (list: string[]) => list.filter((t) => !PRINTED.test(t) && !PRICE_GAP.test(t) && (all.length < 2 || shared(t) < all.length)).reverse().sort((a, b) => shared(a) - shared(b));
  const good = [...(c.recommended ? [] : [c.tagline]), ...rare(c.tradeoffs.good)].map((text) => ({ sign: "+" as const, text }));
  const bad = rare(c.tradeoffs.bad).map((text) => ({ sign: "−" as const, text }));
  return [...good.slice(0, bad.length ? 1 : 2), ...bad].slice(0, 2);
}

function Candidates({ p }: { p: ProjectView }) {
  const router = useRouter();
  const pick = useAction(async (id: string) => {
    const r = await call((a) => a.selectCandidate(p.id, id));
    await mutate(["revision", r.id], r, { revalidate: false });
    await mutate(["project", p.id]);
    router.replace(`/p/${p.id}`);
  });
  const [choosing, setChoosing] = useState<string | null>(null);
  const { data: me } = useMe();
  const catalog = useSWR<Part[]>(["parts", "", !!me], () => call((a) => a.parts("")), { revalidateOnFocus: false, shouldRetryOnError: false }).data;
  const can = canEdit(p.role);
  const fits = p.candidates.filter((c) => c.feasible), ruledOut = p.candidates.filter((c) => !c.feasible);
  const card = (c: CandidateView) => <Card key={c.id} c={c} fits={fits} drawn={p.candidates} catalog={catalog} disabled={!can || pick.busy} starting={pick.busy && choosing === c.id} choose={() => { setChoosing(c.id); void pick.run(c.id); }} />;
  return (
    <section className={`${s.part} ${s.candidates}`} aria-labelledby="c">
      <div className={s.candHead}><h2 id="c">{fits.length > 1 ? "Choose a design" : fits.length === 1 ? "One design fits" : "Nothing fits all your limits yet"}</h2><p className="muted small">Estimated price for one device.</p></div>
      <Trouble error={pick.error} />
      {!can && <p className="muted small">Only the owner or an engineer can choose.</p>}
      <ul className={s.cands} style={{ "--n": Math.max(2, fits.length || ruledOut.length) } as React.CSSProperties}>{(fits.length ? fits : ruledOut).map(card)}</ul>
      {fits.length > 0 && ruledOut.length > 0 && <details className={s.more}><summary>{plural(ruledOut.length, "design")} ruled out</summary><ul className={`${s.cands} ${s.moreBody}`} style={{ "--n": Math.max(2, ruledOut.length) } as React.CSSProperties}>{ruledOut.map(card)}</ul></details>}
      {!fits.length && <p><a className="btn" href="/">Change the brief</a></p>}
    </section>
  );
}

function Card({ c, fits, drawn, catalog, disabled, starting, choose }: { c: CandidateView; fits: CandidateView[]; drawn: CandidateView[]; catalog: Part[] | undefined; disabled: boolean; starting: boolean; choose: () => void }) {
  const m = c.metrics, gap = c.tradeoffs.bad.find((t) => PRICE_GAP.test(t));
  const all = [...c.tradeoffs.good.map((t) => ["+", t] as const), ...c.tradeoffs.bad.map((t) => ["−", t] as const)];
  return (
    <li className={c.feasible ? "" : s.out}>
      {m.widthMm > 0 && <Picture c={c} drawn={drawn} catalog={catalog} />}
      <div className={s.candText}>
        <div className="row between"><h3>{c.name}</h3>{c.recommended && <span className="tag tag-mark">Best match</span>}</div>
        {m.unitCostUsd > 0 && <p className={s.price}><strong>{rupees(m.unitCostUsd)}</strong> <span className="small muted">{[m.widthMm, m.depthMm, m.heightMm].map((v) => Math.round(v)).join(" × ")} mm</span></p>}
        {gap && <p className="small">{gap}</p>}
        {c.feasible
          ? <ul className={s.trade}>{differences(c, fits).map((d) => <li key={d.text} data-sign={d.sign}>{d.text}</li>)}</ul>
          : <div className={s.why}><p><strong>Why it is ruled out</strong></p>{c.problems.map((x) => <p key={x} className="small">{x}</p>)}</div>}
      </div>
      {c.feasible && <button type="button" className={`btn ${c.recommended ? "btn-main" : ""}`} disabled={disabled} onClick={choose}>{starting ? <><Spinner /> Starting</> : <>Build this<span className="sr">: {c.name}</span></>}</button>}
      {c.parts.length > 0 && <details className={s.inside}><summary>Details<span className="sr"> of {c.name}</span></summary><div>
        <ul className={s.trade}>{all.map(([sign, t]) => <li key={t} data-sign={sign}>{t}</li>)}</ul>
        <p>{[m.widthMm, m.depthMm, m.heightMm].map(mm).join(" × ")} mm</p>
        <ul className="muted">{c.parts.map((x) => <li key={x.partId}>{x.quantity} × {x.name}</li>)}</ul>
      </div></details>}
    </li>
  );
}

interface Control { kind: "key" | "button" | "knob" | "screen" | "light"; w: number; h: number }
/** The controls of a design at the sizes the catalog gives. A candidate says how many there are, not where they go. */
function controlsOf(c: CandidateView, catalog: Part[]): Control[] {
  return c.parts.flatMap(({ partId, quantity }) => {
    const part = catalog.find((x) => x.id === partId), o = part?.mechanical?.panelOpening, body = part?.mechanical?.body;
    if (!part || !o || !body) return [];
    const knob = part.mechanical?.accessoryDiameter ?? o.w;
    const one: Control | null = part.category === "switch" ? (o.shape === "rect" ? { kind: "key", w: o.w, h: o.h } : { kind: "button", w: body.w, h: body.h })
      : part.category === "encoder" ? { kind: "knob", w: knob, h: knob } : part.category === "display" ? { kind: "screen", w: o.w, h: o.h } : part.category === "led" ? { kind: "light", w: o.w, h: o.h } : null;
    return one ? Array.from({ length: quantity }, () => one) : [];
  });
}
function rows(list: Control[], limit: number): Control[][] {
  const out: Control[][] = [];
  let used = Infinity;
  for (const k of list) { if (used + GAP + k.w > limit) { out.push([]); used = -GAP; } out.at(-1)!.push(k); used += GAP + k.w; }
  return out;
}
const GAP = 4;
const rowsHeight = (r: Control[][]) => r.reduce((t, x) => t + GAP + Math.max(...x.map((k) => k.h)), 0);

/** The case from above with its controls set out below it, not on it, because a candidate does not say where they go. All cards share one scale. */
function Picture({ c, drawn, catalog = [] }: { c: CandidateView; drawn: CandidateView[]; catalog?: Part[] }) {
  const real = drawn.filter((x) => x.metrics.widthMm > 0), { widthMm: w, depthMm: d, heightMm: h } = c.metrics;
  const W = Math.max(140, ...real.map((x) => x.metrics.widthMm)), D = Math.max(CARD.d, ...real.map((x) => x.metrics.depthMm));
  const kit = rows(controlsOf(c, catalog), W), K = Math.max(0, ...real.map((x) => rowsHeight(rows(controlsOf(x, catalog), W))));
  const kinds = kit.flat().map((k) => k.kind), count = [...new Set(kinds)].map((k) => plural(kinds.filter((x) => x === k).length, k));
  let y = D + GAP;
  return (
    <svg className={s.pic} viewBox={`-1 -1 ${W + 2} ${D + K + GAP + 2}`} role="img" aria-label={[`Case ${mm(w)} by ${mm(d)} millimetres, ${mm(h)} high`, ...count].join(", ")}>
      <rect className={s.case} x={(W - w) / 2} y={D - d} width={w} height={d} rx="6" />
      <rect className={s.card} x={(W - CARD.w) / 2} y={D - CARD.d} width={CARD.w} height={CARD.d} rx="3.2" />
      <text className={s.cardText} x={W / 2} y={D - CARD.d / 2 + 2.5} textAnchor="middle">Bank card size</text>
      {kit.map((r, i) => {
        const tall = Math.max(...r.map((k) => k.h));
        let x = (W - r.reduce((t, k) => t + k.w + GAP, -GAP)) / 2;
        const mid = y + tall / 2;
        y += tall + GAP;
        return r.map((k, j) => { const cx = x + k.w / 2; x += k.w + GAP; return <ControlMark key={`${i}-${j}`} k={k} x={cx} y={mid} />; });
      })}
    </svg>
  );
}
function ControlMark({ k, x, y }: { k: Control; x: number; y: number }) {
  if (k.kind === "knob") return <g><circle className={s.solid} cx={x} cy={y} r={k.w / 2} /><circle className={s.thin} cx={x} cy={y} r={k.w / 2 - 2.5} /><path className={s.thin} d={`M${x} ${y - k.w / 2 + 1}v5`} /></g>;
  if (k.kind === "button") return <circle className={s.solid} cx={x} cy={y} r={k.w / 2} />;
  if (k.kind === "light") return <circle className={s.light} cx={x} cy={y} r={k.w / 2} />;
  return <g><rect className={k.kind === "screen" ? s.screen : s.solid} x={x - k.w / 2} y={y - k.h / 2} width={k.w} height={k.h} rx={k.kind === "screen" ? 0.8 : 2.5} />{k.kind === "key" && <rect className={s.thin} x={x - k.w / 2 + 3} y={y - k.h / 2 + 2} width={k.w - 6} height={k.h - 6} rx="2" />}</g>;
}

function Rejected({ p }: { p: ProjectView }) {
  const router = useRouter();
  const alternatives = (p.spec?.unsupported ?? []).filter((u) => u.alternative);
  const reason = p.stageDetail ?? p.spec?.envelope.reasons[0] ?? "";
  // Only what the reason above has not already said.
  const more = (p.spec?.unsupported ?? []).filter((u) => !reason.includes(u.message));
  const start = useAction(async (text: string) => { const n = await call((a) => a.createProject({ text, language: "en-IN", channel: "text" })); router.push(`/p/${n.id}`); });
  return (
    <section className={s.part} aria-labelledby="r">
      <h2 id="r">We should not design this one</h2>
      {p.spec?.localDetail && <p className={s.lead} lang={htmlLang(p.intent.language)}>{p.spec.localDetail}</p>}
      <p className={p.spec?.localDetail ? "muted" : s.lead}>{reason}</p>
      {more.length > 0 && <ul className={s.reasons}>{more.map((u) => <li key={u.message}>{u.message}</li>)}</ul>}
      {alternatives.length > 0 && <div className={s.alt}><h3>What we can make instead</h3>{alternatives.map((u, i) => <Fragment key={i}><p>{u.alternative}</p><button type="button" className="btn btn-main" disabled={start.busy} onClick={() => void start.run(u.alternative!)}>{start.busy ? <><Spinner /> Starting</> : "Design this instead"}</button></Fragment>)}</div>}
      <Trouble error={start.error} />
      <div className="row wrap"><a className={`btn ${alternatives.length ? "" : "btn-main"}`} href="/">Write a new brief</a><a className="btn btn-quiet" href="/about">What we can make</a></div>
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
