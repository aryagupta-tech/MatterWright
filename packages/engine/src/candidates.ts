import { releaseBlockers } from "@matterwright/catalog";
import { measures, type CandidateView, type Design, type Part } from "@matterwright/ir";
import { purchase } from "./cost.ts";
import { faceOf } from "./face.ts";
import { canLieDown } from "./keyboard.ts";
import { estimateMetrics, requirementProblems } from "./metrics.ts";
import { gpioCount } from "./pins.ts";
import type { Choices, DeviceSpec } from "./spec.ts";
import { DEFAULT_ENCODER, DEFAULT_MECHANICAL, Infeasible, ledLogicProblem, shortTitle, synthesize, type Catalog, type DesignInputs } from "./synthesize.ts";

export interface Candidate { view: CandidateView; design: Design | null; choices: Choices }

const options = (catalog: Catalog, category: Part["category"], needed: boolean, fits: (p: Part) => boolean = () => true): (string | null)[] =>
  needed ? [...catalog.values()].filter((p) => p.category === category && p.status !== "DEPRECATED" && fits(p)).map((p) => p.id).sort() : [null];

export function inputsFor(spec: DeviceSpec, intent: Design["intent"], choices: Choices, candidateId: string): DesignInputs {
  const { requirements, weights: _w, limits: _l, look, boards: _b, ...rest } = spec;
  return {
    spec: rest, requirements, intent, choices, candidateId,
    mechanical: { ...DEFAULT_MECHANICAL, ...(look.style ? { style: look.style, cornerRadiusMm: look.style === "crisp" ? 3 : 6, tiltDeg: look.style === "wedge" ? 6 : 0 } : {}), ...(look.color ? { color: look.color } : {}), ...(look.process ? { processId: look.process } : {}) },
    encoderBindings: Array.from({ length: spec.encoders }, () => DEFAULT_ENCODER),
    ledModes: [],
    displayTitle: shortTitle(spec.title),
  };
}

/**
 * Enumerate every combination of catalog options, discard the infeasible ones
 * with deterministic checks, score the rest on the user's weights, and return a
 * small set that is genuinely different.
 */
export function generateCandidates(spec: DeviceSpec, intent: Design["intent"], catalog: Catalog): Candidate[] {
  const all: { choices: Choices; design: Design | null; problems: string[] }[] = [];
  const ledOptions = options(catalog, "led", spec.leds > 0);
  const climate = (p: Part) => measures(p, "temperature"), light = (p: Part) => measures(p, "light");
  // The person's own words about the board are a limit, not a preference to trade away.
  const allowed = (p: Part) => !spec.boards?.length || spec.boards.includes(p.id);
  // Extra parts are listed only when asked for, so choices without them keep their old form and order.
  const extras: Pick<Choices, "lightPart" | "buzzerPart">[] = options(catalog, "sensor", !!spec.lightSensor, light).flatMap((lightPart) => options(catalog, "buzzer", !!spec.buzzer).map((buzzerPart) => ({ ...(lightPart ? { lightPart } : {}), ...(buzzerPart ? { buzzerPart } : {}) })));
  for (const mcu of options(catalog, "mcu-module", true, allowed)) for (const switchPart of options(catalog, "switch", spec.buttons.length > 0))
    for (const encoderPart of options(catalog, "encoder", spec.encoders > 0)) for (const displayPart of options(catalog, "display", spec.display))
      for (const sensorPart of options(catalog, "sensor", spec.envSensor, climate)) for (const ledPart of ledOptions) for (const extra of extras) for (const layout of ["compact", "wide"] as const) {
        // A keyboard needs switches that clip into a plate. A short controller board has only one place to go.
        if (spec.keyboard && (!catalog.get(switchPart!)?.mechanical?.plateCutout || (layout === "wide" && !canLieDown(catalog.get(mcu!)!)))) continue;
        const choices: Choices = { mcu: mcu!, switchPart, encoderPart, displayPart, sensorPart, ledPart, layout, ...extra };
        const used = [mcu, switchPart, encoderPart, displayPart, sensorPart, ledPart, extra.lightPart, extra.buzzerPart].filter((x): x is string => !!x).map((id) => catalog.get(id)!);
        const problems = used.flatMap((p) => { const b = releaseBlockers(p); return b.length ? [`${p.name} is not verified in the catalog yet: ${b[0]}`] : []; });
        const led = ledPart ? catalog.get(ledPart)! : null;
        if (led && led.electrical.forwardVoltageV === undefined) problems.push(ledLogicProblem(led, catalog.get(mcu!)!));
        if (problems.length) { all.push({ choices, design: null, problems }); continue; }
        try {
          const design = synthesize(inputsFor(spec, intent, choices, "pending"), catalog);
          const hard = requirementProblems(design).filter((p) => p.priority === "must").map((p) => p.message);
          const unpriced = Object.values(design.parts).filter((p) => !purchase(p, 1)).map((p) => p.name);
          if (unpriced.length && spec.limits.unitCostUsd) hard.push(`No listed price for ${unpriced.join(", ")}, so the cost limit cannot be confirmed`);
          all.push({ choices, design, problems: hard });
        } catch (e) {
          if (!(e instanceof Infeasible)) throw e;
          all.push({ choices, design: null, problems: e.problems });
        }
      }

  const built = all.filter((c): c is typeof c & { design: Design } => !!c.design);
  const m = new Map(built.map((c) => [c, estimateMetrics(c.design)]));
  const range = (f: (d: (typeof built)[number]) => number) => { const v = built.map(f); const lo = Math.min(...v), hi = Math.max(...v); return (c: (typeof built)[number]) => (hi - lo < 1e-9 ? 1 : 1 - (f(c) - lo) / (hi - lo)); };
  const cost = range((c) => m.get(c)!.unitCostUsd), size = range((c) => m.get(c)!.widthMm * m.get(c)!.depthMm), simple = range((c) => c.design.components.length + Object.keys(c.design.parts).length);
  const availability = (c: (typeof built)[number]) => { const ps = Object.values(c.design.parts); return ps.filter((p) => p.lifecycle === "active" && p.pricing.some((x) => x.basis === "listed")).length / ps.length; };
  const w = spec.weights, sum = w.cost + w.size + w.simplicity + w.availability || 1;
  const scored = built.map((c) => {
    const s = { cost: cost(c), size: size(c), simplicity: simple(c), availability: availability(c) };
    return { ...c, scores: { ...round3(s), total: r3((s.cost * w.cost + s.size * w.size + s.simplicity * w.simplicity + s.availability * w.availability) / sum) } };
  });
  type S = (typeof scored)[number];
  const ok = scored.filter((c) => !c.problems.length).sort(byTotal);
  const near = scored.filter((c) => c.problems.length).sort((a, b) => a.problems.length - b.problems.length || byTotal(a, b));
  const picks: { c: S; tag: string; name: string }[] = [];
  const add = (c: S | undefined, tag: string, name: string) => { if (c && !picks.some((p) => same(p.c.choices, c.choices))) picks.push({ c, tag, name }); };
  const pool = ok.length ? ok : near;
  add(pool[0], "Best match for your priorities", "Balanced");
  add(minBy(pool, (c) => m.get(find(built, c))!.unitCostUsd), "Lowest estimated cost", "Budget");
  // A millimetre or two is not a reason to offer a second, dearer design.
  const area = (c: S) => m.get(find(built, c))!.widthMm * m.get(find(built, c))!.depthMm, smallest = minBy(pool, area);
  if (smallest && area(smallest) < 0.95 * area(pool[0]!)) add(smallest, "Smallest footprint on the desk", "Compact");
  if (spec.buttons.length) add(pool.find((c) => c.choices.switchPart?.startsWith("cherry-mx")), "Full-travel mechanical keys", "Tactile");
  if (spec.keyboard) add(pool.find((c) => c.choices.layout === "wide"), "Cable leaves at the rear", "Rear cable");
  add(pool.find((c) => gpioCount(catalog.get(c.choices.mcu)!) > 20), "Most room to add controls later", "Expandable");
  const chosen = picks.slice(0, 4);
  if (ok.length && chosen.length < 4 && near[0]) add(near[0], "Does not meet your limits", "Ruled out");
  const shown = picks.slice(0, chosen.length < 4 ? 4 : chosen.length);

  const out: Candidate[] = shown.map(({ c, tag, name }, i) => {
    const id = `c${i + 1}`;
    const e = m.get(find(built, c))!;
    const mcu = catalog.get(c.choices.mcu)!;
    const design = { ...c.design, architecture: { ...c.design.architecture, candidateId: id } };
    const mine = [c.choices.mcu, c.choices.switchPart, c.choices.encoderPart, c.choices.displayPart, c.choices.sensorPart, c.choices.ledPart, c.choices.lightPart, c.choices.buzzerPart].filter((x): x is string => !!x);
    return {
      choices: c.choices, design,
      view: {
        id, name, tagline: tag, feasible: !c.problems.length, recommended: i === 0 && !c.problems.length, problems: c.problems,
        tradeoffs: withPriceGaps(tradeoffs(c, scored, mcu, spec), design),
        metrics: { unitCostUsd: e.unitCostUsd, widthMm: e.widthMm, depthMm: e.depthMm, heightMm: e.heightMm, gpioUsed: design.firmware.pins.length, gpioAvailable: gpioCount(mcu), partCount: design.components.length, uniqueParts: Object.keys(design.parts).length },
        scores: c.scores,
        parts: mine.map((pid) => ({ partId: pid, name: catalog.get(pid)!.name, quantity: design.components.filter((x) => x.partId === pid).length })),
        face: faceOf(design),
      },
    };
  });
  // One representative of what the deterministic filter rejected outright, so the reason is visible.
  const rejected = all.filter((c) => !c.design);
  const reasons = [...new Set(rejected.flatMap((c) => c.problems))];
  if (reasons.length && out.length < 5 && !out.length) {
    const other = spec.boards?.length ? generateCandidates({ ...spec, boards: [], requirements: spec.requirements.filter((r) => r.metric?.name !== "named_board") }, intent, catalog).find((c) => c.view.recommended) : undefined;
    if (other) reasons.splice(3, reasons.length, `The same device fits on the ${catalog.get(other.choices.mcu)!.name}. Change the request to use that board.`);
    out.push({ choices: rejected[0]!.choices, design: null, view: { id: "x1", name: "Not possible yet", tagline: "Ruled out before design", feasible: false, recommended: false, problems: reasons.slice(0, 4), tradeoffs: { good: [], bad: [] }, metrics: { unitCostUsd: 0, widthMm: 0, depthMm: 0, heightMm: 0, gpioUsed: 0, gpioAvailable: 0, partCount: 0, uniqueParts: 0 }, scores: { cost: 0, size: 0, simplicity: 0, availability: 0, total: 0 }, parts: [] } });
  }
  return out;
}

function withPriceGaps(t: { good: string[]; bad: string[] }, d: Design): { good: string[]; bad: string[] } {
  const gaps = Object.values(d.parts).filter((p) => !purchase(p, 1)).map((p) => p.name);
  return gaps.length ? { ...t, bad: [`The cost leaves out ${gaps.join(", ")}: no listed price was found`, ...t.bad] } : t;
}

/** Reasons any catalog option was excluded, for the specification screen. */
export function excludedOptions(spec: DeviceSpec, catalog: Catalog): { partId: string; name: string; reason: string }[] {
  const cats: [Part["category"], boolean, ((p: Part) => boolean)?][] = [["mcu-module", true], ["switch", spec.buttons.length > 0], ["encoder", spec.encoders > 0], ["display", spec.display], ["sensor", spec.envSensor, (p) => measures(p, "temperature")], ["sensor", !!spec.lightSensor, (p) => measures(p, "light")], ["buzzer", !!spec.buzzer], ["led", spec.leds > 0]];
  const mcu = [...catalog.values()].find((p) => p.category === "mcu-module");
  return cats.filter(([, on]) => on).flatMap(([cat, , fits]) => [...catalog.values()].filter((p) => p.category === cat && (!fits || fits(p)) && (cat !== "mcu-module" || !spec.boards?.length || spec.boards.includes(p.id))).flatMap((p) => {
    const b = releaseBlockers(p);
    if (b.length) return [{ partId: p.id, name: p.name, reason: p.status === "VERIFIED" ? b[0]! : "its data has not been fully confirmed against the datasheet yet" }];
    if (cat === "led" && mcu && p.electrical.forwardVoltageV === undefined) return [{ partId: p.id, name: p.name, reason: ledLogicProblem(p, mcu) }];
    return [];
  }));
}

function tradeoffs(c: { choices: Choices; design: Design; scores: CandidateView["scores"] }, all: { scores: CandidateView["scores"] }[], mcu: Part, spec: DeviceSpec): CandidateView["tradeoffs"] {
  const good: string[] = [], bad: string[] = [];
  const spare = gpioCount(mcu) - c.design.firmware.pins.length;
  if (c.scores.cost > 0.8) good.push("Among the cheapest to build"); else if (c.scores.cost < 0.35) bad.push("Costs more than the alternatives");
  if (c.scores.size > 0.8) good.push("Takes little desk space"); else if (c.scores.size < 0.35) bad.push("Larger footprint");
  if (c.choices.switchPart?.startsWith("cherry-mx")) good.push("Standard keyboard switches with replaceable keycaps");
  else if (spec.buttons.length) { good.push("Low, simple push buttons"); bad.push("Shorter key travel, no standard keycaps"); }
  if (spare <= 1) bad.push(spare ? "Only one spare controller pin" : "No spare controller pins"); else if (spare > 10) good.push(`${spare} spare controller pins for later additions`);
  if (spec.keyboard && canLieDown(mcu) && c.choices.layout === "compact") bad.push("The cable leaves at the left side");
  if (/usb-?c/i.test(mcu.description + mcu.tags.join(" "))) good.push("USB-C connector"); else if (/micro/i.test(mcu.description + mcu.tags.join(" "))) bad.push("Micro-USB connector");
  void all;
  return { good, bad };
}

const byTotal = (a: { scores: { total: number }; choices: Choices }, b: { scores: { total: number }; choices: Choices }) => b.scores.total - a.scores.total || (JSON.stringify(a.choices) < JSON.stringify(b.choices) ? -1 : 1);
const same = (a: Choices, b: Choices) => JSON.stringify(a) === JSON.stringify(b);
const find = <T extends { choices: Choices }>(list: T[], c: { choices: Choices }) => list.find((x) => x.choices === c.choices)!;
const minBy = <T>(list: T[], f: (t: T) => number): T | undefined => list.reduce<T | undefined>((a, b) => (a === undefined || f(b) < f(a) - 1e-9 ? b : a), undefined);
const r3 = (v: number) => Math.round(v * 1000) / 1000;
const round3 = <T extends Record<string, number>>(o: T): T => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, r3(v)])) as T;
